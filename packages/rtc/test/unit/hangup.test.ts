/**
 * Unit-2 — teardownPeer cleanup ordering + idempotency.
 * Spec: test-plan-design-ws-03.md §Unit Tests #2.
 */
import { describe, expect, it, vi } from "vitest";
import { teardownPeer } from "../../src/internal/teardown.js";

function makeFakePc() {
  const calls: string[] = [];
  const stopA = vi.fn(() => {
    calls.push("track.stop");
  });
  const close = vi.fn(() => {
    calls.push("pc.close");
  });
  return {
    calls,
    stopA,
    close,
    pc: {
      getSenders() {
        return [
          { track: { stop: stopA } },
          { track: null }, // recvonly transceiver
        ];
      },
      close,
    },
  };
}

describe("teardownPeer", () => {
  it("calls every sender's track.stop() exactly once", () => {
    const f = makeFakePc();
    teardownPeer({ pc: f.pc });
    expect(f.stopA).toHaveBeenCalledTimes(1);
  });

  it("does NOT throw when a sender has track:null (recvonly transceivers)", () => {
    const f = makeFakePc();
    expect(() => teardownPeer({ pc: f.pc })).not.toThrow();
  });

  it("calls pc.close() exactly once, AFTER all track.stop() calls", () => {
    const f = makeFakePc();
    teardownPeer({ pc: f.pc });
    expect(f.close).toHaveBeenCalledTimes(1);
    // Ordering: stop must precede close in the recorded call log.
    expect(f.calls).toEqual(["track.stop", "pc.close"]);
  });

  it("invokes signaling WebSocket close(1000, 'hangup') when ws is open", () => {
    const f = makeFakePc();
    const wsClose = vi.fn();
    teardownPeer({
      pc: f.pc,
      signalingWs: { close: wsClose, readyState: 1 /* OPEN */ },
    });
    expect(wsClose).toHaveBeenCalledTimes(1);
    expect(wsClose).toHaveBeenCalledWith(1000, "hangup");
  });

  it("does not call ws.close again when the socket is already closing/closed", () => {
    const f = makeFakePc();
    const wsClose = vi.fn();
    teardownPeer({
      pc: f.pc,
      signalingWs: { close: wsClose, readyState: 3 /* CLOSED */ },
    });
    expect(wsClose).not.toHaveBeenCalled();
  });

  it("is idempotent — second call is a no-op (React StrictMode safe)", () => {
    const f = makeFakePc();
    const state = { closed: false };
    teardownPeer({ pc: f.pc, state });
    teardownPeer({ pc: f.pc, state });
    expect(f.stopA).toHaveBeenCalledTimes(1);
    expect(f.close).toHaveBeenCalledTimes(1);
  });
});
