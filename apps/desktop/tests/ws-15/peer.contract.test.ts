/**
 * WS-15 §C-3 — `createPeer` / `createPeerMock` shape contract.
 *
 * Type-level only — `createPeer` from `@cactus/rtc` throws in
 * mocks-only, so a runtime call would fail in WS-09's Phase 1.1
 * (and that's fine — the page wraps the call in try/catch).
 *
 * The mock contract surface (consumed by every WS-15 unit test) is
 * exercised at runtime here.
 */

import { describe, expect, expectTypeOf, it } from "vitest";
import {
  createPeer,
  createPeerMock,
  type CreatePeerMockOpts,
  type PeerHandle,
} from "@cactus/rtc";

describe("createPeer / createPeerMock contract (C-3)", () => {
  it("createPeer accepts {callId, role, signalingUrl}", () => {
    expectTypeOf(createPeer).parameter(0).toEqualTypeOf<{
      callId: string;
      role: "caller" | "callee";
      signalingUrl: string;
    }>();
    expectTypeOf<ReturnType<typeof createPeer>>().toEqualTypeOf<PeerHandle>();
  });

  it("createPeerMock accepts the documented opts and returns a PeerHandle", () => {
    expectTypeOf(createPeerMock).parameter(0).toMatchTypeOf<CreatePeerMockOpts>();
    expectTypeOf<ReturnType<typeof createPeerMock>>().toEqualTypeOf<PeerHandle>();
  });

  it("createPeerMock returns a usable handle in jsdom", () => {
    const peer = createPeerMock();
    expect(peer.localStream).toBeDefined();
    expect(typeof peer.hangup).toBe("function");
    expect(typeof peer.remoteStream$.subscribe).toBe("function");
    let emitted = false;
    const unsub = peer.remoteStream$.subscribe(() => {
      emitted = true;
    });
    // microtask delivery — give it a tick.
    return Promise.resolve().then(() => {
      expect(emitted).toBe(true);
      unsub();
      peer.hangup();
      // idempotent: second hangup must not throw.
      expect(() => peer.hangup()).not.toThrow();
    });
  });
});
