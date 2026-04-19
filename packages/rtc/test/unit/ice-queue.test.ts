/**
 * Unit-4 — Early-ICE candidate buffer.
 * Spec: test-plan-design-ws-03.md §Unit Tests #4.
 *
 * Defends against the well-known race in
 * `implementation-research-web-webrtc.md:35,96`: ICE candidates can
 * arrive on the signaling channel before `setRemoteDescription`
 * has resolved.
 */
import { describe, expect, it, vi } from "vitest";
import { IceCandidateQueue } from "../../src/internal/ice-queue.js";

describe("IceCandidateQueue", () => {
  it("buffers candidates added before setRemoteReady()", () => {
    const addIceCandidate = vi.fn().mockResolvedValue(undefined);
    const q = new IceCandidateQueue({ addIceCandidate });
    q.add({ candidate: "c1" });
    q.add({ candidate: "c2" });
    expect(addIceCandidate).not.toHaveBeenCalled();
    expect(q.bufferedCount).toBe(2);
  });

  it("flushes buffered candidates in FIFO order on setRemoteReady()", () => {
    const addIceCandidate = vi.fn().mockResolvedValue(undefined);
    const q = new IceCandidateQueue({ addIceCandidate });
    q.add({ candidate: "c1" });
    q.add({ candidate: "c2" });
    q.add({ candidate: "c3" });
    q.setRemoteReady();
    expect(addIceCandidate).toHaveBeenCalledTimes(3);
    expect(addIceCandidate.mock.calls[0][0]).toEqual({ candidate: "c1" });
    expect(addIceCandidate.mock.calls[1][0]).toEqual({ candidate: "c2" });
    expect(addIceCandidate.mock.calls[2][0]).toEqual({ candidate: "c3" });
    expect(q.bufferedCount).toBe(0);
    expect(q.isRemoteReady).toBe(true);
  });

  it("post-flush adds bypass the buffer (go straight to pc)", () => {
    const addIceCandidate = vi.fn().mockResolvedValue(undefined);
    const q = new IceCandidateQueue({ addIceCandidate });
    q.setRemoteReady();
    q.add({ candidate: "c1" });
    expect(addIceCandidate).toHaveBeenCalledTimes(1);
    expect(addIceCandidate).toHaveBeenCalledWith({ candidate: "c1" });
    expect(q.bufferedCount).toBe(0);
  });

  it("setRemoteReady is idempotent", () => {
    const addIceCandidate = vi.fn().mockResolvedValue(undefined);
    const q = new IceCandidateQueue({ addIceCandidate });
    q.add({ candidate: "c1" });
    q.setRemoteReady();
    q.setRemoteReady();
    // Buffered candidate flushed exactly once.
    expect(addIceCandidate).toHaveBeenCalledTimes(1);
  });
});
