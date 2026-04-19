/**
 * Unit-1 — createPeer argument-shape validation.
 * Spec: test-plan-design-ws-03.md §Unit Tests #1.
 */
import { describe, expect, it } from "vitest";
import {
  validateCreatePeerOpts,
  CreatePeerOptsError,
} from "../../src/internal/validate.js";

describe("validateCreatePeerOpts", () => {
  it("accepts a well-formed caller opts object", () => {
    const out = validateCreatePeerOpts({
      callId: "c1",
      role: "caller",
      signalingUrl: "ws://localhost:8765/signaling/c1",
    });
    expect(out).toEqual({
      callId: "c1",
      role: "caller",
      signalingUrl: "ws://localhost:8765/signaling/c1",
    });
  });

  it("accepts a well-formed callee opts object", () => {
    const out = validateCreatePeerOpts({
      callId: "c2",
      role: "callee",
      signalingUrl: "wss://example.com/signaling/c2",
    });
    expect(out.role).toBe("callee");
    expect(out.signalingUrl.startsWith("wss://")).toBe(true);
  });

  it("rejects role !== caller|callee", () => {
    expect(() =>
      validateCreatePeerOpts({
        callId: "c1",
        role: "observer",
        signalingUrl: "ws://x/y",
      }),
    ).toThrow(CreatePeerOptsError);
  });

  it("rejects empty callId", () => {
    expect(() =>
      validateCreatePeerOpts({
        callId: "",
        role: "caller",
        signalingUrl: "ws://x/y",
      }),
    ).toThrowError(/non-empty/);
  });

  it("rejects signalingUrl that is not ws/wss", () => {
    expect(() =>
      validateCreatePeerOpts({
        callId: "c1",
        role: "caller",
        signalingUrl: "http://x/y",
      }),
    ).toThrowError(/ws:\/\/ or wss:\/\//);
  });

  it("rejects missing callId with an actionable error", () => {
    expect(() =>
      validateCreatePeerOpts({
        role: "caller",
        signalingUrl: "ws://x/y",
      }),
    ).toThrowError(/callId/);
  });

  it("rejects missing role with an actionable error", () => {
    expect(() =>
      validateCreatePeerOpts({
        callId: "c1",
        signalingUrl: "ws://x/y",
      }),
    ).toThrowError(/role/);
  });

  it("rejects missing signalingUrl with an actionable error", () => {
    expect(() =>
      validateCreatePeerOpts({ callId: "c1", role: "caller" }),
    ).toThrowError(/signalingUrl/);
  });

  it("rejects non-object input", () => {
    expect(() => validateCreatePeerOpts(null)).toThrow(CreatePeerOptsError);
    expect(() => validateCreatePeerOpts("hello")).toThrow(CreatePeerOptsError);
    expect(() => validateCreatePeerOpts(42)).toThrow(CreatePeerOptsError);
  });
});
