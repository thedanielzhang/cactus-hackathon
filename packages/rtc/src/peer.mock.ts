/**
 * WS-03 MOCKS-ONLY — `createPeerMock` fake peer handle for consumer UI work.
 *
 * Published for WS-14 (iOS in-call screen) and WS-15 (desktop in-call screen)
 * so render code can call `.localStream`, `.remoteStream$.subscribe(...)`,
 * and `.hangup()` without booting a real `RTCPeerConnection` or the
 * `react-native-webrtc` native module.
 *
 * The returned `MediaStream` carries a synthetic audio track. Two code paths:
 *
 *   1. **Browser / jsdom / Playwright** — if `window.AudioContext` (or
 *      `webkitAudioContext`) is available, we build a 440 Hz `OscillatorNode`
 *      gained to near-silence (-60 dBFS), routed through a
 *      `MediaStreamAudioDestinationNode`. The resulting `.stream` is a real
 *      `MediaStream` with a live audio track the consumer can attach to
 *      `<audio srcObject>` / `<RTCView>` without errors.
 *
 *   2. **Node / any env without Web Audio** — we fall back to an empty
 *      `MediaStream()` constructor when available, or a stub object that
 *      satisfies the `.getTracks()` / track-ended shape the consumer will
 *      query. The unit-test environment only needs the shape, not a real
 *      audio source.
 *
 * Everything here is deliberately dependency-free: no `rxjs`, no `wrtc`,
 * no native module loads. The real `createPeer` (see `peer.ts`) is a
 * throw-not-implemented stub until Phase 1.2 adds `react-native-webrtc` +
 * browser-native plumbing.
 */

// ----------------------------------------------------------------------
// Exported shape — pinned by the WS-03 mocks-only brief.
// ----------------------------------------------------------------------

export interface PeerHandle {
  /**
   * Opaque peer-connection handle. In the mock this is a minimal stub with
   * only `.close()` wired; the real implementation will return the actual
   * `RTCPeerConnection`. Consumers are expected to treat it as opaque and
   * only call documented methods.
   */
  pc: { close(): void };

  /**
   * The local microphone MediaStream the consumer attaches to (a) the
   * WebRTC sender, and (b) any local STT pipeline (WS-06 on iOS,
   * WS-07/WS-15 on desktop). Single handle, single mic consumer — rules
   * out the "two mic consumers" audio-session collision path flagged as
   * plan.md risk 4.
   */
  localStream: MediaStream;

  /**
   * Subscribable remote-stream handle. The real implementation emits once
   * on the first `ontrack` and then completes on `hangup()`. The mock
   * emits once after a short async tick (next microtask) so consumer
   * `useEffect` mount logic runs before the first value arrives —
   * matching the real BehaviorSubject-style late-subscriber semantics
   * that WS-14/WS-15 rely on.
   */
  remoteStream$: {
    /**
     * Subscribe to remote-stream emissions. The callback fires with the
     * current stream (if any) synchronously on subscribe, and again on
     * each future emission. Returns an unsubscribe function.
     */
    subscribe(cb: (s: MediaStream) => void): () => void;
  };

  /**
   * Subscribable local-mic-error handle. Real implementation emits once
   * if `getUserMedia` rejects (permission denied, no device, etc.). Mock
   * never emits. Lets the UI surface a banner instead of silent failure.
   */
  localError$: {
    subscribe(cb: (err: Error) => void): () => void;
  };

  /**
   * Idempotent teardown. Stops every local track, emits `null` / completes
   * the remote-stream subscription, closes the underlying peer handle.
   * Safe to call twice (React StrictMode effect-cleanup double-fire must
   * not throw).
   */
  hangup(): void;
}

export interface CreatePeerMockOpts {
  /**
   * Fired once `localStream` is built. Consumer can attach it to an
   * `<RTCView streamURL={…}>` / `<audio srcObject={…}>` to let the mount
   * path exercise the same code path as the real implementation.
   */
  onLocalStream?: (s: MediaStream) => void;

  /**
   * Fired on the first synthetic remote-stream emission. Equivalent to
   * subscribing to `remoteStream$` and taking the first value.
   */
  onRemoteStream?: (s: MediaStream) => void;
}

// ----------------------------------------------------------------------
// Internal: a tiny BehaviorSubject-like container. We don't import rxjs
// because this package must stay dependency-free for the mocks-only phase.
// ----------------------------------------------------------------------

class MiniSubject<T> {
  private value: T | null = null;
  private subscribers: Array<(v: T) => void> = [];
  private completed = false;

  next(v: T): void {
    if (this.completed) return;
    this.value = v;
    for (const s of this.subscribers) s(v);
  }

  subscribe(cb: (v: T) => void): () => void {
    if (this.completed) return () => {};
    this.subscribers.push(cb);
    if (this.value !== null) cb(this.value);
    return () => {
      const i = this.subscribers.indexOf(cb);
      if (i >= 0) this.subscribers.splice(i, 1);
    };
  }

  complete(): void {
    this.completed = true;
    this.subscribers = [];
  }
}

// ----------------------------------------------------------------------
// MediaStream builders — pick the best synthetic source available.
// ----------------------------------------------------------------------

type AudioCtor = typeof AudioContext;

function getAudioContextCtor(): AudioCtor | null {
  // Browser / jsdom / Playwright path.
  const g = globalThis as unknown as {
    AudioContext?: AudioCtor;
    webkitAudioContext?: AudioCtor;
  };
  return g.AudioContext ?? g.webkitAudioContext ?? null;
}

/**
 * Build a `MediaStream` carrying a near-silent 440 Hz sine. Used in
 * browser-like environments only.
 */
function buildToneStream(): MediaStream {
  const Ctor = getAudioContextCtor();
  if (!Ctor) {
    throw new Error("buildToneStream requires Web Audio API");
  }
  const ctx = new Ctor();
  const osc = ctx.createOscillator();
  osc.type = "sine";
  osc.frequency.value = 440;

  const gain = ctx.createGain();
  // -60 dBFS — audible only if the consumer deliberately cranks the
  // volume; keeps CI / dev-loop headphone users happy.
  gain.gain.value = 0.001;

  const dest = ctx.createMediaStreamDestination();
  osc.connect(gain).connect(dest);
  osc.start();

  return dest.stream;
}

/**
 * Fallback: return something shape-compatible with `MediaStream`. In Node,
 * `MediaStream` is not a global; we return a minimal stub that satisfies
 * the shape downstream unit tests query (getTracks / getAudioTracks / id).
 */
function buildEmptyStream(): MediaStream {
  // Real browser path — empty stream is fine.
  const g = globalThis as unknown as { MediaStream?: typeof MediaStream };
  if (typeof g.MediaStream === "function") {
    try {
      return new g.MediaStream();
    } catch {
      // Some jsdom builds throw on the zero-arg constructor; fall through.
    }
  }
  // Node / stub path — hand-rolled object shaped like MediaStream.
  const stubTrack = {
    kind: "audio" as const,
    id: "mock-track-" + Math.random().toString(36).slice(2, 10),
    enabled: true,
    readyState: "live" as MediaStreamTrackState,
    stop() {
      // no-op; track teardown intentionally does nothing in Node stub.
      (this as { readyState: MediaStreamTrackState }).readyState = "ended";
    },
  };
  const tracks: unknown[] = [stubTrack];
  const stub = {
    id: "mock-stream-" + Math.random().toString(36).slice(2, 10),
    active: true,
    getTracks: () => tracks.slice(),
    getAudioTracks: () => tracks.slice(),
    getVideoTracks: () => [],
  };
  return stub as unknown as MediaStream;
}

/**
 * Best-effort synthetic `MediaStream`. Tries Web Audio; on failure returns
 * the empty-stream fallback.
 */
function buildFakeMediaStream(): MediaStream {
  try {
    if (getAudioContextCtor()) return buildToneStream();
  } catch {
    // fall through to empty
  }
  return buildEmptyStream();
}

// ----------------------------------------------------------------------
// Public entry point.
// ----------------------------------------------------------------------

export function createPeerMock(opts: CreatePeerMockOpts = {}): PeerHandle {
  const localStream = buildFakeMediaStream();
  opts.onLocalStream?.(localStream);

  const remote$ = new MiniSubject<MediaStream>();
  // Emit the first synthetic remote stream on the next microtask so consumer
  // mount effects have a chance to subscribe first — matches the real
  // implementation's behavior where `ontrack` fires after the peer-connection
  // has been constructed and the offer/answer round-trip completes.
  Promise.resolve().then(() => {
    if (hungUp) return;
    const remote = buildFakeMediaStream();
    remote$.next(remote);
    opts.onRemoteStream?.(remote);
  });

  let hungUp = false;
  const pc = {
    close(): void {
      // The real pc.close() is idempotent on Chromium and on
      // react-native-webrtc; mirror that here.
    },
  };

  const hangup = (): void => {
    if (hungUp) return;
    hungUp = true;
    // Stop local tracks — consumer may have handed the stream to multiple
    // consumers (WebRTC sender + STT pipeline); stopping the tracks here
    // tears them all down at once.
    try {
      for (const t of localStream.getTracks()) {
        t.stop();
      }
    } catch {
      // Stub streams may not fully implement getTracks; ignore.
    }
    remote$.complete();
    pc.close();
  };

  return {
    pc,
    localStream,
    remoteStream$: {
      subscribe: (cb: (s: MediaStream) => void): (() => void) =>
        remote$.subscribe(cb),
    },
    // Mock never emits a mic error — permission/device failures only
    // happen on the real browser path. Shape matches peer.ts.
    localError$: {
      subscribe: (_cb: (err: Error) => void): (() => void) => () => {},
    },
    hangup,
  };
}
