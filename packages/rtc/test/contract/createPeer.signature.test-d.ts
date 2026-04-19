/**
 * Contract-1 — Type-only assertion that `createPeer`'s signature matches
 * the shape pinned in workstreams.md §WS-03.
 *
 * Spec: test-plan-design-ws-03.md §Contract Tests #1.
 *
 * Note: workstreams.md types `remoteStream$` as `Observable<MediaStream>`
 * — the WS-03 mocks-only brief types it as
 * `{subscribe(cb):()=>void}`. DEC tracked in worklog/WS-03/SUMMARY.md
 * §"Decisions to record"; the shape assertion below uses the brief's
 * shape since that is what consumers (WS-14/WS-15) actually code against.
 */
import { describe, expectTypeOf, it } from "vitest";
import { createPeer, type CreatePeerOpts, type PeerHandle } from "../../src/peer.js";

type ExpectedCreatePeer = (opts: CreatePeerOpts) => PeerHandle;

describe("createPeer signature contract", () => {
  it("matches the workstreams.md §WS-03 shape (mocks-only-brief variant)", () => {
    expectTypeOf(createPeer).toEqualTypeOf<ExpectedCreatePeer>();
  });

  it("CreatePeerOpts has the documented {callId, role, signalingUrl} shape", () => {
    expectTypeOf<CreatePeerOpts>().toEqualTypeOf<{
      callId: string;
      role: "caller" | "callee";
      signalingUrl: string;
    }>();
  });

  it("PeerHandle exposes pc, localStream, remoteStream$, hangup", () => {
    expectTypeOf<PeerHandle["pc"]>().toMatchTypeOf<{ close(): void }>();
    expectTypeOf<PeerHandle["localStream"]>().toEqualTypeOf<MediaStream>();
    expectTypeOf<PeerHandle["hangup"]>().toEqualTypeOf<() => void>();
    expectTypeOf<PeerHandle["remoteStream$"]>().toMatchTypeOf<{
      subscribe(cb: (s: MediaStream) => void): () => void;
    }>();
  });
});
