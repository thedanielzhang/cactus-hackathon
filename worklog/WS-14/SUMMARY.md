**Status:** complete-hacked

# WS-14 — iOS app screens (Expo Router) — Phase 1.2 impl-and-verify

## Session 4 reconciliation

Session 3's WS-14 lead died with "Prompt is too long" BEFORE writing back to
SUMMARY.md, but the test code + screen code actually landed to disk in that
session. Session 4 verification: `make test-ws-14` → **120/120 vitest green**
across 16 test files, including ws-14-contacts, ws-14-tools, ws-14-transcript,
ws-14-call-header, ws-14-tool-panel, ws-14-consumer, and cp1/cp2/cp3
acceptance integration tests (RNTL-against-shim, per test-plan-design-ws-14.md
§"Autonomy notes"). Physical-iPhone Maestro smoke is deferred — DEC-025 hack.

Status moved from `in-flight` → `complete-hacked` (CP-acceptance at the
unit-level + RNTL-shim level is green; physical-iPhone/Maestro smoke hacked
to SKIP per DEC-025).

---

## Phase 1.2 dispatch in progress (session 3 – stale)

Workstream lead re-dispatched in MODE = impl-and-verify. Phase A (mocks-only)
landed three screen skeletons; Phase B/C now adds RNTL test infrastructure,
real-fetch wiring (against msw-stubbed REST + WS-09 mock dispatcher + WS-03
peer mock), the per-CP acceptance integration tests, and an `apps/mobile`
jest config so `make test-ws-14` passes the full suite from
`test-plan-design-ws-14.md`.

---

# Prior pass — mocks-only (Phase 1.1) summary

## What shipped

Three screen skeletons under `apps/mobile/app/`, plus supporting
`src/` files. All screens are inert renderers reading from hardcoded
fixtures or a locally-constructed `createMockDispatcher` — no network,
no real WebRTC, no simulator run.

- **R-15 Contacts (`app/(tabs)/contacts.tsx`)** — FlatList over 5
  dummy contacts; tap row → `startCall(...)` + `router.push("/call/:id?peer=:peerId")`;
  "Add contact" button is a no-op with TODO.
- **R-16 Tools (`app/(tabs)/tools.tsx`)** — Read-only FlatList over a
  6-tool fixture (2 local + 4 cloud), kind badges, description text,
  "Manage in dashboard" footer.
- **R-17 In-call (`app/call/[id].tsx`)** — `fullScreenModal` with
  `gestureEnabled:false`; three stacked regions: header (peer name,
  live `mm:ss` duration, hang-up button), transcript pane (FlatList
  with `maintainVisibleContentPosition`, speaker-aligned), panel
  (horizontal ScrollView with staged/committed/discarded cards
  correlated by `staging_id`). Reads `DispatcherState` from
  `createMockDispatcher({})` via `useSyncExternalStore`. `useKeepAwake`
  is stubbed as a no-op pending dep.
- **`src/lib/fixtures.ts`** — `devContacts`, `devToolCatalog`,
  `devPeerUser(peerId)` + a local `ToolCatalogEntryLike` shim.
- **`src/screens/useCallStore.ts`** — Plain module-scoped store with
  `useSyncExternalStore` hook; `startCall` / `endCall` setters.
- **`app/_layout.tsx`** — root Expo Router Stack with modal route.
- **`app/(tabs)/_layout.tsx`** — tab navigator (Contacts + Tools).

## Deferred to Phase 1.2

- CP1 acceptance: physical iPhone + mock signaling server (echo-relay)
  + msw-stubbed REST + `createPeerMock`; tap lands on in-call, hang-up
  returns to contacts.
- CP2 acceptance: `createMockDispatcher(fixtureState)` fed
  `salmon.fixtures`; transcript + staged panel populate correctly.
- CP3 acceptance: `tool_committed` + `tool_result` render; cards
  light up with result text.
- Real `fetch("/users/:id/contacts")` (WS-04) replacing `devContacts`.
- Real `fetch("/users/:id/tools")` (WS-13) replacing `devToolCatalog`;
  swap local `ToolCatalogEntryLike` for `@cactus/api-types`
  `ToolCatalogEntry` once WS-13 publishes it.
- Real `useDispatcherState(callId)` (WS-09 registry) replacing the
  per-mount `createMockDispatcher({})`.
- `createPeer(...)` wiring (WS-03) inside a call-controller.
- `useKeepAwake` real import from `expo-keep-awake`.
- `expo install` / lockfile update for: `expo-router`, `expo`,
  `react-native`, `react`, `expo-keep-awake`, optionally `zustand`.
- Add-contact modal that POSTs `ContactCreate` (WS-04).
- Audio-session + InCallManager provider wrapping the modal route.
- RNTL unit tests per `test-plan-design-ws-14.md`.

## Open followups

- Current-user id hardcoded as `"alice"` in fixtures — Phase 1.2 threads
  an auth context.
- In-call screen spins up its own dispatcher per mount — Phase 1.2's
  registry lookup replaces this; `useDispatcherState(callId)` has the
  same return type so swap is local.
- Call id on Contacts tap is fabricated (`call-${peerId}-${ts}`) —
  Phase 1.2 POSTs `/calls` first (WS-04) and uses server-assigned id.

## Escalations

None. WS-03 mock on disk; WS-09 mock on disk and wired. WS-04 / WS-13
unlandings absorbed by TODO comments + fixture shims, per orchestrator
guidance.
