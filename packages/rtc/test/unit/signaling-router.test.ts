/**
 * Unit-3 — signaling message handler routing.
 * Spec: test-plan-design-ws-03.md §Unit Tests #3.
 *
 * Each fixture frame is round-tripped through WS-02's
 * `SignalingMsgSchema` Zod parser before being passed to
 * `routeSignalingMsg`. This is the regression hook against WS-02
 * adding a new variant — if the union changes shape, this file fails.
 */
import { describe, expect, it, vi } from "vitest";
import { SignalingMsgSchema } from "@cactus/api-types/signaling";
import {
  routeSignalingMsg,
  UnhandledSignalingMsg,
  MalformedSignalingMsg,
  type SignalingHandlers,
} from "../../src/internal/signaling-router.js";

function makeHandlers(): SignalingHandlers & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    onOffer: vi.fn((sdp: string) => {
      calls.push(`offer:${sdp.length}`);
    }),
    onAnswer: vi.fn((sdp: string) => {
      calls.push(`answer:${sdp.length}`);
    }),
    onIce: vi.fn((c) => {
      calls.push(`ice:${c.sdpMLineIndex ?? "?"}`);
    }),
    onPeerCount: vi.fn((n) => {
      calls.push(`count:${n}`);
    }),
    onPeerJoined: vi.fn(() => {
      calls.push("joined");
    }),
    onPeerLeft: vi.fn(() => {
      calls.push("left");
    }),
  };
}

describe("routeSignalingMsg", () => {
  it("routes offer → onOffer with sdp string", () => {
    const h = makeHandlers();
    const msg = SignalingMsgSchema.parse({ type: "offer", sdp: "v=0\r\n..." });
    routeSignalingMsg(msg, h);
    expect(h.onOffer).toHaveBeenCalledWith("v=0\r\n...");
    expect(h.onAnswer).not.toHaveBeenCalled();
    expect(h.onIce).not.toHaveBeenCalled();
  });

  it("routes answer → onAnswer", () => {
    const h = makeHandlers();
    routeSignalingMsg(
      SignalingMsgSchema.parse({ type: "answer", sdp: "v=0\r\n..." }),
      h,
    );
    expect(h.onAnswer).toHaveBeenCalledWith("v=0\r\n...");
  });

  it("routes ice → onIce with the candidate object unchanged", () => {
    const h = makeHandlers();
    const candidate = {
      candidate: "candidate:1 1 udp 2122252543 192.168.0.1 50000 typ host",
      sdpMid: "0",
      sdpMLineIndex: 0,
    };
    routeSignalingMsg(
      SignalingMsgSchema.parse({ type: "ice", candidate }),
      h,
    );
    expect(h.onIce).toHaveBeenCalledTimes(1);
    expect(h.onIce).toHaveBeenCalledWith(candidate);
  });

  it("routes peer_count → onPeerCount", () => {
    const h = makeHandlers();
    routeSignalingMsg(
      SignalingMsgSchema.parse({ type: "peer_count", count: 2 }),
      h,
    );
    expect(h.onPeerCount).toHaveBeenCalledWith(2);
  });

  it("routes peer_joined → onPeerJoined (CP1 caller-flow trigger)", () => {
    const h = makeHandlers();
    routeSignalingMsg(SignalingMsgSchema.parse({ type: "peer_joined" }), h);
    expect(h.onPeerJoined).toHaveBeenCalledTimes(1);
  });

  it("routes peer_left → onPeerLeft", () => {
    const h = makeHandlers();
    routeSignalingMsg(SignalingMsgSchema.parse({ type: "peer_left" }), h);
    expect(h.onPeerLeft).toHaveBeenCalledTimes(1);
  });

  it("Zod rejects unknown type before reaching the router", () => {
    const result = SignalingMsgSchema.safeParse({
      type: "relay",
      payload: "x",
    });
    expect(result.success).toBe(false);
  });

  it("router itself throws UnhandledSignalingMsg on a synthetic unknown variant", () => {
    const h = makeHandlers();
    // Bypass Zod by casting to feed the router directly.
    expect(() =>
      routeSignalingMsg({ type: "relay" } as never, h),
    ).toThrow(UnhandledSignalingMsg);
  });

  it("router throws MalformedSignalingMsg on non-object input", () => {
    const h = makeHandlers();
    expect(() => routeSignalingMsg("hello" as never, h)).toThrow(
      MalformedSignalingMsg,
    );
    expect(() => routeSignalingMsg(null as never, h)).toThrow(
      MalformedSignalingMsg,
    );
  });
});
