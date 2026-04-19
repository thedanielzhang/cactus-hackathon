/**
 * WS-06 / R-24 — `makeStreamProcessor`.
 *
 * Factored from `voice-agents-hack/sample/sample-app/App.tsx:197-209`
 * (`onMicrophoneData` / `chunkQueueRef` / `processQueuedChunks`) into a
 * reusable, framework-free shape so iOS (here) and desktop
 * (WS-07/WS-15) consume the same pattern.
 *
 * The processor owns two responsibilities:
 *
 *   (a) Drain `onMicrophoneData(frame)` PCM frames into an internal
 *       FIFO and forward them serially to `sttRef.pushFrame(...)`. The
 *       single-flight drain prevents `pushFrame` re-entrancy when the
 *       Cactus STT handle is mid-decoding a previous chunk.
 *
 *   (b) Subscribe to `sttRef.onConfirmed(...)` and re-emit each
 *       confirmed segment as `onConfirmedDelta({speaker, text,
 *       ts_started, ts_ended})` — `speaker` is stamped from the
 *       `speakerLabel` config option (always `"self"` in production
 *       per the WS-00 emit-path contract pinned in workstreams.md
 *       §WS-00; `"peer"` is allowed in the type for fixture/test code).
 *
 * The real Cactus STT handle is `CactusSTT` from `cactus-react-native`.
 * We DO NOT import it here so the autonomous unit/contract tests can
 * run on any laptop without `libcactus.dylib` (test-plan-design-ws-06.md
 * §A-5 "Unit suite green on any laptop with `pnpm install`"). Tests
 * inject a fake `sttRef` matching the {@link SttHandle} interface.
 *
 * Empty confirmed deltas are intentionally dropped — guards against
 * VAD silence emitting empty envelopes (test-plan §U-1.3).
 *
 * NOT in scope for this file:
 *   - The mic itself (`useExpoTwoWayAudioEventListener('onMicrophoneData')`
 *     wiring lives in the screen layer, WS-14 — see App.tsx:197-209).
 *   - Audio-session configuration (`AVAudioSession DefaultToSpeaker |
 *     AllowBluetooth`) is owned by WS-03 (test-plan-design-ws-06.md
 *     §R-5.1 explicitly documents this seam).
 *   - The agent tick — that's `produceStagedCalls` in `staging.ts`.
 */

/**
 * Confirmed-segment shape emitted by an STT handle. Mirrors the field
 * set the iOS sample's `streamingTranscript.appendTranscriptDelta`
 * surfaces; we keep it small here on purpose — anything beyond
 * `text` + start/end timestamps is the consumer's business.
 */
export interface SttConfirmedSegment {
  /** The confirmed text for this segment. May be `""` after VAD silence. */
  text: string;
  /** Wall-clock start of the segment audio (ms since epoch or Date). */
  ts_started: Date;
  /** Wall-clock end of the segment audio. `>= ts_started`. */
  ts_ended: Date;
}

/**
 * Fake-friendly STT handle interface. Production binding is to
 * `cactus-react-native`'s `CactusSTT` instance; tests inject a stub
 * with the same three methods.
 */
export interface SttHandle {
  /**
   * Push one chunk of Int16 PCM (mono, 16 kHz) into the STT decoder.
   * Returns a Promise that resolves once the chunk is accepted (which
   * may be AFTER decoding completes for that chunk — we await each
   * call to serialize and provide back-pressure).
   */
  pushFrame(frame: number[] | Int16Array): Promise<void>;

  /**
   * Subscribe to confirmed-segment emissions. The returned function
   * unsubscribes when called. Multiple subscribers are a no-op — only
   * `makeStreamProcessor` subscribes in production.
   */
  onConfirmed(listener: (seg: SttConfirmedSegment) => void): () => void;

  /**
   * Tear down the STT session. After `stop()`, no further
   * `onConfirmed` emissions are expected; pending `pushFrame`s should
   * resolve or reject deterministically.
   */
  stop(): void;
}

/**
 * Callback shape consumed by the agent pipeline. Stamps the speaker
 * label and forwards a normalized confirmed delta.
 *
 * Why `Date` rather than ISO strings? The `UtterancePayload` wire shape
 * uses ISO-8601 strings (`packages/api-types/src/events.ts`), but we
 * keep the in-memory pipeline form as `Date` so the pipeline body can
 * compose envelopes via the canonical helpers without re-parsing. The
 * helper at the envelope-build site is responsible for `.toISOString()`.
 */
export interface ConfirmedDelta {
  speaker: "self" | "peer";
  text: string;
  ts_started: Date;
  ts_ended: Date;
}

/** Options for {@link makeStreamProcessor}. */
export interface MakeStreamProcessorOptions {
  /** Live STT handle (`CactusSTT` in prod; a fake in tests). */
  sttRef: SttHandle;
  /**
   * Speaker label stamped on every emitted delta. Always `"self"` in
   * production; `"peer"` is reserved for fixture/replay test code
   * (cannot be emitted by clients per WS-00 emit-path contract).
   */
  speakerLabel: "self" | "peer";
  /** Called once per non-empty confirmed segment. */
  onConfirmedDelta: (delta: ConfirmedDelta) => void;
}

/**
 * Handle returned by {@link makeStreamProcessor}.
 */
export interface StreamProcessorHandle {
  /**
   * Push a PCM frame from the mic. Non-blocking — frames are queued
   * and drained serially. Safe to call from a synchronous event
   * handler (e.g., `useExpoTwoWayAudioEventListener('onMicrophoneData',
   * handler)` per the sample's pattern).
   */
  onMicrophoneData(frame: number[] | Int16Array): void;
  /**
   * Tear down: stop the STT handle, unsubscribe, and ignore any
   * subsequent `onMicrophoneData` calls. Idempotent.
   */
  stop(): void;
  /**
   * Test-only: depth of the chunk queue waiting for `sttRef.pushFrame`.
   * Used by U-1.1 (queueing under backpressure). Not part of the
   * production contract — consumers must not read it.
   */
  readonly _chunkQueueLength: number;
}

/**
 * Create a stream processor wired to the supplied STT handle.
 */
export function makeStreamProcessor(
  opts: MakeStreamProcessorOptions,
): StreamProcessorHandle {
  const { sttRef, speakerLabel, onConfirmedDelta } = opts;

  const queue: (number[] | Int16Array)[] = [];
  let isDraining = false;
  let stopped = false;

  const unsubscribe = sttRef.onConfirmed((seg) => {
    if (stopped) {
      return;
    }
    if (!seg.text || seg.text.length === 0) {
      // U-1.3: guard against VAD silence emitting empty envelopes.
      return;
    }
    onConfirmedDelta({
      speaker: speakerLabel,
      text: seg.text,
      ts_started: seg.ts_started,
      ts_ended: seg.ts_ended,
    });
  });

  async function drain(): Promise<void> {
    if (isDraining) {
      return;
    }
    isDraining = true;
    try {
      while (queue.length > 0 && !stopped) {
        const frame = queue.shift();
        if (frame === undefined) {
          continue;
        }
        try {
          await sttRef.pushFrame(frame);
        } catch {
          // Swallow per-frame errors so one bad chunk doesn't poison
          // the whole stream. The STT handle's own logging surfaces
          // failures upstream; we keep draining.
        }
      }
    } finally {
      isDraining = false;
    }
  }

  return {
    onMicrophoneData(frame: number[] | Int16Array): void {
      if (stopped) {
        return;
      }
      queue.push(frame);
      void drain();
    },
    stop(): void {
      if (stopped) {
        return;
      }
      stopped = true;
      try {
        unsubscribe();
      } catch {
        // Defensive — fake STT handles in tests may already have
        // disposed their listener set.
      }
      try {
        sttRef.stop();
      } catch {
        // See above.
      }
      // Clear queued frames so a late drain pass exits immediately.
      queue.length = 0;
    },
    get _chunkQueueLength(): number {
      return queue.length;
    },
  };
}
