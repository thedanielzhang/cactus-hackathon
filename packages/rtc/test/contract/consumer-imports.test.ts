/**
 * Contract-3 — Consumer-side import smoke (WS-14 + WS-15).
 * Spec: test-plan-design-ws-03.md §Contract Tests #3.
 *
 * Two tiny consumer stubs mimic how WS-14 (iOS) and WS-15 (desktop)
 * import + use the WS-03 surface. If the export shape changes, the
 * stubs fail to type-check and this test fails at compile time —
 * before either consumer workstream notices.
 */
import { describe, expect, it } from "vitest";
import { createPeerMock } from "../../src/peer.mock.js";
import type { PeerHandle } from "../../src/peer.mock.js";

// ---- WS-14 (iOS) consumer stub --------------------------------------
function ws14Consumer(): { handle: PeerHandle; cleanup(): void } {
  const handle = createPeerMock({
    onRemoteStream: () => {
      /* would attach to <RTCView streamURL=...> */
    },
  });
  // Subscribe — WS-14 typically piped through a ref + state setter.
  const unsub = handle.remoteStream$.subscribe((s) => {
    void s; // would feed RTCView.streamURL
  });
  return {
    handle,
    cleanup() {
      unsub();
      handle.hangup();
    },
  };
}

// ---- WS-15 (desktop) consumer stub ----------------------------------
function ws15Consumer(): { handle: PeerHandle; cleanup(): void } {
  const handle = createPeerMock();
  const unsub = handle.remoteStream$.subscribe((s) => {
    void s; // would feed <audio srcObject=... autoPlay/>
  });
  return {
    handle,
    cleanup() {
      unsub();
      handle.hangup();
    },
  };
}

describe("consumer import smoke", () => {
  it("WS-14 (iOS) consumer constructs cleanly", () => {
    const c = ws14Consumer();
    expect(c.handle.localStream).toBeDefined();
    expect(typeof c.handle.hangup).toBe("function");
    c.cleanup();
  });

  it("WS-15 (desktop) consumer constructs cleanly", () => {
    const c = ws15Consumer();
    expect(c.handle.localStream).toBeDefined();
    expect(typeof c.handle.hangup).toBe("function");
    c.cleanup();
  });
});
