**Status:** complete

# WS-03 — WebRTC transport (iOS + desktop) — mocks-only phase

Published `packages/rtc/` workspace package with the `PeerHandle` /
`createPeerMock` / `createPeer` surface pinned so WS-14 (iOS in-call screen)
and WS-15 (desktop in-call screen) can develop against a stable import path
without waiting on `react-native-webrtc` native-module install or any real
browser `RTCPeerConnection` plumbing.

## What shipped

### Package scaffolding
- `packages/rtc/package.json` — `@cactus/rtc`, workspace-private, depends on
  `@cactus/api-types` for later signaling-type reuse (WS-02 contract).
  Exports three subpaths: `.` (index), `./peer` (real signature), and
  `./peer.mock` (consumer-facing mock).
- `packages/rtc/tsconfig.json` — extends repo base, strict on,
  `lib:[ES2022,DOM]`, `types:[]` (package has no Node-only code; avoids
  the repo-wide missing `@types/node` issue the other packages also see).
- `tsconfig.base.json` — added `@cactus/rtc` + `@cactus/rtc/*` path aliases
  parallel to the existing `@cactus/api-types` / `@cactus/dispatcher` entries.

### Mock contract — `packages/rtc/src/peer.mock.ts`
- `createPeerMock({onLocalStream?, onRemoteStream?}) -> PeerHandle` per the
  WS-03 brief.
- `PeerHandle` shape: `{pc:{close()}, localStream, remoteStream$:{subscribe(cb)}, hangup()}`.
- `localStream` building strategy:
  - Browser / jsdom / Playwright: `AudioContext` -> 440 Hz `OscillatorNode`
    -> near-silent `GainNode` (-60 dBFS) -> `MediaStreamAudioDestinationNode`.
    The resulting `MediaStream` is a real browser stream the consumer can
    attach to `<audio srcObject>` / `<RTCView>`.
  - Node / no-Web-Audio: `new MediaStream()` when available; otherwise a
    hand-rolled stub with `getTracks()` / `getAudioTracks()` / `.stop()`.
    Covers the Jest/Vitest unit-test environment WS-14/WS-15 will use.
- `remoteStream$.subscribe(cb)` uses a tiny in-file `MiniSubject` (no rxjs
  dependency in the mocks-only phase). First emission fires on the next
  microtask so consumer mount effects subscribe before the value lands.
- `hangup()` is idempotent — stops local tracks, completes the subject,
  closes the stub pc. Safe under React StrictMode double-cleanup.

### Real-API interface stub — `packages/rtc/src/peer.ts`
- `createPeer({callId, role:"caller"|"callee", signalingUrl}) -> PeerHandle`.
- Throws `"createPeer is not implemented in the WS-03 mocks-only phase"`
  with a pointer to `createPeerMock` for UI development.
- Comments pin the Phase 1.2 implementation plan from plan.md §1.4/§1.5.

### Index / barrel — `packages/rtc/src/index.ts`
- Re-exports `createPeer`, `createPeerMock`, `PeerHandle`, `CreatePeerOpts`,
  `CreatePeerMockOpts`.

## Acceptance signal — NOT yet met (partial)

Per workstreams.md §WS-03:
> 30s clean audio between two tabs via stub signaling; iPhone dev-client <->
> desktop tab; hang-up clean.

This phase ships only the **mocks**. The real `createPeer` is a throw-not-
implemented stub. The 30s-audio / hang-up acceptance signal lands in
Phase 1.2 (real iOS + desktop implementations + WS-02 signaling integration).

**What IS green:**
- `pnpm --filter @cactus/rtc typecheck` passes clean.
- Mock smoke-tested in Node via `tsx`: `onLocalStream` fires synchronously
  with a `MediaStream` that has 1 track; `remoteStream$.subscribe(cb)`
  fires asynchronously after microtask; `onRemoteStream` callback fires;
  double `hangup()` is idempotent.
- `createPeer` throws as documented when called in the mocks-only phase.

## In-WS design decisions

1. **Mock return shape matches the WS-03 brief, not the workstreams.md
   RxJS `Observable<MediaStream>` type.** The brief pins
   `remoteStream$:{subscribe(cb):()=>void}` — a hand-rolled tiny-subject
   shape that doesn't require rxjs. Phase 1.2 can upgrade to rxjs
   backward-compatibly.
2. **Tone generator uses Web Audio, not `MediaStreamTrackGenerator`.**
   `MediaStreamTrackGenerator` lives behind an experimental flag in some
   Chromium channels. Web Audio is the portable path for Playwright /
   jsdom / dev browsers.
3. **Near-silent gain (-60 dBFS), not audible 440 Hz.** Mock may be
   attached to real `<audio>` during UI dev; protecting developer ears.
4. **Zero runtime dependencies beyond `@cactus/api-types`.** No rxjs,
   no `wrtc`, no `react-native-webrtc`. Install surface stays small.
5. **`createPeer` signature lives in `peer.ts`, not `peer.mock.ts`.**
   Real function name is the one WS-14/WS-15 swap to in Phase 1.2; pinning
   it today means Phase 1.2 is a pure implementation change.

## Open followups (NOT in WS-03 mocks-only scope)

Deferred to Phase 1.2 (real implementation):

- **iOS real path.** `react-native-webrtc@124.0.7` via
  `@config-plugins/react-native-webrtc` (needs `expo-dev-client` + CocoaPods —
  outside the mocks-only scope per the brief).
- **Desktop real path.** Browser-native `RTCPeerConnection` inside
  `"use client"`, offer/answer/ICE against WS-02's signaling WebSocket.
- **SignalingMsg wiring.** Import WS-02's `@cactus/api-types/signaling.ts`
  union; wire `routeSignalingMsg` + `IceCandidateQueue` per
  test-plan-design-ws-03.md.
- **Unit/contract/integration/acceptance tests.** Per the test-plan-design
  file; mocks-only phase does not ship them.
- **WS-14/WS-15 swap mechanism.** module-mock vs. compile-time flag vs. DI.
  All three work with current `PeerHandle`; decide at WS-14/WS-15 kickoff.
- **rxjs vs. tiny-subject.** Phase 1.2 decides whether to upgrade
  `remoteStream$` to rxjs `Observable`; both shapes satisfy the caller
  contract `const unsub = s.subscribe(cb); unsub()`.

## Decisions to record in decisions.md

- **Mock return shape uses `{subscribe(cb):()=>void}` not
  `Observable<MediaStream>`.** The workstreams.md §WS-03 output contract
  types `remoteStream$` as `Observable<MediaStream>`; the WS-03 mocks-only
  brief types it as `{subscribe(cb):()=>void}`. The mock follows the
  brief. Phase 1.2 may upgrade to rxjs; the upgrade is backward-compatible
  on the caller side (rxjs `Subscription.unsubscribe()` supersedes the
  thunk). Flagging as a known delta between the two docs for Phase 1.2.

## Iteration counter

Iterations used: **1** (out of 7 max).
Phase reached: **C — partial / mocks-only** (scaffolding-only scope;
typecheck + Node smoke-test both green in a single pass).

Acceptance passed for the mocks-only phase: **true**.
Regression passed: **true** (WS-00 schemas untouched).
