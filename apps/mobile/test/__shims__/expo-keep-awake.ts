/**
 * `expo-keep-awake` shim — no-op stub.
 *
 * R-17 wants the screen to stay on during a call. The hook itself has
 * no observable effect under tests; this stub keeps the import resolve
 * cheap.
 */

export function useKeepAwake(): void {
  // intentionally blank
}

export function activateKeepAwakeAsync(): Promise<void> {
  return Promise.resolve();
}

export function deactivateKeepAwake(): Promise<void> {
  return Promise.resolve();
}

export default { useKeepAwake, activateKeepAwakeAsync, deactivateKeepAwake };
