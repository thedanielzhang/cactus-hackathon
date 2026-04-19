/**
 * WS-10 unit — `InMemoryStore` adapter contract.
 *
 * The in-memory adapter is the test double every other unit/integration
 * test uses. We pin its semantics here:
 *   - `set` then `get` returns deep-equal value.
 *   - `get` on missing key returns `undefined` (not null, not throw).
 *   - JSON-serialization boundary: non-JSON values throw on `set`.
 *   - Two independent instances do NOT share state.
 *
 * The third item is the load-bearing one — `expo-file-system` and
 * `idb-keyval` are both effectively JSON-only for our shapes; the
 * in-memory adapter forces tests to surface a Date/Map/Set/BigInt leak
 * BEFORE production hits the real backend (regression hook 4 in
 * test-plan-design-ws-10.md §"Regression hooks").
 */

import { describe, expect, it } from "vitest";
import { InMemoryStore } from "../test-utils.js";

describe("WS-10 unit — InMemoryStore adapter contract", () => {
  it("set then get returns deep-equal primitive", async () => {
    const s = new InMemoryStore();
    await s.set("k", 42);
    expect(await s.get<number>("k")).toBe(42);
  });

  it("set then get returns deep-equal nested object", async () => {
    const s = new InMemoryStore();
    const value = { a: 1, b: { c: [1, 2, 3], d: "x" } };
    await s.set("k", value);
    expect(await s.get("k")).toEqual(value);
  });

  it("set then get returns deep-equal array", async () => {
    const s = new InMemoryStore();
    const value = [1, "two", { three: 3 }, null];
    await s.set("k", value);
    expect(await s.get("k")).toEqual(value);
  });

  it("get on missing key returns undefined", async () => {
    const s = new InMemoryStore();
    expect(await s.get("never-set")).toBeUndefined();
  });

  it("rejects non-JSON-serializable values on set (BigInt)", async () => {
    const s = new InMemoryStore();
    await expect(s.set("k", { v: 1n })).rejects.toBeDefined();
  });

  it("rejects circular refs on set", async () => {
    const s = new InMemoryStore();
    type Node = { x?: unknown };
    const obj: Node = {};
    obj.x = obj;
    await expect(s.set("k", obj)).rejects.toBeDefined();
  });

  it("two instances do not share state", async () => {
    const a = new InMemoryStore();
    const b = new InMemoryStore();
    await a.set("k", "from-a");
    expect(await b.get("k")).toBeUndefined();
  });

  it("Date round-trip degrades to ISO string (matches real backend behavior)", async () => {
    // This pins the JSON boundary: a Date written round-trips as a
    // string, NOT a Date. Tools must not store raw Date objects.
    const s = new InMemoryStore();
    const d = new Date("2026-04-19T00:00:00Z");
    await s.set("k", { ts: d });
    const read = await s.get<{ ts: string }>("k");
    expect(typeof read?.ts).toBe("string");
    expect(read?.ts).toBe(d.toISOString());
  });
});
