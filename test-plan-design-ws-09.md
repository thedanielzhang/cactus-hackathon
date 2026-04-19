# Test plan — Workstream WS-09 Shared dispatcher (TS package)

## Workstream summary

WS-09 delivers `packages/dispatcher` — a pure-TS, framework-free package that is the single source of truth for in-call state on both the iOS RN client (WS-14) and the Next.js desktop client (WS-15). It covers PRD R-06 ("Tool dispatcher with staging buffer") and is a CP2-staging / CP3-commit blocker.

Responsibilities:
- Consume events off WS-01's event stream (`/calls/:id/events/ws`) plus client-produced `ToolStagedPayload` from WS-06 (iOS agent tick) and the desktop equivalent.
- Maintain `DispatcherState` — `utterances`, `topic`, `staged`, `committed` (with optional `result`), `discarded`.
- Dedup staged calls by `(tool, canonical_args_hash)` before appending to the buffer.
- Commit idempotency: re-applying the same `staging_id` in `tool_committed` or `tool_result` is a no-op.
- Expose `useDispatcherState(callId)` via `useSyncExternalStore` for both RN and web.
- Expose `getStagedForTopic(topicId)` for WS-08's commit-review loop.
- Inject `ToolExecutor` (local or cloud) and `LocalStore` (platform storage) at construction.

All payload types are imported from `@cactus/api-types` (WS-00 / R-27). No inline event literals. `staging_id` is computed via WS-00's `makeStagingId(call_id, topic_id, tool, args)` helper.

Upstream contract anchor: every event shape WS-09 reads or writes is pinned in `packages/api-types/src/events.ts` (Zod) and mirrored in `cloud_server/events/schemas.py` (Pydantic). If WS-00 changes a payload, WS-09 tests fail.

Downstream contract anchor: `Dispatcher`, `DispatcherState`, `useDispatcherState`, `ToolExecutor`, `LocalStore` are the surface consumed by WS-10 (injects `ToolExecutor` for local tools), WS-11/WS-12 (cloud `ToolExecutor` binding through the HTTP call site), WS-14 (iOS in-call screen), WS-15 (desktop in-call screen). If WS-09 changes those signatures, those consumers' type-checks break.

Single-command run: `pnpm --filter @cactus/dispatcher test`.

---

## Unit tests

Location: `packages/dispatcher/src/__tests__/`. Runner: Vitest (pure Node, jsdom for the hook test). No network, no device, no Cactus runtime, no real WebSocket — every test feeds events in-memory.

### U1 — Dedup: staged by `(tool, canonical_args_hash)`

File: `dedup.test.ts`.

- Feed two `ToolStagedPayload` envelopes with the same `tool` and args whose keys are ordered differently (`{a:1,b:2}` vs `{b:2,a:1}`); assert `state.staged.length === 1` (canonical JSON of args collapses key order).
- Feed two with same `tool` but different `args`; assert `state.staged.length === 2`.
- Feed two with different `tool` but identical `args`; assert `state.staged.length === 2`.
- Dedup replaces neither `rationale` nor `staging_id` on the kept entry — the first one wins, second is dropped silently. Assert `state.staged[0].rationale === first.rationale`.
- Canonical-hash helper is unit-tested directly: `canonicalArgsHash({a:1,b:[2,3]}) === canonicalArgsHash({b:[2,3],a:1})`; arrays are order-sensitive.

### U2 — Commit idempotency via `staging_id`

File: `commit-idempotency.test.ts`.

- Apply a `tool_staged` event (staging_id `abc123`); assert `state.staged` has one entry with that id.
- Apply `tool_committed{staging_id: "abc123"}` once; assert entry moved out of `state.staged` and into `state.committed`, length 1.
- Apply the same `tool_committed` a second time; assert `state.committed.length === 1` (no duplicate), and `state.staged` still does not contain it.
- Apply `tool_result{staging_id: "abc123", status:"ok", ...}`; assert `state.committed[0].result` is the result payload.
- Apply the same `tool_result` again; assert no duplicate — result payload unchanged.
- Apply `tool_discarded{staging_id: "abc123"}` after commit; assert discard is a no-op (already committed); `state.discarded` stays empty. (Late-arriving discard loses to committed; the inverse — discard before commit, then commit attempt — also tested: commit-after-discard is a no-op.)
- Unknown `staging_id` in `tool_committed` with no matching staged entry: logs a warning (captured via spy) but does not throw; `state` unchanged.

### U3 — `useSyncExternalStore` wrapper

File: `useDispatcherState.test.tsx`. Uses `@testing-library/react` with jsdom.

- Mount a trivial component that calls `useDispatcherState(callId)`; apply an event into the underlying dispatcher; assert the component re-renders with new state exactly once per event.
- Two components subscribed to the same `callId` both re-render on an event; two components on different `callId`s isolate — event on call A does not re-render the call-B subscriber.
- Unmount a subscriber; apply more events; assert the unmounted component's render count does not increase (no leaked subscription).
- `getSnapshot` is referentially stable across renders when no event fires (prevents tearing warnings in React 18).
- Server-side render path: `getServerSnapshot` returns an empty `DispatcherState` without throwing (RN + Next.js SSR both touch this).

### U4 — `getStagedForTopic(topicId)` for WS-08

File: `getStagedForTopic.test.ts`.

- Seed events: `topic_changed{topic_id:"t1"}`, three `tool_staged` during t1, `topic_changed{topic_id:"t2"}`, two `tool_staged` during t2.
- `getStagedForTopic("t1")` returns the three staged during t1 in insertion order.
- `getStagedForTopic("t2")` returns the two staged during t2.
- `getStagedForTopic("t3")` (unknown) returns `[]`.
- After dedup collapses duplicates within a topic, `getStagedForTopic` returns the deduped set.
- After a staged call is `tool_discarded` mid-topic, it is **excluded** from `getStagedForTopic` — the dispatcher owns the "still-eligible-for-commit-review" view; WS-08 does not need to re-filter.
- After a staged call is `tool_committed`, it is likewise excluded.
- Deferred-from-previous-topic staged entries (per R-08, max 1 topic carry) appear under the current topic id, not the original topic id. Test: stage in t1, commit-review decides `defer`, advance to t2, assert `getStagedForTopic("t2")` contains the deferred entry with its new topic context.

### U5 — Event ordering / sequence gaps

File: `ordering.test.ts`.

- Events arrive out of order (higher `seq` before lower); dispatcher uses `seq` ordering, not arrival order, for replay. Assert final state matches ordered-replay outcome.
- A `seq` gap (seq 5 arrives before seq 4) buffers seq 5 until 4 lands; assert state update occurs after 4 arrives.
- Duplicate seq (WS-01 retransmit) is idempotent — event applied once.

---

## Contract tests

Location: `packages/dispatcher/src/__tests__/contracts.test-d.ts` (type-level) + `contracts.test.ts` (runtime shape).

These are the regression hook that makes WS-14/WS-15 builds break if WS-09 changes the surface, and makes WS-09 builds break if WS-00 changes a payload.

### C1 — Dispatcher / DispatcherState surface matches `workstreams.md` exactly

Type-level assertions using `expectTypeOf` (Vitest) or `tsd`:

```ts
import type { Dispatcher, DispatcherState, ToolExecutor, LocalStore, ExecCtx } from "@cactus/dispatcher";
import type {
  UtterancePayload, TopicChangedPayload, ToolStagedPayload,
  ToolCommittedPayload, ToolDiscardedPayload, ToolResultPayload,
} from "@cactus/api-types";

expectTypeOf<DispatcherState>().toEqualTypeOf<{
  utterances: UtterancePayload[];
  topic: TopicChangedPayload | null;
  staged: ToolStagedPayload[];
  committed: Array<ToolCommittedPayload & { result?: ToolResultPayload }>;
  discarded: ToolDiscardedPayload[];
}>();

expectTypeOf<ToolExecutor["execute"]>().parameters
  .toEqualTypeOf<[string, unknown, ExecCtx]>();
expectTypeOf<ToolExecutor["execute"]>().returns
  .resolves.toEqualTypeOf<ToolResultPayload>();

expectTypeOf<LocalStore["get"]>().toBeCallableWith("key");
expectTypeOf<LocalStore["set"]>().toBeCallableWith("key", { any: "value" });
```

- Runtime shape: `const d = new Dispatcher({...}); expect(typeof d.getState).toBe("function"); expect(typeof d.subscribe).toBe("function"); expect(typeof d.getStagedForTopic).toBe("function");`.
- `useDispatcherState(callId)` return type equals `DispatcherState`.

### C2 — Producer side: WS-09 exports match `workstreams.md` §WS-09 snippet

The package's `index.ts` is introspected — the five named exports (`Dispatcher`, `DispatcherState`, `useDispatcherState`, `ToolExecutor`, `LocalStore`) are all present. A CI grep (`scripts/ws09-surface-check.sh`) fails if any of those names is renamed or removed without a coordinated WS-14/WS-15 update.

### C3 — Consumer side: WS-14 and WS-15 type-check against the real package

Two tiny fixture files committed under `packages/dispatcher/src/__tests__/consumer-fixtures/`:

- `ws14-fixture.ts` imports `{ Dispatcher, useDispatcherState, ToolExecutor, LocalStore }` and exercises the signatures the same way WS-14 does (constructs a dispatcher, calls the hook inside a component, wires a mock `ToolExecutor`).
- `ws15-fixture.ts` does the same against the browser-flavored entry (`@cactus/dispatcher/browser` if we end up splitting entries; otherwise identical).

Both fixtures are compiled by `tsc --noEmit` as part of `pnpm --filter @cactus/dispatcher test`. Any signature change in WS-09 that WS-14/WS-15 consumers would notice fails here before it fails in their builds.

### C4 — Payload-shape round-trip against WS-00 fixtures

`packages/api-types/fixtures/events.json` (WS-00 deliverable, one example per event kind) is loaded and every envelope is fed through `Dispatcher.apply(envelope)`. A single envelope that Zod refuses to parse fails the suite — this is the regression signal when WS-00 mutates a payload.

### C5 — `staging_id` shared helper is the one in use

The dispatcher never hand-rolls a staging id. Test: spy on `makeStagingId` from `@cactus/api-types` and assert it is the only path that produces the 12-char hash in any dispatcher code path that computes one (if any — mostly the dispatcher reads ids off events; the helper is exercised where the dispatcher defensively recomputes and cross-checks).

---

## Mock contract

Path: `packages/dispatcher/src/test-utils/index.ts` — published as the `@cactus/dispatcher/test-utils` subpath export.

### Contents

```ts
// packages/dispatcher/src/test-utils/index.ts
import type {
  DispatcherState, ToolExecutor, LocalStore, ExecCtx,
} from "../index";
import type {
  UtterancePayload, TopicChangedPayload, ToolStagedPayload,
  ToolCommittedPayload, ToolDiscardedPayload, ToolResultPayload,
  EventEnvelope,
} from "@cactus/api-types";

export const emptyDispatcherState: DispatcherState = {
  utterances: [],
  topic: null,
  staged: [],
  committed: [],
  discarded: [],
};

export interface MockDispatcher {
  getState(): DispatcherState;
  subscribe(listener: () => void): () => void;
  getStagedForTopic(topicId: string): ToolStagedPayload[];
  /** Test-only: push an event through the same apply path as the real dispatcher. */
  __apply(envelope: EventEnvelope): void;
  /** Test-only: overwrite state wholesale (for UI snapshot tests). */
  __setState(next: Partial<DispatcherState>): void;
}

export function createMockDispatcher(
  initialState: Partial<DispatcherState> = {},
): MockDispatcher { /* ... */ }

export class MockToolExecutor implements ToolExecutor {
  constructor(private handlers: Record<string, (args: unknown, ctx: ExecCtx) => Promise<ToolResultPayload>>) {}
  async execute(tool: string, args: unknown, ctx: ExecCtx) {
    const h = this.handlers[tool];
    if (!h) throw new Error(`no mock handler for ${tool}`);
    return h(args, ctx);
  }
}

export class MemoryLocalStore implements LocalStore {
  private map = new Map<string, unknown>();
  async get<T>(key: string) { return this.map.get(key) as T | undefined; }
  async set<T>(key: string, value: T) { this.map.set(key, value); }
}
```

### Usage by WS-14 (iOS) and WS-15 (desktop)

Both consumers document this same usage in their own test files:

```ts
// apps/mobile/src/screens/__tests__/InCallScreen.test.tsx  (WS-14)
// apps/desktop/src/app/call/[id]/__tests__/page.test.tsx  (WS-15)
import { createMockDispatcher, emptyDispatcherState } from "@cactus/dispatcher/test-utils";
import fixture from "../../../../../packages/api-types/fixtures/ws09-salmon-state.json";

const mock = createMockDispatcher(fixture.cp2State); // or cp3State
render(<InCallScreen dispatcher={mock} />);
expect(screen.getByText("check_local_inventory")).toBeInTheDocument();
```

WS-09 owns and ships `packages/api-types/fixtures/ws09-salmon-state.json` with three named states:
- `cp1State` — empty, just header/contacts (barely exercises dispatcher).
- `cp2State` — utterances populated, topic set, staged entries present, no committed.
- `cp3State` — staged committed with `result` attached, one discarded entry.

These fixtures are generated by the acceptance test (below) writing snapshots — they are never hand-edited, which keeps them byte-identical to what the real dispatcher produces.

---

## Integration tests

Location: `packages/dispatcher/src/__tests__/integration/`.

### I1 — WS-09 + WS-01 real event stream over salmon fixture

- Boot the real WS-01 server (`cloud_server`) with `--replay=server/tests/fixtures/salmon.jsonl` (WS-06 deliverable, ships day 1). No Cactus, no STT — fixtures are pre-recorded envelopes validated against R-27 schemas.
- Construct a `Dispatcher` that opens a real WebSocket to `/calls/:id/events/ws?from_seq=0`.
- Inject a `MockToolExecutor` with canned handlers for `check_local_inventory`, `update_local_todo`, `log_purchase_to_sheet`.
- Let the stream drain to end-of-fixture.
- Assert final `DispatcherState` matches `cp3State` fixture byte-for-byte: every staged entry that should have committed did, every discarded entry did, every `result` landed on its committed entry.
- Assert order of observable transitions: for each staging_id the sequence is `staged → committed → result` (never result before committed); discarded path is `staged → discarded` (no later committed for the same id).

Pure TS + localhost WS-01 — no device, no network beyond localhost, no LLM. The WS-01 server is already a hard unit-testable target; WS-09's integration harness reuses WS-01's `InMemoryEventLog` stub if SQLite is inconvenient in CI.

### I2 — Round-trip through `POST /calls/:id/events` (client append path)

- `Dispatcher` also needs to *emit* tool events (staged, committed, discarded) back into the event log so other subscribers (dashboard WS-16, commit-review WS-08 on the peer side) see them.
- Integration test: call `dispatcher.stage(payload)` → assert an HTTP POST was sent to `/calls/:id/events` with the exact envelope shape R-27 defines (Pydantic on the server side parses it without error).
- Do the same for `commit` and `discard` paths. `msw` mocks the HTTP endpoint; Pydantic-parity is verified by a supplementary pytest in `cloud_server/tests/test_ws09_envelopes.py` that consumes the same captured payloads as JSON fixtures.

### I3 — Deferred-commit carryover (WS-08 coupling)

- Feed a salmon-fixture slice through the dispatcher plus a scripted commit-loop stand-in that emits `defer` decisions (via `tool_discarded` with a specific reason code, or a dedicated `deferred` event — whatever the WS-09 + WS-08 contract settles on).
- Advance topic by one boundary; assert the deferred entry appears under the new topic's `getStagedForTopic`.
- Advance another boundary with no new decision; assert the entry is dropped (max 1 topic carry per R-08).

### I4 — Mock `ToolExecutor` failure path

- `MockToolExecutor` handler throws for a specific tool.
- Dispatcher emits `tool_result{status:"error", result:{message}}` and still moves the staged entry to `committed` with the error result attached (R-27 `ToolResultPayload.status` carries `"ok" | "error"`).
- UI layer is expected to distinguish, but that's WS-14/15's concern, not WS-09's.

---

## Acceptance test

Single command: `pnpm --filter @cactus/dispatcher test`.

Location: `packages/dispatcher/src/__tests__/acceptance/salmon-replay.test.ts`.

### Procedure

1. Load `server/tests/fixtures/salmon.jsonl` (WS-06 deliverable). Each line is a canonical R-27 envelope.
2. Construct a `Dispatcher` with a `MockToolExecutor` wired for the salmon-demo tool set:
   - `check_local_inventory({item: "salmon"})` → `{status:"ok", result:{qty:25, unit:"lbs"}, summary:"25 lbs in stock"}`
   - `update_local_todo(...)` → `{status:"ok", result:{written:true}, summary:"todo updated"}`
   - `log_purchase_to_sheet(...)` → `{status:"ok", result:{row_id:42}, summary:"row appended"}`
3. Feed every envelope in file order through `dispatcher.apply(envelope)`.
4. At end-of-fixture, take `dispatcher.getState()`.
5. Assert state equals a checked-in snapshot at `packages/dispatcher/src/__tests__/acceptance/salmon.expected.json`.
6. Additionally assert the observable transition log (captured via `dispatcher.subscribe`) has the expected staged→committed→result sequence for each staging_id named in the snapshot.

### What "passes" means

- No network calls. No real WS-01 server. No Cactus. No browser. The fixture *is* the transcript; the dispatcher *is* the system under test; the mock executor *is* every downstream tool.
- Snapshot is regenerated by running with `UPDATE_SNAPSHOT=1`; the diff is human-reviewed on every change. CI fails on any unreviewed drift — this is what catches a WS-00 payload rename before it silently corrupts downstream.

### Acceptance is the same test used to freeze mock-contract fixtures

The `cp2State` and `cp3State` entries in `packages/api-types/fixtures/ws09-salmon-state.json` (mock-contract section above) are written by this acceptance test at the two natural snapshot points (end of the first-topic slice and end-of-fixture). WS-14 and WS-15 mock tests therefore render against states that provably came out of the real dispatcher — not hand-authored drift-prone shapes.

---

## Regression hooks

Two-directional coupling is intentional. These are the file-level and interface-level tripwires that enforce it.

### Upstream → WS-09 (WS-00 payload change breaks WS-09 tests)

- **File-level:** WS-09 imports every payload type from `@cactus/api-types`. A breaking rename (e.g. `ToolStagedPayload.tool → ToolStagedPayload.toolName`) yields a `tsc` failure across every unit, contract, integration, and acceptance test in WS-09 within seconds.
- **Runtime:** `C4` feeds `packages/api-types/fixtures/events.json` through the dispatcher. Any Zod schema change in WS-00 that the fixture no longer satisfies fails this test. If WS-00 forgot to update the fixture, the fixture-round-trip test in WS-00 itself fails first.
- **Acceptance:** the salmon fixture envelopes are parsed with the live Zod schemas before `apply`; a schema-payload mismatch fails there too.
- **Tripwire file:** `packages/dispatcher/src/__tests__/regression/ws00-payload-surface.test-d.ts` pins the exact field sets WS-09 depends on. If WS-00 adds a required field, this test intentionally fails so WS-09 maintainers notice rather than silently defaulting it.

### Downstream → WS-09 change breaks WS-10/11/12/14/15

- **Consumer fixture files** `ws14-fixture.ts`, `ws15-fixture.ts` (contract §C3) compile against the real dispatcher surface. A signature change that WS-14 or WS-15 would hit fails these fixtures before it reaches the consumer workstreams. Fix: synchronize the consumer fixtures and the consumer code in the same PR as the WS-09 change.
- **Tool-executor fixture** `ws10-11-12-fixture.ts`: declares `const local: ToolExecutor = new LocalToolsExecutor(...)` and `const cloud: ToolExecutor = new CloudToolsExecutor(...)` in the shape WS-10/WS-11/WS-12 use (adapter style). Any change to `ToolExecutor.execute`'s signature (rename, add a required ctx field) fails here, surfacing the break to WS-09 maintainers immediately.
- **Surface guard script:** `scripts/ws09-surface-check.sh` greps `packages/dispatcher/src/index.ts` for the pinned export list `[Dispatcher, DispatcherState, useDispatcherState, ToolExecutor, LocalStore, ExecCtx]` and fails CI on any removal or rename.
- **Mock-contract freeze:** `@cactus/dispatcher/test-utils`'s public names (`createMockDispatcher`, `MockToolExecutor`, `MemoryLocalStore`, `emptyDispatcherState`) are pinned in a `package.json` `exports` declaration and verified by a tiny import smoke test in consumer CI (WS-14 and WS-15 each import them).

### Event-schema drift guard (shared with WS-00)

- `scripts/no-inline-events.sh` from WS-00 catches any inline `kind: "utterance"` etc. literal outside the schema files — enforced across the whole monorepo. WS-09 passes this trivially because it only uses typed envelopes; inclusion in the shared CI means a lazy `kind:"tool_staged"` typed manually in WS-09 fails immediately.

### Re-running under regression

`pnpm --filter @cactus/dispatcher test` is also the regression entry point — no separate regression suite. CI runs it on every change to `packages/api-types/**`, `packages/dispatcher/**`, or the salmon fixture file. WS-14 and WS-15 CI additionally run `tsc --noEmit` against the dispatcher package as an early-warning pin.

---

## Autonomy notes

No human is in the loop for any WS-09 test. The dispatcher is pure logic over events.

- **No network:** unit tests are in-process. Integration test I1 uses localhost WS-01; I2 uses `msw` for HTTP; no internet.
- **No real LLM:** staging and commit-review decisions are pre-recorded in the salmon fixture as `ToolStagedPayload` envelopes and `tool_committed`/`tool_discarded` events. FunctionGemma and the second Gemma are entirely absent from this workstream's CI path.
- **No device:** no iPhone, no physical simulator, no Expo runtime, no Next.js runtime. jsdom only, for the `useSyncExternalStore` hook test.
- **No microphone, no WebRTC, no STT:** the dispatcher never sees audio. Utterances arrive as pre-finalized `UtterancePayload` events from the fixture.
- **No OAuth, no Google APIs, no Cactus dylib:** the `ToolExecutor` is a `MockToolExecutor` at every layer — WS-10's `expo-file-system`/`idb-keyval`, WS-11's Google-API handlers, and WS-12's `ClaudeAgentRuntime` are all represented by canned return values in the mock.
- **Deterministic, single-machine, single-command:** `pnpm --filter @cactus/dispatcher test` runs the entire suite — unit + contract + mock contract + integration (with localhost WS-01 spun up and torn down by the test harness) + acceptance — on a developer laptop or CI runner with nothing installed beyond the pnpm workspace. No secrets, no credentials, no environment flags.
- **Fixture is the replay tape:** the salmon fixture file committed at `server/tests/fixtures/salmon.jsonl` is the authoritative demo script. WS-09 tests replay it event-by-event; there is no live capture path in CI.

The workstream's central claim — that the dispatcher produces the right `DispatcherState` for the salmon demo — is verifiable without a call, without a phone, without a cloud. That is the autonomy contract this test plan enforces.
