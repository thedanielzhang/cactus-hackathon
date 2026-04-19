/**
 * `@cactus/local-tools` — public barrel for WS-10 (R-09).
 *
 * Cross-platform on-device tool implementations. iOS and desktop apps
 * re-export their relevant pieces from here; only the platform
 * `LocalStore` adapter (expo-file-system vs idb-keyval) lives in the
 * app packages themselves.
 */

export {
  CheckLocalInventoryArgs,
  UpdateLocalTodoArgs,
  localToolsManifest,
} from "./manifest.js";
export type { LocalToolManifestEntry } from "./manifest.js";

export {
  LOCAL_STATE_KEY,
  getInventory,
  getTodos,
  localTools,
  readState,
  seedInventory,
} from "./tools.js";
export type {
  InventoryEntry,
  LocalTool,
  LocalToolsState,
  Todo,
  TodoStatus,
} from "./tools.js";

export { LocalToolExecutor } from "./executor.js";
export type { LocalToolExecutorOptions } from "./executor.js";
