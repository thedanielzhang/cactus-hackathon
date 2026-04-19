# Test plan — Workstream WS-14 iOS app screens

## Workstream summary

WS-14 is the iOS app's three-screen surface (R-15 Contacts, R-16 Tools, R-17 In-call). It is a leaf in the DAG: it consumes WS-00 types, WS-03 `createPeer`, WS-04 `/users/:id/contacts` REST, WS-06 `startAgentPipeline`, WS-09 `@cactus/dispatcher` (`useDispatcherState`, `DispatcherState`), and WS-13 `/users/:id/tools`, but produces no outputs for other workstreams. The UI renders three screens with Expo Router: `(tabs)/contacts` (FlatList + add-contact modal), `(tabs)/tools` (read-only FlatList), and a full-screen modal `/call/[id]` (header + transcript FlatList + staged/committed/discarded panel). Per-CP acceptance walks the same three screens with progressively richer `DispatcherState` — CP1 exercises header + contacts, CP2 adds transcript + staged cards, CP3 adds commit render + result text.

Autonomous regression uses React Native Testing Library (RNTL) against `createMockDispatcher` (WS-09 `@cactus/dispatcher/test-utils`) + msw-stubbed REST (WS-04's `@cactus/api-types/msw/*` handlers) + `createPeerMock` (WS-03's silent-tone `MediaStream` stub). No physical iPhone, no simulator, no real WebRTC in the default regression run.

## Unit tests

Pure RNTL rendering of individual screen components. No navigation, no state mutation, no network — each test instantiates one screen component with props/hooks pre-mocked to fixed fixture data and asserts what the user sees on the screen. All tests under `apps/mobile/src/screens/**/__tests__/*.test.tsx`, vitest + `@testing-library/react-native`, jest-expo preset. Every test runs <100ms.

### Contacts screen (R-15)

- **test_contacts_renders_empty_state** — Render `<ContactsScreen />` with msw returning `GET /users/alice/contacts → []`. Assert "No contacts yet" text visible + "Add contact" button visible. No FlatList rows.
- **test_contacts_renders_flatlist_from_fixture** — Render with msw returning 3 contacts from `packages/api-types/fixtures/rest_ContactOut.json`. Assert each contact's `display_name` appears via `getByText`; assert 3 `testID="contact-row"` nodes.
- **test_contacts_add_modal_opens** — Tap "Add contact" button via `fireEvent.press`. Assert modal visible (`getByTestId("add-contact-modal")`); assert inputs for name + peer_user_id present. No network call yet.
- **test_contacts_add_modal_validates_empty_fields** — Submit modal with empty name. Assert error text visible; assert no `POST /users/:id/contacts` hit (msw handler assertion).
- **test_contacts_row_has_tap_target** — Assert each row has `accessibilityRole="button"` + `accessibilityLabel` containing the contact's display name. Guards screen-reader accessibility.

### Tools screen (R-16)

- **test_tools_renders_empty_when_none_enabled** — msw returns `GET /users/alice/tools → {tools: []}`. Assert "No tools enabled" placeholder visible.
- **test_tools_renders_local_tool_row** — msw returns one tool with `kind: "local"`. Assert name, kind badge text ("on-device"), and description text all visible via `getByText`. Assert no toggle control (read-only per R-16).
- **test_tools_renders_cloud_tool_row** — Same shape with `kind: "cloud"`. Assert kind badge says "cloud".
- **test_tools_manage_in_dashboard_note_present** — Assert a "Manage in dashboard" note is visible somewhere on the screen. Guards the R-16 spec ("toggling happens on the web").

### In-call screen header (R-17 CP1 slice)

- **test_incall_header_renders_peer_name** — Render `<InCallScreen />` with route param `peerId="bob"` + msw returning Bob's `UserOut`. Assert peer display name visible.
- **test_incall_header_renders_duration_zero** — Render with `callStartedAt: new Date().toISOString()`. Assert duration text `"00:00"` visible.
- **test_incall_header_duration_ticks** — Mock `Date.now` with vitest `vi.useFakeTimers()`; advance 65s; assert duration text `"01:05"` visible.
- **test_incall_header_hangup_button_present** — Assert red hang-up button visible with `testID="hangup-button"`; assert `accessibilityLabel="Hang up"`.
- **test_incall_header_hangup_fires_callback** — Pass `onHangup` prop as `vi.fn()`; `fireEvent.press(getByTestId("hangup-button"))`; assert callback called exactly once.

### In-call transcript pane (R-17 CP2 slice)

- **test_transcript_renders_empty** — `useDispatcherState` stubbed to return `{utterances: [], ...}`. Assert transcript region rendered but no utterance rows.
- **test_transcript_renders_salmon_utterances_in_order** — `useDispatcherState` returns 5 utterances from `salmon.events.jsonl` payloads. Assert each text appears via `getByText`; assert render order matches `ts_started` ascending.
- **test_transcript_self_vs_peer_alignment** — 2 utterances, one `speaker: "self"`, one `speaker: "peer"`. Assert self row has `testID="utterance-row-self"`, peer row has `testID="utterance-row-peer"`. (R-17 specifies right-aligned self, left-aligned peer.)
- **test_transcript_maintainVisibleContentPosition** — Assert FlatList prop `maintainVisibleContentPosition` is set (truthy). Guards R-17 scrolling-while-new-utterances-arrive UX.

### In-call staged/committed/discarded panel (R-17 CP2 + CP3 slice)

- **test_panel_renders_staged_card_muted** — `useDispatcherState` returns one `ToolStagedPayload`. Assert card renders `tool(args)` text; assert card has `testID="staged-card"` with style containing the muted variant (opacity / greyed flag).
- **test_panel_renders_committed_card_lit** — `useDispatcherState` returns a `ToolStagedPayload` + matching `ToolCommittedPayload` + `ToolResultPayload` with same `staging_id`. Assert card is present with `testID="committed-card"`; assert result summary text visible; assert card NOT muted.
- **test_panel_renders_discarded_card_faded** — `useDispatcherState` returns `staged` + matching `ToolDiscardedPayload` with same `staging_id`. Assert card has `testID="discarded-card"`; assert style marked faded.
- **test_panel_correlates_by_staging_id** — Feed 2 staged + 1 committed (for one of them) + 1 discarded (for the other). Assert each card's rendered `staging_id` matches the right staged entry. Guards the WS-14→WS-00 `staging_id` contract.
- **test_panel_no_flash_no_auto_dismiss** — Snapshot the panel before and after a 5s fake-timer advance with unchanged props. Assert no re-render that removes cards (R-17: "Visible throughout the call, no flash, no auto-dismiss").

All unit tests above run in a single `pnpm --filter mobile test --run` invocation; expected wall-time <5s total.

## Contract tests (this workstream as CONSUMER)

WS-14 is a leaf: it imports types and function signatures from four upstream workstreams. For each import, a consumer contract test validates a fixture from that workstream's published mock contract, using the TS type / Zod schema imported from the upstream package. When the upstream changes the shape, these tests fail loudly in WS-14.

All consumer contract tests under `apps/mobile/src/contract/__tests__/*.test.ts`. No UI rendering — pure type + shape validation.

### Consumes WS-00 `@cactus/api-types`

- **test_consumes_UtterancePayload** — `import { UtterancePayload } from "@cactus/api-types"`; for each fixture in `packages/api-types/fixtures/events.json` with `kind === "utterance"`, assert `UtterancePayload.parse(fixture.payload)` succeeds. Fails if WS-00 changes `UtterancePayload` (e.g., renames `speaker`, drops `confirmed`).
- **test_consumes_ToolStagedPayload** — Same shape test against `kind: "tool_staged"` fixtures.
- **test_consumes_ToolCommittedPayload / test_consumes_ToolDiscardedPayload / test_consumes_ToolResultPayload** — Same for each. Each fails on WS-00 schema drift.
- **test_consumes_TopicChangedPayload** — Same, guards the topic label WS-14 renders in the optional debug toggle.
- **test_consumes_staging_id_format** — Assert every staged/committed/discarded/result fixture payload has `staging_id` matching `/^[0-9a-f]{12}$/`. Guards WS-14's correlate-by-staging-id rendering.

### Consumes WS-04 REST (`GET /users/:id/contacts`, `GET /users/:id`)

- **test_consumes_ContactOut_shape** — `import { ContactOut } from "@cactus/api-types"`; parse each entry in `packages/api-types/fixtures/rest_ContactOut.json`. Assert required fields `id, owner_id, peer_id, display_name` present and correctly typed. Fails if WS-04 changes the contact response shape.
- **test_consumes_contacts_endpoint_response** — Start msw with WS-04's published handler for `GET /users/:id/contacts`. Fetch via `fetch("/users/alice/contacts")`; `z.array(ContactOut).parse(response)`. Fails on route shape drift.
- **test_consumes_UserOut_for_peer_name** — Peer display name on the in-call header pulls from WS-04's `GET /users/:id` → `UserOut`. Parse fixture; assert `display_name` present.

### Consumes WS-13 REST (`GET /users/:id/tools`)

- **test_consumes_ToolCatalogEntry_shape** — `import { ToolCatalogEntry } from "@cactus/api-types"`; parse each entry in `packages/api-types/fixtures/rest_ToolCatalogEntry.json`. Assert `name, kind, description, args_schema, enabled` fields present. Fails on WS-13 merged-view endpoint drift.
- **test_consumes_tools_endpoint_response** — Start msw with WS-13's handler; fetch; parse `z.object({tools: z.array(ToolCatalogEntry)})`. Fails when WS-13 renames the outer `tools` key or the inner shape.

### Consumes WS-09 `@cactus/dispatcher`

- **test_consumes_DispatcherState_type** — `import { DispatcherState } from "@cactus/dispatcher"`; assert `tsc` type-narrowing via `expectTypeOf`: `DispatcherState["staged"]` extends `ToolStagedPayload[]`, `DispatcherState["committed"][number]` extends `ToolCommittedPayload & { result?: ToolResultPayload }`. Fails if WS-09 renames `staged`/`committed`/`discarded`.
- **test_consumes_createMockDispatcher_signature** — `import { createMockDispatcher } from "@cactus/dispatcher/test-utils"`; call with a valid `DispatcherState` and assert it returns an object exposing `useDispatcherState()`. Fails when WS-09 changes the mock-dispatcher API.
- **test_consumes_useDispatcherState_hook_shape** — Render a trivial probe component that calls `useDispatcherState(callId)` and exposes the returned state as JSON text. Assert shape matches `DispatcherState` schema. Fails on WS-09 contract drift.

### Consumes WS-03 `createPeer` (leaf — only signature import + mock consumption)

- **test_consumes_createPeer_signature** — `import { createPeer } from "@cactus/rtc"`; `expectTypeOf(createPeer).parameters.toEqualTypeOf<[{callId: string; role: "caller"|"callee"; signalingUrl: string}]>()`; `expectTypeOf` return includes `{pc, localStream, remoteStream$, hangup}`. Fails when WS-03 changes the signature (a non-negotiable regression hook per the task brief).
- **test_consumes_createPeerMock_signature** — `import { createPeerMock } from "@cactus/rtc/test-utils"`; assert the mock exposes `onLocalStream`/`onRemoteStream` callbacks and returns a handle with `hangup()`. Fails on WS-03 mock contract drift.

### Consumes WS-06 `startAgentPipeline` (signature only — WS-14 calls it on call start)

- **test_consumes_startAgentPipeline_signature** — `import { startAgentPipeline } from "apps/mobile/src/agent/pipeline"`; assert signature accepts `{callId, speakerLabel, tools, eventSink}` and returns `{stop: () => void}`. Fails on WS-06 refactor.

## Mock contract (what WS-14 provides to dependents)

**WS-14 is a leaf.** It has no dependents in the DAG (no other workstream imports from `apps/mobile/src/screens` or consumes a WS-14 output). No fixtures, no stub files, no published types. This section is intentionally brief.

The only thing WS-14 "publishes" is the running iOS app binary for the demo — that's consumed by human demo-attendees, not by another workstream.

## Integration tests

Each integration test pairs WS-14 screens with the published mock contracts of its upstream workstreams: `createMockDispatcher` (WS-09), msw-stubbed REST (WS-04 + WS-13), and `createPeerMock` (WS-03). All run in RNTL; no device, no simulator, no network. One integration test per checkpoint.

All tests under `apps/mobile/src/integration/__tests__/*.test.tsx`.

| # | CP | What's real | What's mocked | Assertion | Runtime |
|---|---|---|---|---|---|
| I-1 | CP1 | WS-14 three screens (Contacts / Tools / InCall) + Expo Router navigator | `createPeerMock` silent-tone stream (WS-03); msw handlers for `GET /users/:id/contacts`, `GET /users/:id`, `GET /users/:id/tools` (WS-04 + WS-13); `createMockDispatcher({utterances:[], staged:[], ...})` (WS-09 empty state) | (a) Render app; Contacts screen visible with 2 contacts from fixture. (b) `fireEvent.press(getByText("Bob"))` navigates to `/call/call_demo_001`. (c) In-call header renders "Bob" + "00:00" + hang-up button. (d) `fireEvent.press(getByTestId("hangup-button"))` returns to Contacts. (e) Navigate to Tools tab; assert 6 tool rows render. | <1s |
| I-2 | CP2 | WS-14 In-call screen | `createMockDispatcher(salmonCP2State)` pre-loaded from `packages/api-types/fixtures/salmon.events.jsonl` — DispatcherState at turn 5 (after "I need 15 pounds of salmon"): 5 utterances, topic `{label: "negotiating quantity"}`, 1 staged `check_local_inventory({item:"salmon"})`, empty committed/discarded | (a) Transcript renders 5 utterance rows, speaker-labels correct, order by `ts_started`. (b) Staged panel renders 1 card with muted style, text `check_local_inventory({item:"salmon"})`, rationale text visible. (c) Topic label (if debug toggle on) shows "negotiating quantity". | <1s |
| I-3 | CP3 | WS-14 In-call screen | `createMockDispatcher(salmonCP3State)` — DispatcherState at end of salmon call: 12 utterances, 3 committed (each with `ToolResultPayload`), 1 discarded (the salmon-then-tuna contradiction case), 0 staged | (a) Transcript renders all 12 utterances. (b) Panel renders 3 committed cards lit up with result summary text inline (`"25 lbs in stock"`, `"row appended to Sheet"`, `"todo marked done"`), 1 discarded card faded, 0 staged cards. (c) Every committed card's DOM `testID` embeds the matching `staging_id`; every result payload is adjacent to its staged-card predecessor. | <1s |

Total integration runtime: <3s. All three tests run under the default regression command.

## Acceptance test

One command per CP, autonomous, RNTL-based. Maps directly to the "Acceptance signal (per-CP, isolated)" bullets in `workstreams.md` §WS-14, rewritten to run without a device:

### CP1 acceptance

```bash
pnpm --filter mobile test --run src/integration/cp1.acceptance.test.tsx
```

Passes iff: (a) Contacts screen renders 2 contacts from msw fixture; (b) tap contact navigates to in-call modal; (c) in-call header renders peer name + duration + hang-up; (d) hang-up tears down and returns to Contacts; (e) Tools tab renders 6-tool catalog from WS-13 msw fixture. Mocks used: `createPeerMock`, msw handlers from `@cactus/api-types/msw/*`, `createMockDispatcher({utterances:[], staged:[], committed:[], discarded:[], topic:null})`.

### CP2 acceptance

```bash
pnpm --filter mobile test --run src/integration/cp2.acceptance.test.tsx
```

Passes iff: the in-call screen rendered with `createMockDispatcher(state=salmonCP2State)` shows (a) 5 transcript rows in order with correct speaker alignment, (b) 1 staged card for `check_local_inventory({item:"salmon"})` in muted style, (c) no committed/discarded cards yet. Fixture source: `packages/api-types/fixtures/salmon.events.jsonl` events 1–6 replayed through `createMockDispatcher`.

### CP3 acceptance

```bash
pnpm --filter mobile test --run src/integration/cp3.acceptance.test.tsx
```

Passes iff: the in-call screen rendered with `createMockDispatcher(state=salmonCP3State)` shows (a) full transcript, (b) 3 committed cards lit up with results inline, (c) 1 discarded card faded, (d) every committed/discarded card's `staging_id` matches its originating staged entry by DOM inspection (`getByTestId("committed-card-a3f2b1c4d5e6")` etc.). Fixture source: full `salmon.events.jsonl`.

Aggregate acceptance for WS-14 done:

```bash
pnpm --filter mobile test --run
```

Runs unit + contract + integration + all three CP acceptance tests; passes iff all green. Expected wall-time <10s on a dev laptop.

## Regression hooks

Global regression suite (runs on every PR from any workstream) includes all WS-14 tests listed above. The hooks that make WS-14 do its job — the upstream-change-detection requirement from the task brief — are:

- **When WS-09 changes `DispatcherState`** → `test_consumes_DispatcherState_type`, `test_consumes_useDispatcherState_hook_shape`, and every integration test (I-1, I-2, I-3) fail because `createMockDispatcher(state)` rejects the old state shape or the hook typing breaks. The failing file names point directly at WS-14's dispatcher consumption path.
- **When WS-04 changes `/contacts` shape** → `test_consumes_ContactOut_shape`, `test_consumes_contacts_endpoint_response`, and `test_contacts_renders_flatlist_from_fixture` all fail. Contacts integration (I-1) fails at the fixture-parse step before render.
- **When WS-03 changes `createPeer` signature** → `test_consumes_createPeer_signature` and `test_consumes_createPeerMock_signature` fail at the type-check step (before runtime). `pnpm --filter mobile typecheck` also catches this if the signature change breaks the call site.
- **When WS-00 changes any payload schema** (`UtterancePayload`, `ToolStagedPayload`, etc.) → every `test_consumes_*` contract test fails plus the unit tests that build fixture-driven state fail because `createMockDispatcher(state)` rejects the state on the schema mismatch. Because WS-14 is a consumer-only leaf, WS-00 changes always bubble up here.
- **When WS-13 changes `GET /users/:id/tools`** → `test_consumes_ToolCatalogEntry_shape`, `test_consumes_tools_endpoint_response`, `test_tools_renders_local_tool_row`, `test_tools_renders_cloud_tool_row` all fail.
- **When WS-06 changes `startAgentPipeline`** → `test_consumes_startAgentPipeline_signature` fails at typecheck.

Regression command (run in CI on every PR):

```bash
pnpm --filter mobile test --run && pnpm --filter mobile typecheck
```

Expected wall-time <15s. Zero network, zero device.

Explicitly NOT in default regression:

- Physical-iPhone smoke (see Autonomy notes).
- Simulator-based Detox / Maestro runs (opt-in only; see Autonomy notes).
- Any test that requires `libcactus.dylib` or a real Cactus runtime — WS-14 never invokes Cactus directly; that is WS-06 / WS-08's surface.

## Autonomy notes

The task brief's first non-negotiable constraint ("NO tap a button on a real iPhone in default regression") is the central design decision for this test plan. The distinction between autonomous regression and demo smoke is explicit:

### Autonomous regression (default, every PR)

- **Framework:** React Native Testing Library (RNTL), jest-expo preset, vitest runner.
- **Mocks:** `createMockDispatcher` (WS-09 `@cactus/dispatcher/test-utils`), msw handlers for REST (`@cactus/api-types/msw/*`), `createPeerMock` silent-tone stream (WS-03 `@cactus/rtc/test-utils`).
- **What's real:** WS-14 screen components, Expo Router navigator (JS-only bits), the WS-00 Zod schemas (consumed in contract tests).
- **What's not real:** Metro bundler, the iOS native runtime, any `react-native-webrtc` native module, the Cactus runtime, any physical audio / video / mic device, any network.
- **Runtime:** <15s total.
- **Determinism:** Every fixture is pinned. Every timestamp is a literal ISO string. `Date.now` is faked via `vi.useFakeTimers()` where duration ticks are tested. No LLM calls, no audio, no remote WebRTC.
- **Exit code:** `pnpm --filter mobile test --run && pnpm --filter mobile typecheck` returns 0 on pass. Agent checks `$?`.

### Demo smoke (manual, not in regression)

- **When:** Demo-day morning + after any WS-03 / WS-06 / WS-08 merge that touches the iOS native surface.
- **What:** Run the iOS app on a physical iPhone (Expo dev client) against a real local server. Place a call to a desktop tab. Speak the salmon script. Visually verify the three screens render correctly, transcript populates, staged/committed cards appear.
- **Why not autonomous:** `react-native-webrtc` and Cactus-on-iOS require a real iPhone or a CoreAudio-capable simulator; dual-Gemma memory + thermals (R-26 day-1 risk) cannot be measured in RNTL; the in-call audio-session collision risk (plan.md risk 4) only surfaces with real `AVAudioSession`. These are physical-device concerns orthogonal to WS-14's React component correctness.
- **Not gated on RNTL green:** if a device-only regression exists that the RNTL suite doesn't catch, the right fix is a new RNTL test (or a new integration-level fixture), not to promote the physical-iPhone test into regression.

### Optional autonomous simulator path (NOT default, documented per brief)

If a future hackathon day requires autonomous simulator-based end-to-end coverage, the documented options are:

- **Detox** — runs a JS test against an iOS simulator with synchronized native bridges. Requires `detox build --configuration ios.sim.debug` step (~2 min), `applesimutils` installed, and the simulator's mic replaced with a fake-media stream (either Detox's `device.launchApp({launchArgs: {detoxDebugVisibility: 'YES'}})` with a pre-recorded audio file fed through `AVAudioEngine` override, or a WebRTC test harness that injects a PCM buffer). Runtime: ~30s per test. Not in default regression because setup is brittle across macOS versions and CI.
- **Maestro** — YAML flow + `maestro test flow.yaml` against simulator. Simpler than Detox but weaker assertion surface (no React state inspection). Fake-media via the `maestro record` pre-capture route.

Both are opt-in: `pnpm --filter mobile test:e2e:detox` or `pnpm --filter mobile test:e2e:maestro`. Neither runs in default `pnpm --filter mobile test --run`.

### Why RNTL is sufficient for WS-14's regression scope

WS-14's bugs are React-component bugs: wrong component tree, wrong fixture parsing, wrong `testID`, wrong prop wiring from dispatcher state to render, wrong navigation target, wrong accessibility label. Every class of bug WS-14 can introduce reproduces in RNTL. Bugs that require a real device — audio session collision, WebRTC negotiation, Cactus memory pressure, `AVAudioSession` interplay — are WS-03 / WS-06 / WS-08's responsibility, and each of those workstreams owns its own device-level smoke. WS-14's job is to render the three screens correctly given a `DispatcherState`; RNTL validates exactly that, autonomously, in under 15 seconds, on every PR.
