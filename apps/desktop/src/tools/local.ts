/**
 * WS-10 — Desktop local tools registry.
 *
 * Re-exports the shared cross-platform registry from
 * `@cactus/local-tools`. The desktop platform store is `IdbKeyvalStore`
 * (see `./store.ts`); the executor wires it onto `ExecCtx.store`.
 */

export { LocalToolExecutor, localTools } from "@cactus/local-tools";
export type {
  LocalTool,
  LocalToolExecutorOptions,
  Todo,
  TodoStatus,
  InventoryEntry,
  LocalToolsState,
} from "@cactus/local-tools";
