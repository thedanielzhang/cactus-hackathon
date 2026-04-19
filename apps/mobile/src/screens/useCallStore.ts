/**
 * WS-14 mocks-only: minimal in-call state hook.
 *
 * Holds the currently-dialed peer + call id + start timestamp. In
 * Phase 1.2 this becomes a zustand store populated by WS-06's
 * `startAgentPipeline(...)` side-effects; today it's a module-scoped
 * singleton driven imperatively by the Contacts screen's `onPress`.
 *
 * Deliberately plain JS state — no zustand dep added yet. React
 * consumers subscribe via a `useSyncExternalStore` shim.
 *
 * TODO(Phase 1.2): swap to `import { create } from "zustand"` once the
 * dep lands in package.json + lockfile.
 */

import { useSyncExternalStore } from "react";

export interface CallState {
  callId: string | null;
  peerId: string | null;
  callStartedAt: string | null;
}

const initialState: CallState = {
  callId: null,
  peerId: null,
  callStartedAt: null,
};

let state: CallState = initialState;
const listeners = new Set<() => void>();

function notify(): void {
  for (const l of listeners) l();
}

function getSnapshot(): CallState {
  return state;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Begin a call — called by Contacts screen before router.push(`/call/${id}`). */
export function startCall(opts: { callId: string; peerId: string }): void {
  state = {
    callId: opts.callId,
    peerId: opts.peerId,
    callStartedAt: new Date().toISOString(),
  };
  notify();
}

/** End the current call — called by the in-call hang-up button. */
export function endCall(): void {
  state = initialState;
  notify();
}

/** React hook; returns the current call state and re-renders on change. */
export function useCallStore(): CallState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
