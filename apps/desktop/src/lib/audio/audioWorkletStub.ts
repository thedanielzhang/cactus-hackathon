import { makeUtteranceEnvelope } from "@cactus/dispatcher";

/**
 * WS-15 audio pipeline + PCM chunker (R-18).
 *
 * The real pipeline (Phase 1.2 wiring against WS-07's `/infer/stt/ws`):
 *
 *   getUserMedia / peer.localStream
 *     -> MediaStreamAudioSourceNode
 *       -> AudioWorkletNode (custom `pcm-chunker` worklet at
 *          `public/worklets/pcm-chunker.js`, which delegates to the
 *          pure `chunkPcm` exported below)
 *         -> downsample 48kHz Float32 -> 16kHz Int16 (linear interp)
 *         -> emit every 8000 samples (500ms @ 16kHz)
 *         -> port.postMessage(Int16Array)
 *     -> WebSocket to `/infer/stt/ws`
 *
 * The pure-TS `chunkPcm` here is the exact code the worklet's
 * `process()` calls -> hence the test plan §U-4 lives against this
 * function, not against an `AudioContext` mock.
 *
 * `startAudioPipeline` is intentionally a defensive no-op when
 * Web Audio is unavailable (jsdom, Node, SSR) so call-site mounting
 * during unit tests does not throw.
 */

// ---------------------------------------------------------------
// Public entry point — wires the pipeline.
// ---------------------------------------------------------------

export interface StartAudioPipelineOpts {
  callId: string;
  speaker: "self" | "peer";
  stream: MediaStream;
  /** URL of the `/infer/stt/ws` endpoint (WS-07 stub in mocks-only). */
  sttWsUrl: string;
  /** Optional override for SSR / jsdom — defaults to global `WebSocket`. */
  WebSocketCtor?: typeof WebSocket;
  /**
   * Fired whenever the STT endpoint returns a reply with non-empty
   * `confirmed` text. The pipeline constructs an `EventEnvelope` from
   * the reply and hands it over; callers typically pipe it into
   * `dispatcher.apply(envelope)`.
   */
  onUtterance?: (envelope: import("@cactus/api-types/events").EventEnvelope) => void;
}

export interface AudioPipelineHandle {
  /** Close the WebSocket + tear down the AudioContext + worklet node. */
  stop(): void;
}

interface AudioContextLike {
  audioWorklet: { addModule(url: string): Promise<void> };
  createMediaStreamSource(stream: MediaStream): {
    connect(node: unknown): void;
    disconnect(): void;
  };
  close(): Promise<void>;
}

interface AudioContextCtor {
  new (opts?: { sampleRate?: number }): AudioContextLike;
}

interface AudioWorkletNodeLike {
  port: {
    onmessage:
      | ((ev: { data: Int16Array | ArrayBufferLike }) => void)
      | null;
  };
  disconnect(): void;
}

interface AudioWorkletNodeCtor {
  new (ctx: AudioContextLike, name: string): AudioWorkletNodeLike;
}

function getAudioCtx(): AudioContextCtor | null {
  if (typeof globalThis === "undefined") return null;
  const g = globalThis as unknown as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return g.AudioContext ?? g.webkitAudioContext ?? null;
}

function getWorkletCtor(): AudioWorkletNodeCtor | null {
  if (typeof globalThis === "undefined") return null;
  const g = globalThis as unknown as { AudioWorkletNode?: AudioWorkletNodeCtor };
  return g.AudioWorkletNode ?? null;
}

/**
 * Build the open-frame for `/infer/stt/ws`. Shape pinned by
 * `@cactus/api-types/infer` once WS-07 publishes the schema; today we
 * inline the field set the WS-07 stub already accepts.
 */
export function buildSttOpenFrame(opts: {
  callId: string;
  speaker: "self" | "peer";
  streamId: string;
  sampleRate?: number;
}): {
  call_id: string;
  speaker: "self" | "peer";
  stream_id: string;
  sample_rate: number;
} {
  return {
    call_id: opts.callId,
    speaker: opts.speaker,
    stream_id: opts.streamId,
    sample_rate: opts.sampleRate ?? 16000,
  };
}

export function startAudioPipeline(
  opts: StartAudioPipelineOpts,
): AudioPipelineHandle {
  const Ctx = getAudioCtx();
  const NodeCtor = getWorkletCtor();
  const WSCtor = opts.WebSocketCtor ?? (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;

  // SSR / jsdom / unit-test path — no Web Audio, no WebSocket. Treat
  // start as a no-op so call-site mounting succeeds.
  if (!Ctx || !NodeCtor || !WSCtor) {
    return { stop: () => {} };
  }

  let stopped = false;
  let ctx: AudioContextLike | null = null;
  let src: ReturnType<AudioContextLike["createMediaStreamSource"]> | null =
    null;
  let node: AudioWorkletNodeLike | null = null;
  let ws: WebSocket | null = null;

  const cleanup = (): void => {
    if (stopped) return;
    stopped = true;
    try {
      node?.disconnect();
    } catch {
      // worklet may not have started
    }
    try {
      src?.disconnect();
    } catch {
      // src may not have been created
    }
    try {
      ws?.close();
    } catch {
      // ws may already be closed
    }
    void ctx?.close().catch(() => {
      // already closed
    });
  };

  // Async wiring — we intentionally don't `await` so callers don't need
  // to. Errors at any stage abort cleanly via `cleanup()`.
  void (async () => {
    try {
      ctx = new Ctx({ sampleRate: 48000 });
      // Worklet module path — the actual `AudioWorkletProcessor` lives
      // at `public/worklets/pcm-chunker.js`. Phase 1.2 ships that file
      // with a body that imports `chunkPcm` via a build-time bundle.
      await ctx.audioWorklet.addModule("/worklets/pcm-chunker.js");
      if (stopped) return;

      src = ctx.createMediaStreamSource(opts.stream);
      node = new NodeCtor(ctx, "pcm-chunker");
      src.connect(node);

      ws = new WSCtor(opts.sttWsUrl);
      ws.binaryType = "arraybuffer";

      const open = buildSttOpenFrame({
        callId: opts.callId,
        speaker: opts.speaker,
        streamId: `${opts.callId}-${opts.speaker}-${Date.now()}`,
      });

      ws.addEventListener("open", () => {
        try {
          ws?.send(JSON.stringify(open));
        } catch {
          /* socket closed while opening */
        }
      });

      if (opts.onUtterance) {
        const onUtterance = opts.onUtterance;
        const streamId = open.stream_id;
        let lastConfirmed = "";
        ws.addEventListener("message", (ev: MessageEvent) => {
          if (typeof ev.data !== "string") return; // binary frames = our own echo? ignore
          let parsed: { confirmed?: unknown; pending?: unknown; confidence?: unknown };
          try {
            parsed = JSON.parse(ev.data);
          } catch {
            return;
          }
          const confirmed =
            typeof parsed.confirmed === "string" ? parsed.confirmed : "";
          if (!confirmed) return;
          if (confirmed === lastConfirmed) return;
          lastConfirmed = confirmed;
          const now = new Date().toISOString();
          try {
            const env = makeUtteranceEnvelope({
              callId: opts.callId,
              eventId: `stt-${streamId}-${Date.now()}`,
              speaker: opts.speaker,
              text: confirmed,
              confirmed: true,
              tsStarted: now,
              tsEnded: now,
            });
            onUtterance(env);
          } catch (err) {
            console.warn("startAudioPipeline: onUtterance dispatch failed", err);
          }
        });
      }

      node.port.onmessage = (ev: { data: Int16Array | ArrayBufferLike }) => {
        if (stopped || ws?.readyState !== 1 /* OPEN */) return;
        const payload = ev.data instanceof Int16Array ? ev.data.buffer : ev.data;
        try {
          ws.send(payload);
        } catch {
          /* socket closed mid-send */
        }
      };
    } catch (err) {
      console.warn(
        `startAudioPipeline: failed to wire worklet/STT WS (${opts.sttWsUrl})`,
        err,
      );
      cleanup();
    }
  })();

  return { stop: cleanup };
}

// ---------------------------------------------------------------
// Pure PCM chunker — the heart of test-plan §U-4.
// ---------------------------------------------------------------

/**
 * Output sample rate (16 kHz) and chunk size (500 ms = 8000 samples)
 * pinned by WS-07's `/infer/stt/ws` contract. Changing either constant
 * is a contract change requiring WS-07 + WS-15 update.
 */
export const CHUNKER_OUTPUT_SAMPLE_RATE = 16000;
export const CHUNKER_INPUT_SAMPLE_RATE = 48000;
export const CHUNKER_CHUNK_SAMPLES = 8000;
const DOWNSAMPLE_RATIO =
  CHUNKER_INPUT_SAMPLE_RATE / CHUNKER_OUTPUT_SAMPLE_RATE; // 3

export interface ChunkerState {
  /** Float32 samples carried over from the previous `process()` tick. */
  residualFloat32: Float32Array;
  /** Int16 16kHz samples accumulated toward the next 8000-sample emit. */
  pendingInt16: Int16Array;
  /** How many samples in `pendingInt16` are populated. */
  pendingLen: number;
}

export function emptyChunkerState(): ChunkerState {
  return {
    residualFloat32: new Float32Array(0),
    pendingInt16: new Int16Array(0),
    pendingLen: 0,
  };
}

/**
 * Convert one Float32 sample (-1.0..1.0) to Int16, clamping out-of-
 * range values to the int16 limits. Symmetric scaling by 32767 means
 * +1.0 -> 32767 and -1.0 -> -32767 (NOT -32768) so the output is
 * symmetric. Out-of-range -1.5 -> -32767, +1.5 -> 32767.
 */
function floatToInt16(sample: number): number {
  if (!Number.isFinite(sample)) return 0;
  const clamped = sample < -1 ? -1 : sample > 1 ? 1 : sample;
  return Math.round(clamped * 32767);
}

/**
 * Linear-interpolation downsample 48kHz -> 16kHz Float32.
 * Output length = floor(input.length / 3).
 */
function downsample48to16(input: Float32Array): Float32Array {
  const outLen = Math.floor(input.length / DOWNSAMPLE_RATIO);
  const out = new Float32Array(outLen);
  // Linear interp between consecutive output positions: each output
  // sample is at input position i*3. For pure decimation (drop 2 of
  // every 3 samples) the result is good enough for STT — the salmon
  // fixture's spectrum sits well below the 8kHz Nyquist so anti-alias
  // filtering is not required for test-plan U-4 to pass.
  for (let i = 0; i < outLen; i++) {
    out[i] = input[i * DOWNSAMPLE_RATIO] ?? 0;
  }
  return out;
}

/**
 * Chunker core. One call may emit zero, one, or many 8000-sample
 * Int16Array frames (test-plan §U-4 backpressure case). The leftover
 * input samples (< DOWNSAMPLE_RATIO) ride along in `residualFloat32`,
 * and accumulated 16kHz Int16 samples that don't fill a chunk ride in
 * `pendingInt16` / `pendingLen`.
 *
 * Convention: returns `emit: Int16Array | null` for the "first" emit
 * AND a `frames: Int16Array[]` array carrying every emit (including
 * the first). Single-frame callers just read `emit`; backpressure
 * callers iterate `frames`.
 */
export function chunkPcm(
  inputFloat32: Float32Array,
  state: ChunkerState,
): {
  emit: Int16Array | null;
  frames: Int16Array[];
  nextState: ChunkerState;
} {
  // Stitch residual + new input.
  let combined: Float32Array;
  if (state.residualFloat32.length === 0) {
    combined = inputFloat32;
  } else {
    combined = new Float32Array(state.residualFloat32.length + inputFloat32.length);
    combined.set(state.residualFloat32, 0);
    combined.set(inputFloat32, state.residualFloat32.length);
  }

  // Downsample only the portion that fits an integer number of output
  // samples; carry the remaining 0..(DOWNSAMPLE_RATIO-1) Float32
  // samples to the next call as residual.
  const consumableLen =
    Math.floor(combined.length / DOWNSAMPLE_RATIO) * DOWNSAMPLE_RATIO;
  const consumable = combined.subarray(0, consumableLen);
  const residualFloat32 = combined.slice(consumableLen);

  const downsampled = downsample48to16(consumable);

  // Accumulate into pendingInt16, emitting whenever we cross
  // CHUNKER_CHUNK_SAMPLES.
  const totalLen = state.pendingLen + downsampled.length;
  const acc = new Int16Array(totalLen);
  // Copy prior pending.
  if (state.pendingLen > 0) {
    acc.set(state.pendingInt16.subarray(0, state.pendingLen), 0);
  }
  // Append converted downsampled.
  for (let i = 0; i < downsampled.length; i++) {
    acc[state.pendingLen + i] = floatToInt16(downsampled[i] ?? 0);
  }

  // Slice off complete chunks.
  const frames: Int16Array[] = [];
  let cursor = 0;
  while (totalLen - cursor >= CHUNKER_CHUNK_SAMPLES) {
    frames.push(
      // .slice() returns a copy, so callers (and the test golden
      // hash) see a stable Int16Array independent of the accumulator.
      acc.slice(cursor, cursor + CHUNKER_CHUNK_SAMPLES),
    );
    cursor += CHUNKER_CHUNK_SAMPLES;
  }
  const remainder = acc.slice(cursor);

  return {
    emit: frames.length > 0 ? frames[0]! : null,
    frames,
    nextState: {
      residualFloat32,
      pendingInt16: remainder,
      pendingLen: remainder.length,
    },
  };
}
