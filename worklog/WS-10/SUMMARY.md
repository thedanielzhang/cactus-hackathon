**Status:** green

# WS-10 — On-device tools (local-state only) — Phase 1.2 impl-and-verify

## Resume context (session 3)

Prior SUMMARY noted "mocks published; execute bodies + storage adapters not yet stubbed". Disk check revealed Phase 1.2 impl was in fact already materialized on disk (shared `packages/local-tools` package with 5 source files + 8 test files). This session's job reduced to verifying acceptance and updating the worklog. Per **DEC-009**, `Agent` tool unavailable; operated under direct-authoring fallback (verification-only — all files pre-existed).

## What shipped (consolidated Phase 1.1 + 1.2)

### Shared cross-platform package `@cactus/local-tools`
- `packages/local-tools/src/manifest.ts` — Day-1 metadata contract (`name`, `kind:"local"`, `default_description`, Zod `args_schema`) for both tools. Single source of truth.
- `packages/local-tools/src/tools.ts` — Real `execute` bodies. `update_local_todo` does RMW on `todos` slice with `previous_status`; `check_local_inventory` is read-only case-insensitive on `inventory` slice. `WeakMap<LocalStore, Promise>` async lock serializes concurrent RMW cycles. Storage layout: one key `@cactus/local-tools/state` → `{todos: Todo[], inventory: Record<string, InventoryEntry>}`.
- `packages/local-tools/src/executor.ts` — `LocalToolExecutor implements ToolExecutor` (WS-09). Handles `unknown_tool` and `execute_threw` boundaries — errors are payloads, never throws.
- `packages/local-tools/src/test-utils.ts` — `InMemoryStore` (JSON-roundtrip; surfaces BigInt/Date leaks) and `InMemoryFsStore(id)` (module-scoped shared backing map; two instances with same id share state — simulates a restart).
- `packages/local-tools/src/index.ts` — public barrel.

### Platform adapters (only per-platform code)
- `apps/mobile/src/tools/store.ts` — `ExpoFileSystemStore` with dynamic `import("expo-file-system")`. Late-bound so Node test envs load without the native shim.
- `apps/desktop/src/tools/store.ts` — `IdbKeyvalStore` with dynamic `import("idb-keyval")`.
- `apps/{mobile,desktop}/src/tools/{local,manifest}.ts` — thin re-exports of the shared registry/manifest. `app-reexports.contract.test.ts` pins `mobileTools === sharedTools === desktopTools` referentially (guards against tree-shaker fork).

### Tests (43/43 passing)
- Unit: `update_local_todo.test.ts` (8), `check_local_inventory.test.ts` (5), `inMemoryStore.test.ts` (8).
- Contract: `manifest.contract.test.ts` (4), `registry.contract.test.ts` (8), `local-executor.contract.test.ts` (5), `app-reexports.contract.test.ts` (2).
- Acceptance: `acceptance/restart-round-trip.test.ts` (3) — simulated restart via `InMemoryFsStore(id)` shared backing.

## Verification

```
$ make test-ws-10
 Test Files  8 passed (8)
      Tests  43 passed (43)
   Duration  482ms
```

Typecheck clean (`pnpm --filter @cactus/local-tools typecheck`).

### Acceptance signal hit

`localTools.update_local_todo.execute(ctx, {item:"salmon", status:"done"})` then a new `LocalStore` instance reads the same value (simulated restart). Pinned by `acceptance/restart-round-trip.test.ts::update_local_todo writes survive a fresh LocalStore instance`. Unit test, no device.

## Deferred (non-blocking, post-CP3 followups)

1. Real `expo-file-system` / `idb-keyval` package.json deps — apps not yet Expo/Next-initialized. Dynamic imports in store.ts are forward-compatible; no code change needed when deps land.
2. Real-backend smoke test (`pnpm --filter mobile expo run:ios` dev-client) — documented in test plan as a demo-dry-run gate, not autonomous CI.
3. `scripts/export-local-manifest.ts` TS→JSON bridge for WS-13's Python consumer — optional; WS-13 can alternatively hand-duplicate + schema-sync test.
4. Dispatcher-level integration test (`packages/dispatcher/src/__tests__/integration/local-tools.test.ts`) — WS-09 owns; `local-executor.contract.test.ts` here covers the executor side of that seam.

## Escalations

None.

## DEC compliance

- **DEC-001** (`tool_kind` rename): not applicable — WS-10 emits `ToolResultPayload` with envelope `kind: "tool_result"`; per-tool registry flag `kind: "local"` is metadata-only, no envelope collision.
- **DEC-009** (direct-authoring fallback): operated under fallback; no Agent subagent dispatch attempted (verification-only pass, files pre-existed).
