/**
 * Contract-2 — `remoteStream$` subscription semantics on `createPeerMock`.
 * Spec: test-plan-design-ws-03.md §Contract Tests #2.
 *
 * The contract WS-14/WS-15 rely on:
 *   - subscribe-before-emit fires once on first emission;
 *   - subscribe-after-emit fires immediately with the latest value
 *     (BehaviorSubject semantics — late subscribers must get the
 *     current stream because the consumer's `<RTCView>` / `<audio>`
 *     mounts AFTER createPeer returns);
 *   - hangup() completes the subject (no more emissions);
 *   - calling hangup() while a subscriber is alive is safe.
 *
 * The real `createPeer` test for this lives in the integration suite
 * (deferred — needs `@roamhq/wrtc` install). The mock is the contract
 * surface today.
 */
import { describe, expect, it } from "vitest";
import { createPeerMock } from "../../src/peer.mock.js";

function flushMicrotasks(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

describe("createPeerMock — remoteStream$ contract", () => {
  it("subscribe-before-emit fires exactly once with the remote stream", async () => {
    const peer = createPeerMock();
    const seen: MediaStream[] = [];
    const unsub = peer.remoteStream$.subscribe((s) => seen.push(s));
    await flushMicrotasks();
    expect(seen.length).toBe(1);
    unsub();
    peer.hangup();
  });

  it("subscribe-after-emit gets the latest stream synchronously (late subscriber)", async () => {
    const peer = createPeerMock();
    await flushMicrotasks(); // let the first emission land
    const seen: MediaStream[] = [];
    peer.remoteStream$.subscribe((s) => seen.push(s));
    expect(seen.length).toBe(1);
    peer.hangup();
  });

  it("multiple subscribers each get the value", async () => {
    const peer = createPeerMock();
    const a: MediaStream[] = [];
    const b: MediaStream[] = [];
    peer.remoteStream$.subscribe((s) => a.push(s));
    peer.remoteStream$.subscribe((s) => b.push(s));
    await flushMicrotasks();
    expect(a.length).toBe(1);
    expect(b.length).toBe(1);
    expect(a[0]).toBe(b[0]); // same stream reference
    peer.hangup();
  });

  it("hangup() completes the subject — no further emissions to new subscribers", async () => {
    const peer = createPeerMock();
    await flushMicrotasks();
    peer.hangup();
    const seen: MediaStream[] = [];
    peer.remoteStream$.subscribe((s) => seen.push(s));
    expect(seen.length).toBe(0);
  });

  it("hangup() is idempotent (React StrictMode double cleanup)", () => {
    const peer = createPeerMock();
    expect(() => {
      peer.hangup();
      peer.hangup();
    }).not.toThrow();
  });

  it("onLocalStream callback fires synchronously with a MediaStream-shaped value", () => {
    let local: MediaStream | null = null;
    const peer = createPeerMock({
      onLocalStream: (s) => {
        local = s;
      },
    });
    expect(local).not.toBeNull();
    expect(typeof local!.getTracks).toBe("function");
    expect(local!.getTracks().length).toBeGreaterThan(0);
    peer.hangup();
  });
});
