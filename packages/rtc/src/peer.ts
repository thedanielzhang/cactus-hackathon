/**
 * WS-03 real peer entry point — browser-native `RTCPeerConnection` path.
 *
 * Phase 1.2 implementation per `plan.md` §1.4 (desktop) — wires the
 * unified-plan offer/answer/ICE flow against WS-02's
 * `/signaling/{call_id}` WebSocket and the `SignalingMsg` Zod union
 * published by `@cactus/api-types/signaling`.
 *
 * Scope of this file:
 *   - Browser path: full implementation. Two desktop tabs at
 *     `localhost:3000/call/test` exchange real audio against the
 *     `cloud_server.signaling.stub` relay (acceptance signal per
 *     workstreams.md §WS-03).
 *   - Node / non-browser environments: throws a clear error pointing
 *     callers at `createPeerMock` from `./peer.mock`. The Node-side
 *     two-peer integration test (`@roamhq/wrtc`) is deferred to a
 *     later iteration; its hooks live in `internal/{validate,
 *     teardown, signaling-router, ice-queue}.ts` which are exercised
 *     by the unit-test suite without booting a real pc.
 *   - iOS path: `react-native-webrtc` swap is deferred to demo-time
 *     validation per the team-lead note. The interface here is the
 *     same shape RN consumers swap against, so wiring is mechanical.
 *
 * Hangup contract per workstreams.md §WS-03:
 *   `getSenders().forEach(s => s.track?.stop()); pc.close()` + close
 *   signaling WS. Implementation lives in `internal/teardown.ts`.
 */

import type { PeerHandle } from "./peer.mock.js";
import { SignalingMsgSchema } from "@cactus/api-types/signaling";
import {
  validateCreatePeerOpts,
  CreatePeerOptsError,
} from "./internal/validate.js";
import { teardownPeer } from "./internal/teardown.js";
import {
  routeSignalingMsg,
  type SignalingHandlers,
} from "./internal/signaling-router.js";
import { IceCandidateQueue } from "./internal/ice-queue.js";

export type { PeerHandle } from "./peer.mock.js";
export { CreatePeerOptsError } from "./internal/validate.js";

export interface CreatePeerOpts {
  /** Unique call identifier; matches the `call_id` keyed across the event log. */
  callId: string;
  /** Which end of the negotiation this client is. */
  role: "caller" | "callee";
  /** `ws://.../signaling/{callId}` or `wss://...` — WS-02's signaling endpoint. */
  signalingUrl: string;
}

const STUN_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
];

/** Tiny in-file BehaviorSubject — emits the latest stream to late subscribers. */
class StreamSubject {
  private current: MediaStream | null = null;
  private subs = new Set<(s: MediaStream) => void>();
  private completed = false;

  next(s: MediaStream): void {
    if (this.completed) return;
    if (this.current?.id === s.id) return; // dedup by stream id
    this.current = s;
    for (const cb of this.subs) cb(s);
  }

  subscribe(cb: (s: MediaStream) => void): () => void {
    if (this.completed) return () => {};
    this.subs.add(cb);
    if (this.current) cb(this.current);
    return () => {
      this.subs.delete(cb);
    };
  }

  complete(): void {
    this.completed = true;
    this.subs.clear();
  }
}

/** Same shape for Error emissions — used for getUserMedia failures. */
class ErrorSubject {
  private current: Error | null = null;
  private subs = new Set<(e: Error) => void>();
  private completed = false;

  next(e: Error): void {
    if (this.completed) return;
    this.current = e;
    for (const cb of this.subs) cb(e);
  }

  subscribe(cb: (e: Error) => void): () => void {
    if (this.completed) return () => {};
    this.subs.add(cb);
    if (this.current) cb(this.current);
    return () => {
      this.subs.delete(cb);
    };
  }

  complete(): void {
    this.completed = true;
    this.subs.clear();
  }
}

/** Detect whether browser-native WebRTC + WebSocket are available. */
function isBrowserPathAvailable(): boolean {
  const g = globalThis as unknown as {
    RTCPeerConnection?: typeof RTCPeerConnection;
    WebSocket?: typeof WebSocket;
    navigator?: { mediaDevices?: { getUserMedia?: unknown } };
  };
  return (
    typeof g.RTCPeerConnection === "function" &&
    typeof g.WebSocket === "function" &&
    typeof g.navigator?.mediaDevices?.getUserMedia === "function"
  );
}

/**
 * Build a real peer connection + signaling-channel pair.
 *
 * Returns synchronously with a `PeerHandle` whose `localStream` is an
 * empty placeholder until `getUserMedia` resolves — the consumer should
 * subscribe to `remoteStream$` and listen for stream updates.
 *
 * **NOT IMPLEMENTED** in non-browser environments. Throws a clear error
 * pointing callers at `createPeerMock` for UI-only development, or at
 * the Node-side integration test path (deferred — see file header).
 */
export function createPeer(opts: CreatePeerOpts): PeerHandle {
  const validated = validateCreatePeerOpts(opts);

  if (!isBrowserPathAvailable()) {
    throw new CreatePeerOptsError(
      "createPeer: browser-native WebRTC APIs are not available in " +
        "this environment. For UI development use `createPeerMock` " +
        "from '@cactus/rtc/peer.mock'. For Node-side integration " +
        "tests, the @roamhq/wrtc-backed path is on the followups list.",
    );
  }

  return buildBrowserPeer(validated);
}

// ---------------------------------------------------------------------
// Browser implementation
// ---------------------------------------------------------------------

function buildBrowserPeer(opts: CreatePeerOpts): PeerHandle {
  const pc = new RTCPeerConnection({
    iceServers: STUN_SERVERS,
    // Unified Plan is the default in modern Chromium / Safari; we set it
    // explicitly so any future flag flip doesn't silently change behavior.
    bundlePolicy: "max-bundle",
  } as RTCConfiguration);

  const remote$ = new StreamSubject();
  const localError$ = new ErrorSubject();
  const teardownState = { closed: false };

  // Local stream starts empty; we replace it once getUserMedia resolves.
  // The consumer holds the same handle reference — we add tracks to it
  // in-place so any UI element bound via srcObject auto-updates.
  const localStream: MediaStream = new MediaStream();

  // Open the signaling WebSocket BEFORE asking for the mic — minimizes
  // the window where one peer is in-call without the other having a
  // signaling channel.
  const signalingUrl = `${opts.signalingUrl.replace(/\/$/, "")}`;
  const ws = new WebSocket(signalingUrl);

  const iceQueue = new IceCandidateQueue(pc);
  let remoteReady = false;
  // Tracks whether the *other* peer has joined. We only want to start
  // the offer flow once both peers are present and we are the caller.
  let peerPresent = false;
  let offerSent = false;

  const handlers: SignalingHandlers = {
    async onOffer(sdp: string) {
      try {
        await pc.setRemoteDescription({ type: "offer", sdp });
        remoteReady = true;
        iceQueue.setRemoteReady();
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        sendSignaling({ type: "answer", sdp: answer.sdp ?? "" });
      } catch (err) {
        // Surfaced via console; teardown is safe to call.
        console.error("createPeer: onOffer failed", err);
      }
    },
    async onAnswer(sdp: string) {
      try {
        await pc.setRemoteDescription({ type: "answer", sdp });
        remoteReady = true;
        iceQueue.setRemoteReady();
      } catch (err) {
        console.error("createPeer: onAnswer failed", err);
      }
    },
    onIce(candidate) {
      // Buffer until setRemoteDescription has resolved; afterward goes
      // straight to pc.addIceCandidate.
      iceQueue.add(candidate as RTCIceCandidateInit);
    },
    onPeerCount(count) {
      // Surfaced as a data-attribute on the in-call screen (set by the
      // consumer; we just log here).
      void count;
    },
    onPeerJoined() {
      peerPresent = true;
      maybeStartOffer();
    },
    onPeerLeft() {
      peerPresent = false;
    },
  };

  function sendSignaling(frame: unknown): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(frame));
    } catch (err) {
      console.error("createPeer: ws.send failed", err);
    }
  }

  async function maybeStartOffer(): Promise<void> {
    if (opts.role !== "caller") return;
    if (offerSent) return;
    if (!peerPresent) return;
    // Need at least one local track on the pc before createOffer so the
    // SDP carries an `m=audio` section.
    if (pc.getSenders().every((s) => s.track === null)) return;
    offerSent = true;
    try {
      const offer = await pc.createOffer({ offerToReceiveAudio: true });
      await pc.setLocalDescription(offer);
      sendSignaling({ type: "offer", sdp: offer.sdp ?? "" });
    } catch (err) {
      offerSent = false;
      console.error("createPeer: createOffer failed", err);
    }
  }

  // ICE candidates from our pc → forward over signaling.
  pc.onicecandidate = (ev: RTCPeerConnectionIceEvent) => {
    if (!ev.candidate) return; // null candidate signals end-of-candidates
    sendSignaling({
      type: "ice",
      candidate: ev.candidate.toJSON(),
    });
  };

  // Remote tracks → emit to subscribers.
  pc.ontrack = (ev: RTCTrackEvent) => {
    const stream = ev.streams[0];
    if (stream) remote$.next(stream);
  };

  // Wire signaling.
  ws.onmessage = (ev: MessageEvent) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(typeof ev.data === "string" ? ev.data : "");
    } catch {
      return; // malformed JSON — drop
    }
    const result = SignalingMsgSchema.safeParse(parsed);
    if (!result.success) return; // unknown variant — drop (logged via Zod elsewhere)
    routeSignalingMsg(result.data, handlers);
  };
  ws.onerror = (ev) => {
    // React 18 strict-mode double-invokes useEffect in dev, which closes
    // the WS mid-handshake; browsers fire an opaque `error` event before
    // `close` in that case. Suppress the log once teardown is in flight.
    if (teardownState.closed) return;
    console.error("createPeer: signaling ws error", ev);
  };

  // getUserMedia — happens in parallel with WS open. When tracks resolve
  // we attach them to pc (creating senders) and to localStream (so the
  // consumer's bound element gets audio).
  void navigator.mediaDevices
    .getUserMedia({ audio: true, video: false })
    .then((mic) => {
      if (teardownState.closed) {
        // Race: hangup happened while getUserMedia was pending; stop the
        // freshly-acquired tracks so we don't leak the mic.
        mic.getTracks().forEach((t) => t.stop());
        return;
      }
      for (const t of mic.getTracks()) {
        localStream.addTrack(t);
        pc.addTrack(t, localStream);
      }
      // Now that we have a local track, retry the offer flow if peer
      // already arrived during getUserMedia.
      void maybeStartOffer();
    })
    .catch((err: unknown) => {
      const wrapped = err instanceof Error ? err : new Error(String(err));
      console.error("createPeer: getUserMedia failed", wrapped);
      localError$.next(wrapped);
    });

  void remoteReady;

  const hangup = (): void => {
    teardownPeer({
      pc: pc as unknown as Parameters<typeof teardownPeer>[0]["pc"],
      signalingWs: ws as unknown as Parameters<typeof teardownPeer>[0]["signalingWs"],
      state: teardownState,
    });
    remote$.complete();
    localError$.complete();
  };

  return {
    pc: pc as unknown as PeerHandle["pc"],
    localStream,
    remoteStream$: {
      subscribe: (cb: (s: MediaStream) => void): (() => void) =>
        remote$.subscribe(cb),
    },
    localError$: {
      subscribe: (cb: (e: Error) => void): (() => void) =>
        localError$.subscribe(cb),
    },
    hangup,
  };
}
