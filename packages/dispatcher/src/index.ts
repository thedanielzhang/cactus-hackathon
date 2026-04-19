/**
 * `@cactus/dispatcher` — shared dispatcher public barrel (WS-09, R-06).
 *
 * Pinned exports (per `workstreams.md` §WS-09 and
 * `test-plan-design-ws-09.md` §C2):
 *   - `Dispatcher` (class)
 *   - `DispatcherState` (type)
 *   - `ToolExecutor` (interface)
 *   - `LocalStore` (interface)
 *   - `ExecCtx` (interface)
 *   - `useDispatcherState` (React hook)
 *
 * The `scripts/ws09-surface-check.sh` tripwire will fail CI if any of
 * the pinned names disappears or renames without a coordinated WS-14/15
 * update.
 *
 * Phase 1.2: real `Dispatcher` impl shipped — methods no longer throw.
 * The mock surface stays at `./test-utils` for snapshot-style consumer
 * tests.
 */

export { Dispatcher } from "./dispatcher.js";
export type { DispatcherOptions } from "./dispatcher.js";
export type {
  DispatcherState,
  ExecCtx,
  LocalStore,
  ToolExecutor,
} from "./types.js";
export {
  EMPTY_DISPATCHER_STATE,
  registerDispatcher,
  useDispatcherState,
} from "./useDispatcherState.js";
export type { DispatcherHandle } from "./useDispatcherState.js";
export {
  makeErrorResultPayload,
  makeToolResultEnvelope,
  makeToolResultPayload,
  makeUtteranceEnvelope,
} from "./envelope-factory.js";
