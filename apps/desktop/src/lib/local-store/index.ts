/**
 * `IdbKeyvalLocalStore` — desktop implementation of WS-09's
 * `LocalStore` interface, backed by `idb-keyval` (browser
 * IndexedDB). The mirror of `apps/mobile/src/tools/store.ts`'s
 * `expo-file-system` adapter.
 *
 * Used by the WS-15 in-call screen for `update_local_todo` persistence
 * (test-plan §I-5 + §A-CP3 assertion 3+4).
 *
 * Outside the browser (SSR, jsdom in unit tests, Node), `idb-keyval`'s
 * default Store throws on construction because `indexedDB` is undefined.
 * We lazy-initialize the underlying store on first use AND fall back to
 * an in-memory map when `indexedDB` is missing -> tests on jsdom use the
 * memory path; Playwright tests on Chromium use the real IndexedDB path.
 */

import type { LocalStore } from "@cactus/dispatcher";
import { createStore, get as idbGet, set as idbSet } from "idb-keyval";

type IdbKeyvalStoreHandle = ReturnType<typeof createStore>;

function hasIndexedDb(): boolean {
  return (
    typeof globalThis !== "undefined" &&
    typeof (globalThis as { indexedDB?: unknown }).indexedDB !== "undefined"
  );
}

export class IdbKeyvalLocalStore implements LocalStore {
  private memoryFallback: Map<string, unknown> = new Map();
  private storeHandle: IdbKeyvalStoreHandle | null = null;
  private readonly dbName: string;
  private readonly storeName: string;

  constructor(
    opts: { dbName?: string; storeName?: string } = {},
  ) {
    this.dbName = opts.dbName ?? "cactus-local-tools";
    this.storeName = opts.storeName ?? "kv";
  }

  private getStoreHandle(): IdbKeyvalStoreHandle | null {
    if (!hasIndexedDb()) return null;
    if (this.storeHandle) return this.storeHandle;
    this.storeHandle = createStore(this.dbName, this.storeName);
    return this.storeHandle;
  }

  async get<T>(key: string): Promise<T | undefined> {
    const handle = this.getStoreHandle();
    if (!handle) return this.memoryFallback.get(key) as T | undefined;
    return (await idbGet(key, handle)) as T | undefined;
  }

  async set<T>(key: string, value: T): Promise<void> {
    const handle = this.getStoreHandle();
    if (!handle) {
      this.memoryFallback.set(key, value);
      return;
    }
    await idbSet(key, value, handle);
  }
}
