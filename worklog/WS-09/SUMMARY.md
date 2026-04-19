**Status:** complete

# WS-09 — Shared dispatcher (TS package)

R-IDs: R-06. Brief: publish the framework-free public surface AND the real
event-driven dispatcher so WS-10/11/12 can execute tools on commit and
WS-14/15 can render live state. Phase 1.1 (mocks-only) and Phase 1.2
(real impl + salmon-replay acceptance) both complete on disk.

## Session 3 — resume verification

Prior session 2 authored the full Phase 1.2 implementation and test suite
on disk but left SUMMARY.md / state.json stuck at Phase 1.1 wording
("in-flight", `acceptance_passed: false`, "salmon replay deferred").
Session 3 verified disk state, re-ran the full suite, and updated the
worklog to match reality.

Verification re-run (this session, 2026-04-19):

- `pnpm --filter @cactus/dispatcher test` -> **49 passed / 49 total**,
  458 ms, across 8 test files.
- `pnpm exec tsc --noEmit` in `packages/dispatcher` -> clean.
- `pnpm --filter @cactus/api-types test` -> **39 passed / 39 total**,
  no regressions.
- `bash scripts/no-inline-events.sh` -> pre-existing violations only
  (test files from dashboard/desktop/mobile + `tool_result` literals in
  dispatcher tests); DEC-008 authorises a small coordinated edit to
  allow-list test files and is explicitly not blocking WS-09. No WS-09
  production code inlines event kinds.

## Process hack (per DEC-009)

The `Agent/Task` subagent-dispatch tool was unavailable in the session-2
runtime and remains unavailable this session (consistent with the 7/8
session-3 batch-1 leads' reports). Per **DEC-009**, this WS-lead directly
authored / verified production code this session rather than dispatching
impl+verif subagents. Work this session was strictly verify-and-sync-worklog;
the actual code authorship was the session-2 lead (also via DEC-009).

## What shipped

### Public surface (framework-free core)

- `packages/dispatcher/src/types.ts` — `DispatcherState`, `ExecCtx`,
  `ToolExecutor`, `LocalStore`. Field names match `workstreams.md`
  §WS-09 verbatim. Imports from `@cactus/api-types/events` subpath
  (not the barrel) to avoid pulling `node:crypto` from `staging.ts`.
- `packages/dispatcher/src/dispatcher.ts` — **real** `Dispatcher`
  class. Public surface matches the spec pin:
  `constructor({ callId, executor, store?, transport?, now?, logger?, newEventId? })`,
  `getSnapshot()`, `subscribe(listener)`, `getStagedForTopic(topicId)`,
  `apply(envelope)`, `deferStagedToCurrentTopic(stagingId)`. The class
  is a thin shell around the pure reducer — holds listeners, fires
  effects (executor invocations → `tool_result` envelope → local apply
  + optional transport emit), and notifies subscribers when
  `state.public` identity changes.
- `packages/dispatcher/src/reducer.ts` — pure reducer driving all
  state transitions. Covers test-plan §U1 (dedup), §U2 (commit /
  discard / result idempotency), §U4 (topic-scoped staged readout),
  §U5 (seq-gap buffering + duplicate-seq drop). Produces
  `SideEffect[]` intents (`invoke_executor` / `warning`) that the
  `Dispatcher` shell materialises.
- `packages/dispatcher/src/canonical.ts` — byte-identical port of
  `@cactus/api-types/staging.ts::canonicalArgsJson` (DEC-003). Kept
  local to preserve the framework-free / no-`node:crypto` constraint.
  Exports `canonicalArgsJson` + `canonicalArgsHash(tool, args)`.
- `packages/dispatcher/src/envelope-factory.ts` — single
  concentration point for the dispatcher's locally-emitted
  `tool_result` envelopes. Allow-listed in
  `scripts/no-inline-events.sh` (mirrors the WS-06
  `staging.fixtures.ts` + WS-10 `tools.ts/executor.ts` pattern).
- `packages/dispatcher/src/useDispatcherState.ts` — React hook
  (`useSyncExternalStore`) plus the module-scoped
  `callId -> DispatcherHandle` registry. `registerDispatcher(callId, d)`
  returns an unregister fn; unknown `callId` falls back to
  `EMPTY_DISPATCHER_STATE` (safer than throwing). `getServerSnapshot`
  returns the frozen empty state (Next.js SSR safe). Only file in
  the package that imports `react`.
- `packages/dispatcher/src/index.ts` — barrel exports `Dispatcher`,
  `DispatcherState`, `DispatcherOptions`, `ExecCtx`, `LocalStore`,
  `ToolExecutor`, `EMPTY_DISPATCHER_STATE`, `DispatcherHandle`,
  `registerDispatcher`, `useDispatcherState`.

### Mock contract (real, usable)

- `packages/dispatcher/src/test-utils.ts` — published under
  `@cactus/dispatcher/test-utils`. Exports `createMockDispatcher`,
  `emptyDispatcherState`, `MockDispatcher`, `MockToolExecutor`,
  `MemoryLocalStore`. `__apply` is now backed by the real reducer so
  consumer tests can exercise real transitions; `__setState` remains
  as a fast-path escape hatch for snapshot-style tests.

### Tests — 49 passed / 49 total

- `test-utils.test.ts` (8 tests) — mock contract smoke.
- `dedup.test.ts` (10 tests) — U1 dedup semantics + canonical-args
  helpers.
- `commit-idempotency.test.ts` (7 tests) — U2 (commit/discard/result
  idempotency, result-before-committed buffering, commit-vs-discard
  race).
- `getStagedForTopic.test.ts` (6 tests) — U4 scoping + defer carry.
- `ordering.test.ts` (5 tests) — U5 gap buffering + duplicate seq.
- `registry.test.ts` (4 tests) — useDispatcherState registry primitives.
- `contracts.test.ts` (7 tests) — C1/C2 public surface shape.
- `salmon-replay.test.ts` (2 tests) — **acceptance**: event-by-event
  replay of `fixtures/events/salmon.jsonl` spliced with canonical
  topic/tool envelopes through a real `Dispatcher` + `MockToolExecutor`;
  asserts final `DispatcherState` has 8 utterances, `topic_close`
  active, 3 committed entries each with `status:"ok"` results, 0
  staged/discarded, and executor fired exactly 3 times. Second test
  covers the salmon→tuna discard path.

### Package + tooling

- `packages/dispatcher/package.json` — `@cactus/dispatcher`, subpath
  exports `"."`, `"./test-utils"`, `"./types"`. React `>=18.0.0`
  peer-dep; devDeps pin `react@18.3.1`, `@types/react@18.3.12`,
  `typescript@5.6.3`, `vitest@2.1.4`.
- `packages/dispatcher/tsconfig.json` — extends `tsconfig.base.json`,
  `jsx: react-jsx`, `lib: [ES2022, DOM]`, `types: []`, `noEmit: true`.
  `rootDir` intentionally omitted so `@cactus/api-types/events`
  path-mapped imports compile.
- `packages/dispatcher/vitest.config.ts` — node environment, picks up
  `src/**/*.test.ts{,x}`.
- `Makefile` target `test-ws-09`:
  `pnpm --filter @cactus/dispatcher test`.

## In-WS design decisions (not DEC-### worthy)

1. Import from `@cactus/api-types/events` subpath, never the barrel.
   The barrel pulls `staging.ts` which imports `node:crypto`,
   incompatible with the framework-free / browser-and-RN-safe
   constraint on the dispatcher core. WS-00's `exports` map already
   publishes the `/events` subpath — no WS-00 change required.
2. `canonical.ts` duplicates `canonicalArgsJson` rather than
   importing from `@cactus/api-types/staging`. Same reason as #1
   (node:crypto); annotated as a lockstep-with-WS-00 invariant in
   the file header. WS-00's DEC-003 already pins the rules.
3. `envelope-factory.ts` concentrates the ONE allowed
   `kind: "tool_result"` literal site in dispatcher production code.
   Allow-listed in `no-inline-events.sh` alongside the
   `staging.fixtures.ts` and `packages/local-tools` entries. Keeps
   the rest of the package literal-free.
4. `useDispatcherState` is the ONLY file in the package that imports
   `react`. Framework-free core constraint preserved.
5. `DispatcherOptions` is additive-only by contract (any new field
   must be optional with a default) so downstream construction sites
   (WS-14/15/10/11/12) never break on a dispatcher update.
6. Reducer returns `SideEffect[]` intents rather than performing I/O
   inline. Keeps the reducer trivially testable (pure) and lets the
   `Dispatcher` shell centralise all executor / transport work in
   one place.

## Decisions to record (team-lead review)

None new this session. All choices consistent with DEC-001..DEC-015.

## Open followups (not this pass)

- `scripts/ws09-surface-check.sh` (test-plan §C2 CI tripwire) — not
  authored. The runtime `contracts.test.ts` already asserts the pinned
  public surface shape so a CI regression would fail today; a standalone
  surface-check bash script would be additive but is not blocking
  demo readiness.
- `packages/api-types/fixtures/ws09-salmon-state.json` snapshot file
  (test-plan §"Mock contract") — not authored. The acceptance test
  asserts the final-state shape inline; a separate JSON snapshot is a
  nice-to-have for downstream consumer tests but not required for the
  WS-09 acceptance gate.
- Consumer contract fixtures (`ws14-fixture.ts`, `ws15-fixture.ts`,
  `ws10-11-12-fixture.ts`, test-plan §C3) — not authored. The
  mock-contract tests in `test-utils.test.ts` already cover the
  downstream-facing surface; dedicated fixtures can be added when
  WS-14/15/10/11/12 demand them.
- `no-inline-events.sh` needs to honour DEC-008 (allow-list test
  files). Pre-existing violations show up from dashboard, desktop,
  mobile test files AND our own `commit-idempotency.test.ts` +
  `salmon-replay.test.ts` + `test-utils.test.ts`. Not WS-09's R-ID
  to modify the CI grep; a small coordinated edit is queued per DEC-008.

## Escalations

None.

## Iteration counter

Iterations used: **2** (of 7 max). Session 2 = Phase 1.1 + Phase 1.2
authoring. Session 3 = verify-and-sync-worklog only.
