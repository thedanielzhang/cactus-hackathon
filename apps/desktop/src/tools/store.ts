/**
 * WS-10 — Desktop `LocalStore` (idb-keyval-backed).
 *
 * Implements the `LocalStore` interface from `@cactus/dispatcher` (WS-09)
 * via a per-DB-name `idb-keyval` Store. Browser IndexedDB persists across
 * tab reloads, satisfying the "simulated restart" acceptance criterion
 * naturally — a fresh `IdbKeyvalStore("ws10-state")` after a reload
 * sees the same data the previous instance wrote.
 *
 * The idb-keyval import is dynamic / late-bound:
 *   - Allows this module to load in node-based test environments
 *     without `idb-keyval` (or fake-indexeddb) installed.
 *   - In autonomous tests the `InMemoryFsStore` from
 *     `@cactus/local-tools/test-utils` is used instead — see
 *     `test-plan-design-ws-10.md` §"Autonomy notes" for rationale.
 *
 * TODO(Phase 1.2 followup): once `apps/desktop/package.json` is
 * Next-initialized, add `idb-keyval` to its deps.
 */

import type { LocalStore } from "@cactus/dispatcher";

export type { LocalStore };

interface IdbKeyvalModule {
  createStore(dbName: string, storeName: string): unknown;
  get<T>(key: IDBValidKey, store?: unknown): Promise<T | undefined>;
  set(key: IDBValidKey, value: unknown, store?: unknown): Promise<void>;
}

let cached: IdbKeyvalModule | null = null;
async function loadIdbKeyval(): Promise<IdbKeyvalModule> {
  if (cached) return cached;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mod = (await import("idb-keyval" as any)) as unknown as IdbKeyvalModule;
  cached = mod;
  return mod;
}

export class IdbKeyvalStore implements LocalStore {
  private readonly dbName: string;
  private storeHandle: unknown | null = null;

  constructor(dbName: string = "cactus-local-tools") {
    this.dbName = dbName;
  }

  private async ensureStore(): Promise<{ mod: IdbKeyvalModule; store: unknown }> {
    const mod = await loadIdbKeyval();
    if (!this.storeHandle) {
      this.storeHandle = mod.createStore(this.dbName, "kv");
    }
    return { mod, store: this.storeHandle };
  }

  async get<T>(key: string): Promise<T | undefined> {
    const { mod, store } = await this.ensureStore();
    return mod.get<T>(key, store);
  }

  async set<T>(key: string, value: T): Promise<void> {
    const { mod, store } = await this.ensureStore();
    await mod.set(key, value, store);
  }
}
