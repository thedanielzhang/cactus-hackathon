/**
 * Pure-function signaling-message router.
 *
 * Per `test-plan-design-ws-03.md` §Unit-3 — every variant in the
 * WS-02-owned `SignalingMsg` union dispatches to a named handler.
 *
 * The exhaustive `_exhaustive: never` branch is the primary regression
 * hook against WS-02 adding a new variant: `tsc --noEmit` fails before
 * any test runs.
 */
import type { SignalingMsg, RTCIceCandidateInitLike } from "@cactus/api-types/signaling";

/** Per-variant handler bag. Pure dispatch — no I/O happens here. */
export interface SignalingHandlers {
  onOffer(sdp: string): void;
  onAnswer(sdp: string): void;
  onIce(candidate: RTCIceCandidateInitLike): void;
  onPeerCount(count: 1 | 2): void;
  onPeerJoined(): void;
  onPeerLeft(): void;
}

export class UnhandledSignalingMsg extends Error {
  constructor(payload: unknown) {
    super(`Unhandled signaling message variant: ${JSON.stringify(payload)}`);
    this.name = "UnhandledSignalingMsg";
  }
}

export class MalformedSignalingMsg extends Error {
  constructor(payload: unknown) {
    super(`Malformed signaling message (non-object): ${JSON.stringify(payload)}`);
    this.name = "MalformedSignalingMsg";
  }
}

/** Dispatch one parsed `SignalingMsg` to the matching handler. */
export function routeSignalingMsg(
  msg: SignalingMsg,
  handlers: SignalingHandlers,
): void {
  if (msg === null || typeof msg !== "object" || !("type" in msg)) {
    throw new MalformedSignalingMsg(msg);
  }
  switch (msg.type) {
    case "offer":
      handlers.onOffer(msg.sdp);
      return;
    case "answer":
      handlers.onAnswer(msg.sdp);
      return;
    case "ice":
      handlers.onIce(msg.candidate);
      return;
    case "peer_count":
      handlers.onPeerCount(msg.count);
      return;
    case "peer_joined":
      handlers.onPeerJoined();
      return;
    case "peer_left":
      handlers.onPeerLeft();
      return;
    default: {
      // Exhaustiveness check — fails at compile time if WS-02 adds a
      // new SignalingMsg variant without a corresponding case here.
      const _exhaustive: never = msg;
      void _exhaustive;
      throw new UnhandledSignalingMsg(msg);
    }
  }
}

/** Top-level guard for the raw `MessageEvent.data` we get off the wire.
 *  Throws `MalformedSignalingMsg` if the input cannot be a plain object. */
export function assertObjectShape(input: unknown): asserts input is Record<string, unknown> {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new MalformedSignalingMsg(input);
  }
}
