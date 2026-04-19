# Test plan — Workstream WS-10 On-device tools (local-state only)

## Workstream summary

WS-10 owns the two on-device tools specified by **R-09** in `prd.md`: `update_local_todo(item, status)` and `check_local_inventory(item)`. Both touch **device-local state only** — no network, no OAuth, no native-module linking. Storage is pluggable behind a `LocalStore` interface (per WS-09's injected-backend contract): `expo-file-system` on iOS (`apps/mobile/src/tools/store.ts`), `idb-keyval` on the desktop browser (`apps/desktop/src/tools/store.ts`). Google Tasks / Calendar — which the original PRD draft placed on-device — have moved to WS-11 (server-side, direct Google API calls). That move is a deliberate simplification of the auth surface and is reflected in the workstream scope.

The workstream publishes two artifacts:

1. **Tool execute functions** conforming to the registry shape `{name, kind:"local", default_description, args_schema, execute(ctx, args): Promise<ToolResultPayload>}`. `ToolResultPayload` is imported from `@cactus/api-types` (WS-00 / R-27).
2. **Tool metadata manifest** (`apps/mobile/src/tools/manifest.ts` + desktop twin) published **day 1** — before `execute` is ready — so WS-13 (catalog merge endpoint), WS-14 (iOS Tools screen), and WS-15 (desktop Tools screen) can import shape and render before real execution is wired.

WS-10 sits downstream of **WS-00** (`ToolResultPayload`, `ToolStagedPayload`, `ToolCommittedPayload` Zod schemas) and **WS-09** (`ToolExecutor`, `LocalStore` interfaces, `Dispatcher` wiring). It sits upstream of **WS-13** (imports tool metadata), **WS-14/15** (renders committed-tool result cards), and is invoked at runtime by **WS-09**'s `ToolExecutor` path when a commit arrives from **WS-08**'s commit-review pass.

The two non-negotiable test-plan constraints inherited from the assignment:

1. **Autonomous-only** — no device, no browser UI, no `expo` dev server, no mic. Everything runs in Node under Jest or Vitest against hand-rolled or widely-used Node-compatible mocks of the two storage backends.
2. **Regression coupling** — when WS-00 changes `ToolResultPayload`, WS-10 tests fail (because they construct and assert against it). When WS-10 changes tool metadata shape, WS-13 catalog-consumer tests fail (because WS-13 imports from WS-10's `manifest.ts`).

---

## Unit tests

Unit tests for WS-10 target three separable concerns: (a) pure logic of each tool's update/read function, (b) the `LocalStore` adapter round-trip in an in-memory implementation, and (c) schema validation of `args_schema` against representative inputs.

### 1. `update_local_todo` pure logic

Location: `apps/mobile/src/tools/__tests__/update_local_todo.test.ts` (canonical; `apps/desktop/src/tools/__tests__/` imports the same test module via a shared `packages/tools-tests` fixture or via a relative path — choose one, not both, to avoid test duplication).

Coverage:

- **Empty store → add-new.** Inject a fresh `InMemoryStore` (see adapter tests below). Call `update_local_todo.execute(ctx, {item:"buy salmon", status:"done"})`. Assert the returned `ToolResultPayload`:
  - `status === "ok"`
  - `result` shape: `{item:"buy salmon", status:"done", previous_status?: null}` (exact shape pinned in WS-10's own internal result contract — regression-coupled to WS-13 rendering).
  - `summary` is a non-empty human-readable string (e.g. `"Marked 'buy salmon' as done"`).
- **Existing item → status update.** Seed the store with `{todos:[{item:"buy salmon", status:"pending"}]}`. Call execute with `{item:"buy salmon", status:"done"}`. Assert `previous_status === "pending"` and the post-state contains exactly one entry (no duplication).
- **Unknown status values.** Execute with `{item:"x", status:"maybe"}`. Assert `status === "error"` and `result.code === "invalid_status"`. Valid statuses pinned to `"pending" | "done" | "cancelled"`.
- **Empty or whitespace item.** Execute with `{item:"", status:"done"}` and `{item:"  ", status:"done"}`. Assert `status === "error"`, `result.code === "invalid_item"`.
- **Idempotency.** Call execute twice with identical args. Assert the store state after the second call is byte-identical to after the first (snapshot test via `JSON.stringify(sortedKeys)`).
- **Concurrent updates on different items.** `Promise.all([execute(...{item:"a",...}), execute(...{item:"b",...})])`. Assert both entries present; the in-memory adapter's `get`/`set` is sequential in JS, so this tests the execute function doesn't clobber with partial writes.

### 2. `check_local_inventory` pure logic

Location: `apps/mobile/src/tools/__tests__/check_local_inventory.test.ts`.

Coverage:

- **Empty store → zero inventory.** Fresh store, `execute(ctx, {item:"salmon"})`. Assert `status === "ok"`, `result === {item:"salmon", quantity:0, unit:null, in_stock:false}`, `summary` mentions "0" or "not in stock".
- **Item present.** Seed the store with `{inventory:{"salmon":{quantity:25, unit:"lbs"}}}`. Execute for `"salmon"`. Assert `result.quantity === 25`, `result.unit === "lbs"`, `result.in_stock === true`, `summary` mentions "25 lbs".
- **Case-insensitive lookup.** Seed with `"Salmon"`, query `"salmon"`. Choose one: either normalize on insert (test insertion path) or normalize on read (document the choice in the test). Recommendation: normalize to lowercase on read only — insertion path preserves display case for the summary string.
- **Invalid item arg.** Same empty-item-string check as in update_local_todo.
- **Tool is read-only.** After `execute`, assert store state is byte-identical to the seeded state. Guards against accidental mutation via shared references.

### 3. `LocalStore` in-memory adapter round-trip (unit scope)

Location: `packages/tools-test-utils/src/__tests__/inMemoryStore.test.ts`.

The in-memory `LocalStore` is a test double used by every unit test above. It implements the exact `LocalStore` interface exported by WS-09:

```ts
export interface LocalStore {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T): Promise<void>;
}
```

Tests:

- **`set` then `get` returns deep-equal value.** Covers primitive, object, array, nested-object values.
- **`get` on missing key returns `undefined`** (not `null`, not throw).
- **Serialization boundary.** The in-memory adapter must round-trip through `JSON.stringify`/`JSON.parse` internally so tests catch date/BigInt/function leaks that would fail against real `idb-keyval` or `expo-file-system` (both JSON-only serializers). Without this, unit tests pass against the in-memory adapter but blow up against the real backends — exactly the autonomy pitfall the assignment calls out.
- **Two independent instances do not share state.** `new InMemoryStore()` returns a fresh namespace. Required so acceptance tests can simulate a "fresh process after restart" (see Acceptance section).

---

## Contract tests

Contract tests verify that WS-10's exported surface matches what downstream workstreams (WS-13 metadata consumer, WS-09 executor consumer) expect. They also pin the shape of what WS-10 emits (`ToolResultPayload`) against the WS-00 canonical schema.

### 1. Registry shape contract

Location: `apps/mobile/src/tools/__tests__/local.contract.test.ts`.

Every entry in `localTools` (the exported record from `apps/mobile/src/tools/local.ts`) must satisfy:

```ts
import { z } from "zod";
import { ToolResultPayload } from "@cactus/api-types";

const LocalToolSchema = z.object({
  name: z.string().min(1),
  kind: z.literal("local"),
  default_description: z.string().min(10), // non-trivial trigger text
  args_schema: z.custom<z.ZodTypeAny>((v) => v?._def != null), // is a Zod schema
  execute: z.function(),
});
```

Tests:

- **Every tool entry parses `LocalToolSchema`.** `Object.values(localTools).forEach(t => LocalToolSchema.parse(t))`.
- **Every `execute(ctx, validArgs)` returns a value that parses `ToolResultPayload`.** This is the **producer side** of the WS-00 contract — if WS-00 changes the Zod schema, this test fails, satisfying the first regression hook.
  - Construct a valid-args fixture per tool using the tool's own `args_schema` (via `z.ZodType.parse` with hand-crafted representative values).
  - Stub `ctx = { store: new InMemoryStore(), logger: nullLogger }` so no platform coupling.
  - Await `execute(ctx, validArgs)` and `ToolResultPayload.parse(result)`.
- **Every `execute(ctx, invalidArgs)` either rejects the args or returns a `ToolResultPayload` with `status: "error"`.** Feed each tool's `args_schema` a value that `.parse` rejects (e.g. wrong type). Either branch is acceptable; what must not happen is an uncaught throw or a payload that fails `ToolResultPayload.parse`.
- **`name` is unique across the registry.** `Object.keys(localTools).length === new Set(Object.values(localTools).map(t => t.name)).size`.
- **Tool names are stable identifiers.** Assert exact-string match for the two MVP tool names: `"update_local_todo"`, `"check_local_inventory"`. Regression hook — if someone renames a tool, WS-06's prompt + WS-13's catalog + this test all break together.

### 2. `ToolResultPayload` round-trip (producer)

Location: `apps/mobile/src/tools/__tests__/result-payload.contract.test.ts`.

- Run each tool's execute against a representative `args` (from a fixture file `apps/mobile/src/tools/__tests__/fixtures/tool-args.json`).
- Assert the returned value round-trips through Zod:
  ```ts
  const parsed = ToolResultPayload.parse(result);
  expect(parsed).toEqual(result);
  ```
- **Regression hook (WS-00 → WS-10).** If WS-00 adds a required field to `ToolResultPayload`, `.parse()` throws here. If WS-00 renames an enum variant (e.g. `"ok"` → `"success"`), this test fails. Intentional.

### 3. WS-13 catalog consumer contract

Location: `apps/mobile/src/tools/__tests__/manifest.contract.test.ts` + a matching consumer-side test in `packages/tool-catalog/__tests__/consumer.test.ts` (WS-13-owned).

Producer side (WS-10 owned):

- `manifest.ts` exports `localToolManifest: ToolMetadataEntry[]`, where `ToolMetadataEntry = Pick<LocalTool, "name"|"kind"|"default_description"|"args_schema">` (i.e., metadata without the `execute` function — execute is not available in the manifest until WS-10's day-1 scope completes).
- Test asserts every entry in `localToolManifest` is shaped as the Zod schema `ToolMetadataEntrySchema` (exported from `@cactus/api-types` by WS-13, re-used here).

Consumer side (WS-13 owned — placed here for documentation; WS-13 owns the test file):

- WS-13's tool-catalog merge function imports `localToolManifest` from `apps/mobile/src/tools/manifest.ts`.
- WS-13's consumer test asserts that merging the local manifest with a fixture `user_tool_configs` row produces the expected `GET /users/:id/tools` response shape. If WS-10 changes the field names or adds a required field to `ToolMetadataEntry` without coordinating, WS-13's consumer test fails — satisfying the second regression hook.

### 4. WS-09 executor consumer contract

Location: `packages/dispatcher/src/__tests__/local-executor.contract.test.ts`.

- WS-09 exports a `ToolExecutor` interface; WS-10 provides a `LocalToolExecutor` implementation that wraps `localTools`.
- Test:
  ```ts
  const executor = new LocalToolExecutor(localTools, { store: new InMemoryStore() });
  const result = await executor.execute("update_local_todo", { item: "x", status: "done" }, ctx);
  ToolResultPayload.parse(result); // must not throw
  ```
- Test the error path:
  - `await executor.execute("nonexistent_tool", {}, ctx)` → returns `{status:"error", result:{code:"unknown_tool"}, summary:...}` (no throw).
- **Regression hook.** If WS-09 changes the `ToolExecutor` interface (e.g. adds a required method or renames `execute`), the `LocalToolExecutor` implementation no longer satisfies the type — TypeScript compile fails and this test file fails to load. Intentional.

---

## Mock contract

**Day-1 deliverable: tool metadata manifest, published before `execute` works.**

WS-10's workstreams.md entry is explicit: "Tool metadata (name, kind, description, args_schema) published day 1 even before execute works — WS-13 catalog and WS-14/15 Tools-screen develop in parallel."

### File path and shape

Canonical file: `apps/mobile/src/tools/manifest.ts`. Desktop twin: `apps/desktop/src/tools/manifest.ts` (re-exports the same data — the manifest is platform-agnostic; only storage adapter differs).

Example entry:

```ts
// apps/mobile/src/tools/manifest.ts
import { z } from "zod";

export const localToolManifest = [
  {
    name: "update_local_todo",
    kind: "local" as const,
    default_description:
      "Call this when the user commits to doing a task during the call — updates the device's local todo list. Args: item (short phrase), status (pending|done|cancelled).",
    args_schema: z.object({
      item: z.string().min(1),
      status: z.enum(["pending", "done", "cancelled"]),
    }),
  },
  {
    name: "check_local_inventory",
    kind: "local" as const,
    default_description:
      "Call this when the user or peer asks whether something is in stock — reads the device's local inventory JSON. Args: item (singular noun).",
    args_schema: z.object({
      item: z.string().min(1),
    }),
  },
] as const;

export type LocalToolManifestEntry = (typeof localToolManifest)[number];
```

Notes:

- `execute` is deliberately absent from the manifest — the manifest is import-safe before the executor implementation exists.
- `as const` preserves literal types (e.g. `kind: "local"`) for downstream type inference without explicit type annotations.
- Zod schemas are first-class values — they're portable to JSON Schema via `zod-to-json-schema` for the dashboard / WS-13 merged-view endpoint if needed.

### How WS-13 / WS-14 / WS-15 import before execute works

Day 1 (before WS-10's `execute` functions are written):

- **WS-13** imports `localToolManifest` in `cloud_server`'s Node test runner via a thin bridge: since `cloud_server` is Python, the bridge is `scripts/export-local-manifest.ts` that writes `localToolManifest` to JSON on build (run in CI before WS-13's catalog-merge tests). Alternative: hand-duplicate the manifest in `cloud_server/tools/registry.py` and add a schema-sync test that fails if the two diverge — cheaper to write, catches drift.
- **WS-14** imports `localToolManifest` directly in TypeScript. Tools screen renders the `name` + `default_description` for each entry. Nothing calls `execute`, so the screen renders day 1 against the manifest alone.
- **WS-15** same as WS-14.

Contract published as a test: `apps/mobile/src/tools/__tests__/manifest-day-1.contract.test.ts` runs with `execute: undefined` stubbed and asserts that WS-14/15 rendering code paths (via a minimal render harness that takes the manifest as input) do not crash on missing `execute`.

### Contract stability

Once published, the manifest is append-only until CP3. Adding a new field requires a WS-00 PR (because WS-13 and WS-14/15 type-check against `ToolMetadataEntrySchema` from `@cactus/api-types`); this is the regression hook from the other direction — WS-13 / WS-14 / WS-15 tests fail if WS-10 changes the manifest shape without updating WS-00's shared schema first.

---

## Integration tests

Integration tests wire WS-10 together with WS-09 (and indirectly WS-00) in-process, **without network**. No real Dispatcher WebSocket, no real event-log HTTP, no real Cactus runtime. The seam is: **a committed tool event enters the Dispatcher → Dispatcher's `ToolExecutor` routes to `LocalToolExecutor` → `execute` runs against an in-memory `LocalStore` → a `tool_result` envelope is appended to a stub event sink**.

### 1. WS-10 + WS-09 real: tool_committed → tool_result round-trip

Location: `packages/dispatcher/src/__tests__/integration/local-tools.test.ts`.

Setup:

```ts
import { Dispatcher, LocalToolExecutor } from "@cactus/dispatcher";
import { localTools } from "@cactus/mobile-tools";
import { InMemoryStore } from "@cactus/tools-test-utils";
import { ToolCommittedPayload, ToolResultPayload } from "@cactus/api-types";

const store = new InMemoryStore();
const eventSink = new StubEventSink(); // captures envelopes in-memory
const executor = new LocalToolExecutor(localTools, { store });
const dispatcher = new Dispatcher({
  toolExecutors: { local: executor },
  eventSink,
  callId: "test-call-1",
});
```

Tests:

- **`update_local_todo` commit → result envelope.**
  - Fire a `tool_committed` event through `dispatcher.onEvent({ kind:"tool_committed", payload: {...} })` with `staging_id="abc123", tool:"update_local_todo", args:{item:"buy salmon", status:"done"}`.
  - Await dispatcher idle (whatever the dispatcher's completion signal is — likely `await dispatcher.flushCommit(staging_id)`).
  - Assert `eventSink.events` contains exactly one `tool_result` envelope with `staging_id === "abc123"`, `status === "ok"`, and a `summary` mentioning "buy salmon".
  - Assert the envelope's payload parses `ToolResultPayload` (WS-00 contract).
- **`check_local_inventory` commit → result envelope.** Same as above; expects `in_stock: false` for an empty store.
- **Sequential commits share state.** Fire `update_local_todo({item:"salmon", status:"done"})` commit, then `check_local_inventory({item:"salmon"})` commit. The second result's payload should reflect that the item is tracked — though note: `check_local_inventory` reads the **inventory** store slice, not the **todos** slice. So this test instead verifies that WS-10's internal slice separation is correct: running `update_local_todo` does **not** change the inventory slice's `check_local_inventory` output. If it does, that's a cross-tool state-leak bug.
- **Unknown tool name routes gracefully.**
  - Fire `tool_committed` with `tool:"nonexistent"`.
  - Assert a `tool_result` envelope with `status:"error"`, `result.code:"unknown_tool"`, same `staging_id`.
  - Assert the dispatcher itself does not throw (error surface is the payload, not the call stack).
- **Execute throws → dispatcher emits error payload.**
  - Inject a tool whose `execute` throws (monkey-patch in a test-local registry).
  - Fire the commit; assert the dispatcher catches the throw and emits `status:"error"`, `result.code:"execute_threw"`, `summary` includes the error message.
  - This covers the "dispatcher is the error boundary" contract — WS-10's tools are allowed to throw, WS-09's executor wrapper is not.

### 2. No network assertion

Every test in this file runs with `jest.mock("cross-fetch")` (or the equivalent) to throw on any import, and the `eventSink` is an in-memory stub, **not** an HTTP client. A test harness check: `expect(fetchSpy).not.toHaveBeenCalled()`. Guards against accidental network drift.

### 3. Event-stream replay integration (optional; CP3 gate)

Location: `packages/dispatcher/src/__tests__/integration/salmon-fixture.test.ts`.

- Replays `server/tests/fixtures/salmon.jsonl` (WS-06 deliverable) through the dispatcher.
- Asserts that by end of replay, both `update_local_todo("buy salmon", "done")` and a `check_local_inventory("salmon")` query fired during Bob's side have corresponding `tool_result` envelopes in the sink, and the final `LocalStore` state has both the todo and (in Bob's test run) the inventory read-only-confirmed.
- Shared with WS-09's fixture-replay test; WS-10's contribution is the assertion that local tools' results appear in the sink, not just that the dispatcher state transitions correctly.

---

## Acceptance test

The workstreams.md acceptance criterion:

> `localTools.update_local_todo.execute({item:"salmon", status:"done"})` then new `LocalStore` instance reads the same value (simulated restart). Unit test, no device.

### Test design

Location: `apps/mobile/src/tools/__tests__/acceptance/restart-round-trip.test.ts`.

The critical property: **persistence survives a process restart**. In autonomous tests, "restart" is simulated by tearing down one `LocalStore` instance and constructing a fresh one against the same backing storage (a file path for `expo-file-system` mock, or the same `fake-indexeddb` database for `idb-keyval`).

Single test command: `pnpm --filter @cactus/mobile-tools test -- restart-round-trip`.

### iOS-side test (expo-file-system mock)

```ts
import { localTools } from "../local";
import { ExpoFileSystemStore } from "../store"; // backed by a mocked expo-file-system
import { ToolResultPayload } from "@cactus/api-types";

describe("WS-10 acceptance — restart round-trip", () => {
  const tmpFile = "/tmp/ws10-test-state.json"; // mock FS path

  beforeEach(() => resetMockFs()); // wipe the in-memory FS before each test

  it("iOS: update_local_todo persists across LocalStore instance reconstruction", async () => {
    // Arrange: first "session"
    const store1 = new ExpoFileSystemStore(tmpFile);
    const ctx1 = { store: store1, logger: nullLogger };

    // Act: write
    const result1 = await localTools.update_local_todo.execute(ctx1, {
      item: "salmon",
      status: "done",
    });
    ToolResultPayload.parse(result1);
    expect(result1.status).toBe("ok");

    // Act: "restart" — drop all in-memory refs, construct fresh store
    // NOTE: the expo-file-system mock preserves tmpFile across store instances.
    const store2 = new ExpoFileSystemStore(tmpFile);
    const ctx2 = { store: store2, logger: nullLogger };

    // Assert: read via the tool's own read path (check_local_inventory is a different slice,
    // so use a dedicated read helper or re-query update_local_todo with a "read-only" idempotent call).
    // Cleanest: expose a `getTodos(store): Promise<Todo[]>` helper and assert directly.
    const todos = await getTodos(store2);
    expect(todos).toContainEqual({ item: "salmon", status: "done" });
  });
});
```

### Desktop-side test (idb-keyval + fake-indexeddb)

```ts
import "fake-indexeddb/auto"; // polyfills indexedDB on global in jsdom / node

it("desktop: update_local_todo persists across LocalStore instance reconstruction", async () => {
  const store1 = new IdbKeyvalStore("ws10-test-db");
  await localTools.update_local_todo.execute(
    { store: store1 },
    { item: "salmon", status: "done" },
  );

  // "Restart" — construct a fresh store. fake-indexeddb keeps the DB in-process
  // across instances, mirroring real IndexedDB behavior in a real browser tab
  // reload (which keeps the IDB DB intact).
  const store2 = new IdbKeyvalStore("ws10-test-db");
  const todos = await getTodos(store2);
  expect(todos).toContainEqual({ item: "salmon", status: "done" });
});
```

### Why "single command" is enforced

Both tests run under `pnpm --filter @cactus/mobile-tools test` (or the workspace-wide `pnpm test` at repo root). The acceptance criterion from the assignment is satisfied by a single `pnpm test` invocation that exits 0 if and only if the restart round-trip works on both platforms. CI gates on this command.

### What's not in the acceptance test

- No real device, no Expo dev-client, no iOS simulator. The `expo-file-system` mock (see Autonomy notes below) handles everything.
- No browser, no mic, no `getUserMedia`. `fake-indexeddb` handles IDB.
- No dispatcher, no event log — the acceptance test is tool-scoped. The tool + store alone must satisfy the restart property. Dispatcher integration is covered by the Integration section above, which runs in the same `pnpm test`.

---

## Regression hooks

Two specific regression hooks are mandated by the assignment, plus two natural additions surfaced by the contract-test layering.

### Hook 1: WS-00 changes `ToolResultPayload` → WS-10 tests fail

Mechanism: every contract test in `apps/mobile/src/tools/__tests__/result-payload.contract.test.ts` and every integration test in `packages/dispatcher/src/__tests__/integration/local-tools.test.ts` calls `ToolResultPayload.parse(result)` from `@cactus/api-types`. If WS-00:

- Adds a required field → `.parse` throws on the existing result shape → test fails.
- Renames an enum variant (e.g. `"ok"` → `"success"`) → existing tests assert `status === "ok"` → test fails.
- Removes a field that WS-10 emits → TypeScript compile fails (field is on the return type in WS-10's source, no longer on the schema's inferred type).

The hook is **automatic** — no explicit cross-workstream coupling is needed, because WS-10 imports from `@cactus/api-types` (the workspace package WS-00 owns). Type-checking the workspace is enough to catch breaking changes at PR review time.

### Hook 2: WS-10 changes tool metadata shape → WS-13 catalog consumer tests fail

Mechanism: WS-13's consumer test (in `cloud_server/tests/test_tool_catalog.py` for the Python side, or `packages/tool-catalog/__tests__/consumer.test.ts` if WS-13 owns a TS bridge) imports the exported JSON of `localToolManifest` (via the `scripts/export-local-manifest.ts` bridge described in the Mock contract section).

If WS-10:

- Renames `default_description` → `description` → WS-13's merge function expects `default_description` → test fails.
- Changes `kind: "local"` literal to `kind: "on_device"` → WS-13's Zod schema parse fails → test fails.
- Adds a required field without a corresponding update to `@cactus/api-types`' `ToolMetadataEntrySchema` → WS-13's `Zod.parse` fails the new-shape sanity check → test fails.

The hook is **semi-automatic** — it relies on the manifest-export bridge running in CI. Add a CI step: `pnpm export:local-manifest && pytest cloud_server/tests/test_tool_catalog.py::test_manifest_shape_matches`. If any PR touches `apps/mobile/src/tools/manifest.ts`, CI re-exports and re-runs WS-13's parse test.

### Hook 3 (bonus): WS-09 changes `ToolExecutor` interface → WS-10 `LocalToolExecutor` fails to compile

Mechanism: `LocalToolExecutor implements ToolExecutor` (from `@cactus/dispatcher`). TypeScript compile fails if the interface drifts. Caught at `pnpm build` or `pnpm typecheck` in CI. Not a runtime test — the regression is at the type level.

### Hook 4 (bonus): storage contract drift → unit tests fail

Mechanism: the in-memory `LocalStore` adapter forces `JSON.stringify`/`parse` internally. If a tool's internal state relies on non-JSON-serializable data (Date objects, Map, Set, BigInt), the in-memory adapter round-trip test fails. This catches bugs that would only manifest in production against real `expo-file-system` or `idb-keyval` (both JSON-only).

---

## Autonomy notes

The two non-pure platform dependencies are `expo-file-system` (iOS side) and `idb-keyval` + IndexedDB (desktop side). Both must run without a device, without a browser, under Node + Jest.

### `expo-file-system` mock

`expo-file-system` is **not pure** — the real module wraps native iOS file-system APIs and cannot run under Node without a mock. Two paths:

**Option A (chosen): hand-rolled in-memory adapter behind the `LocalStore` interface.**

- `apps/mobile/src/tools/store.ts` exports `ExpoFileSystemStore` backed by `expo-file-system` for production, and `InMemoryFsStore` for tests.
- Both implement `LocalStore`. Acceptance test uses `InMemoryFsStore` keyed by a string identifier (mimicking a file path) that persists across `new InMemoryFsStore(sameId)` constructions via a module-level `Map<string, string>`.
- Pros: zero native dependency, deterministic, fast, no mock-configuration needed. The production code path is exercised via `LocalStore` interface tests under real `expo-file-system` in a pre-demo smoke test (not part of the autonomous CI suite).
- Cons: the production `ExpoFileSystemStore` code path is not exercised in autonomous tests. Acceptable — the interface is narrow (get/set on a JSON blob), and any expo-file-system bug would manifest in the pre-demo smoke and not be a WS-10 logic bug.

**Option B (not chosen): `jest-expo` preset with the `expo-file-system` mock.**

- `jest-expo` provides an auto-mock of expo modules that returns reasonable defaults. The mock is in-memory per test run.
- Pros: closer to real expo-file-system API surface; one less custom test double.
- Cons: requires `jest-expo` preset configuration, drags in RN-Jest setup, adds ~2s to test startup. Overkill for WS-10's narrow storage needs.

**Decision: Option A.** Document that pre-demo the real `ExpoFileSystemStore` is smoke-tested via `pnpm --filter mobile expo run:ios` against a dev-client — that's not a WS-10 autonomous test, but it is a day-7 demo-dry-run gate.

### `idb-keyval` + IndexedDB

`idb-keyval` is a thin wrapper over IndexedDB and runs anywhere a `window.indexedDB` exists. In Node:

- **`fake-indexeddb/auto`** polyfills `indexedDB` (and related globals) on `globalThis` when imported. Used in both jsdom and plain-Node test envs.
- Usage:
  ```ts
  // apps/desktop/src/tools/__tests__/setup.ts
  import "fake-indexeddb/auto";
  ```
- Jest config: add `setupFiles: ["./src/tools/__tests__/setup.ts"]` to the desktop package's Jest config.
- `fake-indexeddb` persists data across `idb-keyval` calls **within a process**, which is exactly what simulates a browser tab reload for the acceptance test. Resetting between tests: `indexedDB = new FDBFactory()` in `beforeEach`, or use `fake-indexeddb/lib/deleteDatabaseFiles` (deprecated) — the cleanest is to scope each test to a unique DB name (e.g. `ws10-test-${Date.now()}`).
- jsdom is **not required** for `idb-keyval` if you import `fake-indexeddb/auto` — plain Node works. This keeps test startup fast.

### Test environment matrix

| Test file | Env | Storage backend | Notes |
|---|---|---|---|
| `update_local_todo.test.ts` | node | `InMemoryStore` (JSON-round-trip) | Pure logic |
| `check_local_inventory.test.ts` | node | `InMemoryStore` | Pure logic |
| `inMemoryStore.test.ts` | node | Self | Adapter contract |
| `local.contract.test.ts` | node | `InMemoryStore` | Registry shape |
| `result-payload.contract.test.ts` | node | `InMemoryStore` | WS-00 producer |
| `manifest.contract.test.ts` | node | — | Zod only |
| `local-executor.contract.test.ts` | node | `InMemoryStore` | WS-09 consumer |
| `integration/local-tools.test.ts` | node | `InMemoryStore` | Dispatcher in-process |
| `integration/salmon-fixture.test.ts` | node | `InMemoryStore` | Fixture replay |
| `acceptance/restart-round-trip.test.ts` (iOS) | node | `InMemoryFsStore` w/ same id | Simulated restart |
| `acceptance/restart-round-trip.test.ts` (desktop) | node + `fake-indexeddb/auto` | `IdbKeyvalStore` | Simulated restart |

**No test in WS-10 requires:** Expo dev server, iOS simulator, a browser, a physical device, a network request, a microphone, Cactus runtime, or any LLM call. Every test runs under plain `pnpm test` in CI and on a dev laptop.

### Single-command invocation

From repo root:

```
pnpm --filter @cactus/mobile-tools test
pnpm --filter @cactus/desktop-tools test
pnpm --filter @cactus/dispatcher test -- integration/local-tools integration/salmon-fixture
```

Or the umbrella:

```
pnpm test  # runs all of the above, plus the rest of the monorepo
```

Both routes exit 0 iff WS-10's contract, integration, and acceptance tests pass. CI gates CP3 on the umbrella command.
