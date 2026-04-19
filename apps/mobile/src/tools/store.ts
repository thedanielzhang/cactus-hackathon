/**
 * WS-10 — iOS `LocalStore` (expo-file-system-backed).
 *
 * Implements the `LocalStore` interface from `@cactus/dispatcher` (WS-09)
 * by reading/writing a single JSON file under the app's document
 * directory. One file per `LocalStore` instance — the file path is
 * supplied by the constructor; the convention used elsewhere in the app
 * is `${FileSystem.documentDirectory}cactus-local-tools.json`.
 *
 * The expo-file-system import is dynamic / late-bound:
 *   - Allows this module to load in node-based test environments
 *     without expo's native shim.
 *   - The `await import("expo-file-system")` happens inside `get`/`set`,
 *     not at module scope.
 *   - In tests we do NOT exercise this class — the
 *     `InMemoryFsStore` from `@cactus/local-tools/test-utils` is used
 *     instead. Per `test-plan-design-ws-10.md` §"Autonomy notes" Option A:
 *     "the production ExpoFileSystemStore code path is not exercised in
 *     autonomous tests" — pre-demo smoke covers it.
 *
 * TODO(Phase 1.2 followup): once `apps/mobile/package.json` is
 * Expo-initialized, add `expo-file-system` to its deps. The dynamic
 * import below preserves this transition — it works as soon as the dep
 * is installed, with no further code change needed.
 */

import type { LocalStore } from "@cactus/dispatcher";

export type { LocalStore };

interface ExpoFsModule {
  readAsStringAsync(uri: string): Promise<string>;
  writeAsStringAsync(uri: string, contents: string): Promise<void>;
  getInfoAsync(uri: string): Promise<{ exists: boolean }>;
}

let cached: ExpoFsModule | null = null;
async function loadExpoFs(): Promise<ExpoFsModule> {
  if (cached) return cached;
  // Dynamic import — bundlers tree-shake based on the static name; RN's
  // Metro can resolve this at runtime when the dep lands.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mod = (await import("expo-file-system" as any)) as unknown as ExpoFsModule;
  cached = mod;
  return mod;
}

export class ExpoFileSystemStore implements LocalStore {
  constructor(private readonly filePath: string) {}

  /**
   * Read the entire file as JSON; deserialize the requested key from the
   * top-level object. We store everything under a single file (one
   * blob, multiple keys) because expo-file-system's filesystem
   * operations have meaningful per-call latency on iOS — keeping the
   * blob small and unified amortizes that cost.
   */
  async get<T>(key: string): Promise<T | undefined> {
    const fs = await loadExpoFs();
    const info = await fs.getInfoAsync(this.filePath);
    if (!info.exists) return undefined;
    const raw = await fs.readAsStringAsync(this.filePath);
    if (!raw) return undefined;
    try {
      const obj = JSON.parse(raw) as Record<string, unknown>;
      const v = obj[key];
      return v === undefined ? undefined : (v as T);
    } catch {
      return undefined;
    }
  }

  async set<T>(key: string, value: T): Promise<void> {
    const fs = await loadExpoFs();
    let obj: Record<string, unknown> = {};
    try {
      const info = await fs.getInfoAsync(this.filePath);
      if (info.exists) {
        const raw = await fs.readAsStringAsync(this.filePath);
        if (raw) obj = JSON.parse(raw) as Record<string, unknown>;
      }
    } catch {
      obj = {};
    }
    obj[key] = value;
    await fs.writeAsStringAsync(this.filePath, JSON.stringify(obj));
  }
}
