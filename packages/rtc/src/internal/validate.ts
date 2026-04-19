/**
 * Pure-function argument validation for `createPeer`.
 *
 * Lifted out of `peer.ts` so the unit-test layer can exercise every
 * rejection path without booting a real `RTCPeerConnection` (per
 * `test-plan-design-ws-03.md` §Unit-1).
 *
 * Errors thrown here all use `CreatePeerOptsError` so callers can
 * distinguish argument-shape failures from later transport errors.
 */
import type { CreatePeerOpts } from "../peer.js";

export class CreatePeerOptsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CreatePeerOptsError";
  }
}

/** Throws `CreatePeerOptsError` on any malformed input; returns the
 *  narrowed `CreatePeerOpts` on success. */
export function validateCreatePeerOpts(opts: unknown): CreatePeerOpts {
  if (opts === null || typeof opts !== "object") {
    throw new CreatePeerOptsError(
      "createPeer: opts must be an object with {callId, role, signalingUrl}",
    );
  }
  const o = opts as Record<string, unknown>;

  if (typeof o.callId !== "string") {
    throw new CreatePeerOptsError(
      "createPeer: missing or non-string `callId` (signaling server keys " +
        "the relay room by this value).",
    );
  }
  if (o.callId.length === 0) {
    throw new CreatePeerOptsError(
      "createPeer: `callId` must be a non-empty string (empty string " +
        "silently collides with another peer's room key).",
    );
  }

  if (typeof o.role !== "string" || (o.role !== "caller" && o.role !== "callee")) {
    throw new CreatePeerOptsError(
      `createPeer: \`role\` must be "caller" or "callee" (got ${JSON.stringify(o.role)})`,
    );
  }

  if (typeof o.signalingUrl !== "string") {
    throw new CreatePeerOptsError(
      "createPeer: missing or non-string `signalingUrl`",
    );
  }
  if (!o.signalingUrl.startsWith("ws://") && !o.signalingUrl.startsWith("wss://")) {
    throw new CreatePeerOptsError(
      `createPeer: \`signalingUrl\` must start with ws:// or wss:// (got ${JSON.stringify(o.signalingUrl)})`,
    );
  }

  return {
    callId: o.callId,
    role: o.role,
    signalingUrl: o.signalingUrl,
  };
}
