## Task

Implement Phase 1.2 real `createPeer` for the desktop browser path
plus the four pure helpers extracted from the body of the offer/answer
flow per `test-plan-design-ws-03.md` §Unit Tests #1–4. Wire `make
test-ws-03` Make target. Swap `apps/desktop/app/call/[id]/page.tsx` to
use real `createPeer` against the `cloud_server.signaling.stub`
WebSocket relay, with `?mock=1` URL fallback for UI-only tests.

iOS path (`react-native-webrtc`) deferred per the team-lead note —
hackathon scope prioritises localhost browser-tab acceptance.

## Files changed

- packages/rtc/src/peer.ts (real browser implementation, ~230 lines)
- packages/rtc/src/index.ts (re-export CreatePeerOptsError)
- packages/rtc/src/internal/validate.ts (NEW — validateCreatePeerOpts)
- packages/rtc/src/internal/teardown.ts (NEW — teardownPeer)
- packages/rtc/src/internal/signaling-router.ts (NEW — routeSignalingMsg)
- packages/rtc/src/internal/ice-queue.ts (NEW — IceCandidateQueue)
- packages/rtc/package.json (test script -> vitest run, vitest devDep)
- packages/rtc/tsconfig.json (drop rootDir; noEmit; include test/**)
- packages/rtc/vitest.config.ts (NEW — node env, alias to api-types/signaling)
- packages/rtc/test/unit/createPeer.args.test.ts (NEW)
- packages/rtc/test/unit/hangup.test.ts (NEW)
- packages/rtc/test/unit/signaling-router.test.ts (NEW)
- packages/rtc/test/unit/ice-queue.test.ts (NEW)
- packages/rtc/test/contract/createPeer.signature.test-d.ts (NEW)
- packages/rtc/test/contract/remote-stream-subject.test.ts (NEW)
- packages/rtc/test/contract/consumer-imports.test.ts (NEW)
- packages/rtc/test/contract/signaling-msg-regression.test.ts (NEW)
- Makefile (NEW test-ws-03 target with WS-03-scoped vitest + deferred Playwright SKIP)
- apps/desktop/app/call/[id]/page.tsx (real createPeer + ?mock=1 fallback +
  data-ice-connected attribute on root)

## Design decisions made

- **Browser-only real path; Node integration deferred.** The full
  `@roamhq/wrtc` two-peer loopback test described in
  test-plan-design-ws-03.md §Integration #1 needs the
  `@roamhq/wrtc` native module on the workspace install surface. We
  scope this iteration to (a) the browser path that satisfies the CP1
  acceptance signal "two desktop tabs at localhost:3000/call/test
  exchange clean 30s audio" and (b) the unit/contract test layers that
  do not require any WebRTC stack on the host. Node integration is
  documented in SUMMARY.md as an open followup.
- **`createPeer` returns synchronously with an empty `localStream`
  that gains tracks once `getUserMedia` resolves.** WS-14/WS-15 hold
  the same handle reference and pass it to `<audio srcObject>` /
  `<RTCView streamURL>`; in-place `addTrack` makes the audio element
  start playing the moment the mic is granted. Avoids forcing
  consumers to await an async constructor.
- **Tiny in-file `StreamSubject` instead of rxjs.** Same reasoning
  as the mock — keeps `@cactus/rtc` runtime-dep-free. The
  BehaviorSubject-style late-subscriber semantics are preserved.
- **Signaling URL default: `ws://${hostname}:8765/signaling/${callId}`
  with `?signaling=ws://...` override.** Matches the `cloud_server.
  signaling.stub` default port. Allows pointing at a deployed relay
  without code changes.
- **`?mock=1` URL flag for the mock fallback path.** Keeps the
  existing WS-15 mocks-only screenshot tests passing (they navigate
  with `?mock=1`).
- **Exhaustiveness via `_exhaustive: never` in routeSignalingMsg.**
  Primary regression hook against WS-02 adding a SignalingMsg
  variant; the runtime fixture-based test in
  signaling-msg-regression.test.ts is belt-and-suspenders.
- **Fixture inlined in signaling-msg-regression.test.ts instead of
  reading `packages/api-types/fixtures/signaling.json`.** WS-02's
  mocks-only pass has not committed that fixture file; the
  one-line swap is documented in the test header.

## Tests run

- `pnpm --filter @cactus/rtc test` — 7 files, 43 passed (321ms).
- `pnpm --filter @cactus/rtc typecheck` — clean.
- `make test-ws-03` — 43 passed; Playwright slot SKIP (deferred).
- `pnpm --filter @cactus/api-types test` — 30 passed (regression hook).

## Open questions / followups

- Node-side two-peer loopback (test-plan §Integration #1) — needs
  `@roamhq/wrtc` install. ~30 LoC to wire once the dep is present.
- Playwright two-tabs-30s acceptance (test-plan §Acceptance #1) —
  needs `--use-file-for-fake-audio-capture=<WAV>` config + a
  committed `sine-440hz-30s-mono-16khz.wav` fixture +
  `apps/desktop/playwright.config.ts`. Out of scope for this iteration;
  the `data-ice-connected` attribute is now in place so the spec is
  one Playwright file away.
- iOS `react-native-webrtc` swap — deferred to demo-time validation
  per team-lead note. The `peer.ts` module today throws in non-browser
  envs with a clear pointer to `createPeerMock`.

## Issues encountered

- Initial tsconfig had `rootDir: ./src` which forbade importing the
  WS-02 `@cactus/api-types/signaling` package subpath because tsc
  walks the source path. Resolved by switching to `noEmit: true` and
  removing `rootDir` (matches dispatcher's tsconfig pattern).
- Initial Make target was `command -v pnpm && pnpm exec playwright ...
  || echo SKIP` but `pnpm exec playwright --version` succeeds even
  when no test directory exists, so the inner `playwright test
  tests/ws-03` failed instead of skipping. Resolved by wrapping in an
  `if [ -d ... ]` guard.
