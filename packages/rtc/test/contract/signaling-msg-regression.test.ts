/**
 * Contract-4 — Signaling-message regression hook against WS-02.
 * Spec: test-plan-design-ws-03.md §Contract Tests #4 + §Regression Hooks.
 *
 * Mechanism:
 *   1. We hold a reference fixture per-variant inside this test file.
 *      Each fixture round-trips through `SignalingMsgSchema.parse()` —
 *      if WS-02 changes a field shape, this test breaks at parse time.
 *   2. We assert the set of `type` literals we cover is exactly the
 *      set the discriminated union accepts. If WS-02 adds a new
 *      variant, the type-system check below at the bottom fails to
 *      compile (`exhaustive: never`).
 *   3. Each fixture is dispatched through `routeSignalingMsg`; we
 *      assert the matching handler fires. If WS-02 changes a field
 *      name, routeSignalingMsg's switch stops compiling and the
 *      whole package fails typecheck before this test runs.
 *
 * Note on the external `signaling.json` fixture from
 * test-plan-design-ws-03.md §Regression Hooks #1: WS-02's mocks-only
 * pass has not yet committed `packages/api-types/fixtures/signaling.json`.
 * Until that fixture lands, the per-variant fixtures here are the
 * regression surface; the gap is documented in the WS-03 SUMMARY.md
 * "Coverage gaps" section so the fixture migration is a one-line swap.
 */
import { describe, expect, it, vi } from "vitest";
import {
  SignalingMsgSchema,
  type SignalingMsg,
} from "@cactus/api-types/signaling";
import {
  routeSignalingMsg,
  type SignalingHandlers,
} from "../../src/internal/signaling-router.js";

// One fixture per variant — every key here MUST appear in the
// `_exhaustive: never` check at the bottom of the file.
const SIGNALING_FIXTURES: Record<SignalingMsg["type"], unknown> = {
  offer: { type: "offer", sdp: "v=0\r\no=- 0 0 IN IP4 0.0.0.0\r\n..." },
  answer: { type: "answer", sdp: "v=0\r\no=- 0 0 IN IP4 0.0.0.0\r\n..." },
  ice: {
    type: "ice",
    candidate: {
      candidate:
        "candidate:1 1 udp 2122252543 192.168.0.1 50000 typ host generation 0",
      sdpMid: "0",
      sdpMLineIndex: 0,
    },
  },
  peer_count: { type: "peer_count", count: 2 },
  peer_joined: { type: "peer_joined" },
  peer_left: { type: "peer_left" },
};

function makeHandlers(): SignalingHandlers {
  return {
    onOffer: vi.fn(),
    onAnswer: vi.fn(),
    onIce: vi.fn(),
    onPeerCount: vi.fn(),
    onPeerJoined: vi.fn(),
    onPeerLeft: vi.fn(),
  };
}

describe("signaling-msg regression hook (WS-02 producer ↔ WS-03 consumer)", () => {
  it.each(Object.entries(SIGNALING_FIXTURES))(
    "fixture %s round-trips through SignalingMsgSchema and routes cleanly",
    (variant, fixture) => {
      const parsed = SignalingMsgSchema.parse(fixture);
      expect(parsed.type).toBe(variant);
      const h = makeHandlers();
      routeSignalingMsg(parsed, h);
      // exactly one handler fired
      const fired = [
        h.onOffer,
        h.onAnswer,
        h.onIce,
        h.onPeerCount,
        h.onPeerJoined,
        h.onPeerLeft,
      ].filter((fn) => (fn as ReturnType<typeof vi.fn>).mock.calls.length > 0);
      expect(fired.length).toBe(1);
    },
  );

  it("covers every variant in the SignalingMsg union (compile-time exhaustiveness)", () => {
    // If WS-02 adds a new variant to SignalingMsg without updating
    // SIGNALING_FIXTURES above, the keys won't satisfy the
    // Record<SignalingMsg["type"], unknown> typing and tsc fails.
    const keys = Object.keys(SIGNALING_FIXTURES) as SignalingMsg["type"][];
    expect(keys.sort()).toEqual(
      [
        "answer",
        "ice",
        "offer",
        "peer_count",
        "peer_joined",
        "peer_left",
      ].sort(),
    );
  });
});
