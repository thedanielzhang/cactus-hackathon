/**
 * Pure-function early-ICE buffer.
 *
 * Per `test-plan-design-ws-03.md` §Unit-4 + the research note in
 * `implementation-research-web-webrtc.md:35,96` — ICE candidates can
 * arrive on the signaling channel BEFORE `setRemoteDescription(offer)`
 * has resolved. Adding them to `pc` early throws
 * "InvalidStateError: The remote description was null". The fix is to
 * buffer until `setRemoteReady()` and then flush in FIFO order.
 *
 * After flush, candidates bypass the buffer and go straight to `pc`.
 */

/** Minimal pc shape used by the queue. */
export interface IceTarget {
  addIceCandidate(c: RTCIceCandidateInit): Promise<void> | void;
}

export class IceCandidateQueue {
  private buffer: RTCIceCandidateInit[] = [];
  private remoteReady = false;

  constructor(private readonly pc: IceTarget) {}

  /** Enqueue or pass-through depending on remote-ready latch. */
  add(candidate: RTCIceCandidateInit): void {
    if (this.remoteReady) {
      // best-effort fire-and-forget; consumer can wrap in try/catch via pc
      void this.pc.addIceCandidate(candidate);
      return;
    }
    this.buffer.push(candidate);
  }

  /** Mark remote SDP applied; flush buffered candidates in FIFO order. */
  setRemoteReady(): void {
    if (this.remoteReady) return;
    this.remoteReady = true;
    const pending = this.buffer.splice(0, this.buffer.length);
    for (const c of pending) {
      void this.pc.addIceCandidate(c);
    }
  }

  /** Test introspection — buffered count. */
  get bufferedCount(): number {
    return this.buffer.length;
  }

  /** Test introspection — whether remote is ready. */
  get isRemoteReady(): boolean {
    return this.remoteReady;
  }
}
