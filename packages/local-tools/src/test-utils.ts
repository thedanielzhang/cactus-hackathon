/**
 * WS-10 — test utilities. Two `LocalStore` implementations used across
 * unit, contract, integration, and acceptance tests:
 *
 *   - `InMemoryStore`        — fresh per instance; JSON-roundtrips on
 *                              every `set`/`get` so tests fail fast on
 *                              non-JSON-serializable values (Date, Map,
 *                              Set, BigInt). Required by hook 4 in
 *                              test-plan-design-ws-10.md §"Regression
 *                              hooks".
 *   - `InMemoryFsStore(id)`  — module-scoped backing map keyed by `id`.
 *                              Two `new InMemoryFsStore("same")` instances
 *                              share state. This simulates a process
 *                              restart for the acceptance test without
 *                              touching the filesystem or expo-file-system.
 *
 * Both implement `LocalStore` from `@cactus/dispatcher`. Neither has any
 * native deps — runs under plain Node.
 */

import type { LocalStore } from "@cactus/dispatcher";

/**
 * Per-instance in-memory store. Each `new InMemoryStore()` is fresh.
 * `set` JSON-encodes the value into a string slot; `get` JSON-decodes
 * on read. This forces tests to surface bugs that would only manifest
 * in production against `expo-file-system` (file blob) or `idb-keyval`
 * (structured-clone-but-effectively-JSON-for-our-shapes).
 */
export class InMemoryStore implements LocalStore {
  private data = new Map<string, string>();

  async get<T>(key: string): Promise<T | undefined> {
    const v = this.data.get(key);
    if (v === undefined) return undefined;
    return JSON.parse(v) as T;
  }

  async set<T>(key: string, value: T): Promise<void> {
    // Will throw on circular refs or non-JSON values — exactly what we
    // want unit tests to catch before a tool ships against a real backend.
    this.data.set(key, JSON.stringify(value));
  }
}

/**
 * Module-scoped backing storage keyed by string id. Two stores
 * constructed with the same id share the same underlying map.
 *
 * The `WeakRef`-free, intentional-leak design: state survives instance
 * GC, which is the whole point of "simulated restart". Tests should
 * choose unique ids per test to avoid cross-test bleed; the
 * `clearInMemoryFs` helper resets the world.
 */
const fsBacking = new Map<string, Map<string, string>>();

/** Wipe ALL persisted-fs state (for `beforeEach`/`afterEach`). */
export function clearInMemoryFs(): void {
  fsBacking.clear();
}

export class InMemoryFsStore implements LocalStore {
  private data: Map<string, string>;

  constructor(public readonly id: string) {
    let bucket = fsBacking.get(id);
    if (!bucket) {
      bucket = new Map<string, string>();
      fsBacking.set(id, bucket);
    }
    this.data = bucket;
  }

  async get<T>(key: string): Promise<T | undefined> {
    const v = this.data.get(key);
    if (v === undefined) return undefined;
    return JSON.parse(v) as T;
  }

  async set<T>(key: string, value: T): Promise<void> {
    this.data.set(key, JSON.stringify(value));
  }
}

/**
 * Build an `ExecCtx` for tests that don't care about real call/topic ids.
 * `stagingId` is required for the result envelope to round-trip.
 */
export function makeTestCtx(
  overrides: Partial<{
    callId: string;
    topicId: string | null;
    stagingId: string;
    store: LocalStore;
  }> = {},
): import("@cactus/dispatcher").ExecCtx {
  return {
    callId: overrides.callId ?? "test-call",
    topicId: overrides.topicId ?? null,
    stagingId: overrides.stagingId ?? "test-staging-id",
    store: overrides.store,
  };
}
