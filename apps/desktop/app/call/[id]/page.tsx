"use client";

/**
 * WS-15 /call/[id] page — three regions backed by the dispatcher (R-18).
 *
 * Layered components per test-plan U-3/U-5/U-6:
 *   1. `<CallHeader>` — peer name + topic label + hang-up button.
 *   2. `<TranscriptPane>` — utterances from `DispatcherState.utterances`.
 *   3. `<ToolPanel>` — staged / committed / discarded cards, correlated
 *      by `staging_id`.
 *
 * Phase 1.2 wiring:
 *   - Mock dispatcher today via `createMockDispatcher` because WS-09's
 *     `useDispatcherState` returns `EMPTY_DISPATCHER_STATE` until WS-09
 *     adds the runtime registry. The wiring is identical to the real
 *     hook signature (Dispatcher.subscribe + Dispatcher.getSnapshot)
 *     so the swap is local to this file.
 *   - `createPeerMock` for the WebRTC handle. CP1 acceptance swaps to
 *     real `createPeer({callId, role, signalingUrl})` when WS-03 ships.
 *   - `startAudioPipeline` is a no-op in this build; the real
 *     MediaStreamSource -> AudioWorklet -> WebSocket pipeline is wired
 *     in `src/lib/audio/audioWorkletStub.ts` once WS-07's `/infer/stt/ws`
 *     is reachable.
 *   - `idb-keyval` LocalStore lives at `src/lib/local-store/index.ts`
 *     so a follow-up tick can hand it to the local-tools executor.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { createPeer, createPeerMock, type PeerHandle } from "@cactus/rtc";
import {
  Dispatcher,
  makeErrorResultPayload,
  registerDispatcher,
  type DispatcherState,
  type ToolExecutor,
} from "@cactus/dispatcher";

import { CallHeader } from "../../../src/components/call-header";
import { TranscriptPane } from "../../../src/components/transcript-pane";
import { ToolPanel } from "../../../src/components/tool-panel";
import { MicMeter } from "../../../src/components/mic-meter";
import { startAudioPipeline } from "../../../src/lib/audio/audioWorkletStub";

/**
 * Shape that all three components consume. The real `Dispatcher` class
 * already satisfies it (`getSnapshot` + `subscribe`); retained as an
 * exported alias in case a test swaps in a hand-rolled stub.
 */
export interface DispatcherHandle {
  getSnapshot(): DispatcherState;
  subscribe(listener: () => void): () => void;
}

/**
 * No-op tool executor — the call page owns the dispatcher but cannot
 * run tools on its own. WS-10/11/12 replace this with real on-device /
 * cloud adapters. Returning `status: "error"` ensures any accidental
 * tool invocation surfaces visibly rather than silently hanging.
 */
const noopToolExecutor: ToolExecutor = {
  execute: async (_tool, _args, ctx) =>
    makeErrorResultPayload({
      stagingId: ctx.stagingId,
      message: "no tool executor wired",
    }),
};

export default function CallPage(): JSX.Element {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const search = useSearchParams();
  const callId = params?.id ?? "unknown";
  const role =
    (search?.get("role") as "caller" | "callee" | null) ?? "caller";
  const speaker: "self" | "peer" = "self";

  // ---------------------------------------------------------------
  // Dispatcher — real instance owned by this page. The tool executor
  // is a no-op for now; WS-10/11/12 wire the real on-device + cloud
  // executors. Registered under `callId` so any sibling component
  // can read it via `useDispatcherState`.
  // ---------------------------------------------------------------
  const dispatcher = useMemo<Dispatcher>(
    () => new Dispatcher({ callId, executor: noopToolExecutor }),
    [callId],
  );
  useEffect(() => registerDispatcher(callId, dispatcher), [callId, dispatcher]);

  // ---------------------------------------------------------------
  // Peer connection — real `createPeer` against WS-02 signaling stub by
  // default. Override via `?mock=1` to use `createPeerMock` (the path
  // WS-15's UI tests took before WS-03 shipped). Override the signaling
  // URL via `?signaling=ws://...` so the same page works against either
  // the localhost stub (default port 8765) or a deployed relay.
  // ---------------------------------------------------------------
  const useMock = search?.get("mock") === "1";
  const signalingUrl =
    search?.get("signaling") ??
    `ws://${typeof window !== "undefined" ? window.location.hostname : "localhost"}:8765/signaling/${encodeURIComponent(callId)}`;
  const peerRef = useRef<PeerHandle | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const [connected, setConnected] = useState(false);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [micError, setMicError] = useState<string | null>(null);

  useEffect(() => {
    let peer: PeerHandle;
    try {
      peer = useMock
        ? createPeerMock({
            onRemoteStream: () => setConnected(true),
          })
        : createPeer({ callId, role, signalingUrl });
    } catch (err) {
      // SSR / non-browser fallback path. Surface the error to console
      // and degrade to the mock so the page still renders.
      console.warn("createPeer fallback to mock:", err);
      peer = createPeerMock({
        onRemoteStream: () => setConnected(true),
      });
    }
    peerRef.current = peer;
    setLocalStream(peer.localStream);
    setMicError(null);
    // Wire a remote-stream subscription that flips `connected` on first
    // emission and attaches the stream to the hidden <audio> element so
    // the user actually hears the peer.
    const unsubRemote = peer.remoteStream$.subscribe((stream) => {
      setConnected(true);
      if (remoteAudioRef.current) {
        remoteAudioRef.current.srcObject = stream;
      }
    });
    const unsubError = peer.localError$.subscribe((err) => {
      setMicError(err.message || "Microphone unavailable");
    });
    // Real peer mutates localStream in-place after getUserMedia resolves;
    // nudge the meter after a tick so it rebinds to the freshly-tracked
    // stream. The state setter is referentially-stable across renders.
    const micPoll = setInterval(() => {
      if (peer.localStream.getAudioTracks().length > 0) {
        setLocalStream(peer.localStream);
        clearInterval(micPoll);
      }
    }, 200);

    // Audio pipeline is a no-op in this build (worklet wired in
    // `audioWorkletStub.ts`). Wiring it here keeps the real call site
    // honest about lifetime — the handle is torn down on hangup.
    const sttBase =
      process.env.NEXT_PUBLIC_STT_WS_URL ?? "ws://localhost:8010";
    const pipeline = startAudioPipeline({
      callId,
      speaker,
      stream: peer.localStream,
      sttWsUrl: `${sttBase}/infer/stt/ws?call_id=${encodeURIComponent(callId)}`,
      onUtterance: (env) => dispatcher.apply(env),
    });

    return () => {
      unsubRemote();
      unsubError();
      clearInterval(micPoll);
      pipeline.stop();
      peer.hangup();
      peerRef.current = null;
    };
  }, [callId, role, signalingUrl, speaker, useMock]);

  const handleHangup = (): void => {
    peerRef.current?.hangup();
    router.push("/contacts");
  };

  // Expose minimal debug surface for Playwright tests per test-plan
  // §I-6 (`window.__debug.peer.iceConnectionState`). Mock peers never
  // reach `connected` via real ICE; we surface the synthetic flag.
  useEffect(() => {
    if (typeof window !== "undefined") {
      (window as unknown as Record<string, unknown>).__debug = {
        peer: { iceConnectionState: connected ? "connected" : "new" },
        callId,
        role,
      };
    }
  }, [connected, callId, role]);

  return (
    <main
      data-testid="in-call-root"
      data-ice-connected={connected ? "true" : "false"}
      data-call-id={callId}
      data-role={role}
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100vh",
        maxWidth: 800,
        margin: "0 auto",
      }}
    >
      <CallHeader
        callId={callId}
        connected={connected}
        onHangup={handleHangup}
        dispatcher={dispatcher}
      />
      {micError ? (
        <div
          role="alert"
          data-testid="mic-error-banner"
          style={{
            background: "#fde2e2",
            color: "#8a1f1f",
            padding: "10px 14px",
            borderLeft: "4px solid #c53030",
            fontSize: 13,
          }}
        >
          <strong>Microphone unavailable:</strong> {micError}
          <br />
          <span style={{ opacity: 0.85 }}>
            Click the lock icon in the address bar → Site settings →
            Microphone → Allow, then reload.
          </span>
        </div>
      ) : null}
      <MicMeter stream={localStream} />
      <TranscriptPane dispatcher={dispatcher} />
      <ToolPanel dispatcher={dispatcher} />
      <audio
        ref={remoteAudioRef}
        autoPlay
        playsInline
        data-testid="remote-audio"
        style={{ display: "none" }}
      />
    </main>
  );
}
