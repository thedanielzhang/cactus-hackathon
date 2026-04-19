/**
 * WS-10 — iOS local tools registry.
 *
 * Re-exports the shared cross-platform registry from
 * `@cactus/local-tools`. Phase 1.2 brings real `execute` bodies via the
 * shared package — both apps reach the WS-10 acceptance signal through
 * the same code path; only the platform `LocalStore` (here:
 * `ExpoFileSystemStore`) differs.
 *
 * Consumers (WS-09 dispatcher → `LocalToolExecutor`) construct an
 * `ExecCtx` with `store: new ExpoFileSystemStore(...)` and pass it
 * through `executor.execute(toolName, args, ctx)`.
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
