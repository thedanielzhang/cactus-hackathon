/**
 * `useDispatcherState(callId)` — React hook returning current
 * `DispatcherState` for a given call. Uses `useSyncExternalStore` so it
 * works on both React Native (WS-14 iOS) and web (WS-15 desktop).
 *
 * Phase 1.2: a module-scoped registry maps `callId -> Dispatcher` (or
 * any object exposing the dispatcher subscribe/getSnapshot surface).
 * The in-call screens register their dispatcher on mount and
 * unregister on unmount; the hook then returns live state for the
 * registered dispatcher. Unknown `callId` falls back to the empty
 * state (safer than throwing — UI can render a "no call" placeholder).
 *
 * `getServerSnapshot` always returns the frozen empty state — safe for
 * Next.js SSR (no dispatcher exists during the server render).
 *
 * React is a peer dependency — see `package.json`. The dispatcher
 * package itself remains framework-free at the core (`Dispatcher`,
 * `DispatcherState`, `ToolExecutor`, `LocalStore` live in `types.ts` /
 * `dispatcher.ts` / `reducer.ts` with zero React imports). This hook
 * is the ONE place React is allowed.
 */

// eslint-disable-next-line import/no-unresolved
import { useSyncExternalStore } from "react";
import type { DispatcherState } from "./types.js";

/**
 * Empty `DispatcherState` — safe initial value. Exported here too for
 * convenience; re-exported by `./test-utils.ts` and the top-level
 * barrel.
 */
export const EMPTY_DISPATCHER_STATE: DispatcherState = Object.freeze({
  utterances: [],
  topic: null,
  staged: [],
  committed: [],
  discarded: [],
}) as DispatcherState;

/**
 * Subset of the `Dispatcher` surface that the hook + registry need.
 * Declared structurally so both `Dispatcher` and `MockDispatcher`
 * (test-utils) can register without a class import — keeps the hook
 * decoupled from the production class for easy mocking.
 */
export interface DispatcherHandle {
  getSnapshot(): DispatcherState;
  subscribe(listener: () => void): () => void;
}

// ---------------------------------------------------------------------
// Module-scoped registry
// ---------------------------------------------------------------------

const registry = new Map<string, DispatcherHandle>();

/**
 * Register a dispatcher under a call id. Returns an unregister
 * function — call it on screen unmount. Re-registering the same call
 * id replaces the previous dispatcher (last-wins; safe because the
 * in-call screen is a single mount per call).
 */
export function registerDispatcher(
  callId: string,
  dispatcher: DispatcherHandle,
): () => void {
  registry.set(callId, dispatcher);
  return () => {
    // Only delete if we still hold this exact dispatcher — guards
    // against late-firing unmount cleanup overwriting a fresh
    // registration for the same call id (rare but defensible).
    if (registry.get(callId) === dispatcher) {
      registry.delete(callId);
    }
  };
}

/**
 * Test-only: clear the registry. Used by the hook test suite to keep
 * tests isolated.
 */
export function __clearDispatcherRegistry(): void {
  registry.clear();
}

/** SSR snapshot — stable across renders, never mutated. */
function getServerSnapshot(): DispatcherState {
  return EMPTY_DISPATCHER_STATE;
}

/**
 * Subscribe to the registered dispatcher's state changes for `callId`.
 * Falls back to the empty state when no dispatcher is registered.
 */
export function useDispatcherState(callId: string): DispatcherState {
  const subscribe = (listener: () => void): (() => void) => {
    const d = registry.get(callId);
    if (!d) return () => {};
    return d.subscribe(listener);
  };
  const getSnapshot = (): DispatcherState => {
    const d = registry.get(callId);
    return d ? d.getSnapshot() : EMPTY_DISPATCHER_STATE;
  };
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
