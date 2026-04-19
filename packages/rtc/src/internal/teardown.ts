/**
 * Pure-function peer teardown sequence.
 *
 * Per `test-plan-design-ws-03.md` §Unit-2 — chromium logs
 * "InvalidStateError: signalingState is 'closed'" if you stop tracks
 * after closing the peer connection. The ordering here matters:
 *
 *   1. stop every sender's track (with the optional-chain in case
 *      the sender is recvonly and `track` is null);
 *   2. THEN close the peer connection;
 *   3. THEN close the signaling WebSocket with normal-close 1000.
 *
 * Idempotent — calling twice is safe (React StrictMode double cleanup).
 */

/** Minimal sender shape — matches the parts of `RTCRtpSender` we touch. */
export interface TeardownSender {
  track: { stop(): void } | null;
}

/** Minimal pc shape — matches the parts of `RTCPeerConnection` we touch. */
export interface TeardownPc {
  getSenders(): readonly TeardownSender[];
  close(): void;
}

/** Minimal WebSocket shape — `close(code, reason)` is what we call. */
export interface TeardownWs {
  close(code?: number, reason?: string): void;
  /** Closing already? readyState 2|3 means we don't try to close again. */
  readyState?: number;
}

export interface TeardownArgs {
  pc: TeardownPc;
  signalingWs?: TeardownWs | null;
  /** Idempotency latch — pass a `{value: false}` cell shared across calls. */
  state?: { closed: boolean };
}

const WS_OPEN = 1;
const WS_CONNECTING = 0;

export function teardownPeer(args: TeardownArgs): void {
  const state = args.state ?? { closed: false };
  if (state.closed) return;
  state.closed = true;

  // 1. stop sender tracks
  try {
    for (const s of args.pc.getSenders()) {
      // Optional-chain: senders for `recvonly` transceivers have no track.
      s.track?.stop();
    }
  } catch (err) {
    // Some implementations throw if `getSenders` is called after close.
    // We are explicitly trying to defend against the close-before-stop
    // ordering bug, so swallow + continue.
    void err;
  }

  // 2. close the pc
  try {
    args.pc.close();
  } catch (err) {
    void err;
  }

  // 3. close the signaling WebSocket (only if open / connecting).
  const ws = args.signalingWs;
  if (ws) {
    try {
      const rs = ws.readyState;
      if (rs === undefined || rs === WS_OPEN || rs === WS_CONNECTING) {
        ws.close(1000, "hangup");
      }
    } catch (err) {
      void err;
    }
  }
}
