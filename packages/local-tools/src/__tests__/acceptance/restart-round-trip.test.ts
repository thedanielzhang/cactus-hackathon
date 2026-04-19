/**
 * WS-10 acceptance — simulated-restart round-trip.
 *
 * Pinned by `workstreams.md` §WS-10:
 *   `localTools.update_local_todo.execute({item:"salmon", status:"done"})`
 *   then a new `LocalStore` instance reads the same value (simulated
 *   restart). Unit test, no device.
 *
 * Implementation: `InMemoryFsStore(id)` shares its backing map across
 * instances constructed with the same id. Two `new InMemoryFsStore("acc-test")`
 * calls = same persistent storage; the first writes via the tool,
 * the second reads via `getTodos`. This mirrors the iOS production
 * behavior (file-on-disk persists across app restarts) and the
 * desktop production behavior (IndexedDB persists across tab reloads)
 * without requiring `expo-file-system` or `idb-keyval` in CI — see
 * `test-plan-design-ws-10.md` §"Autonomy notes" (Option A chosen).
 *
 * The acceptance test ALSO confirms the parallel `check_local_inventory`
 * read path survives a "restart" by seeding inventory in session 1 and
 * reading it via the tool in session 2.
 */

import { afterEach, describe, expect, it } from "vitest";
import { ToolResultPayload } from "@cactus/api-types";

import { localTools, getTodos, seedInventory } from "../../tools.js";
import {
  InMemoryFsStore,
  clearInMemoryFs,
  makeTestCtx,
} from "../../test-utils.js";

describe("WS-10 acceptance — simulated-restart round-trip", () => {
  afterEach(() => {
    clearInMemoryFs();
  });

  it("update_local_todo writes survive a fresh LocalStore instance", async () => {
    // Session 1: write
    const store1 = new InMemoryFsStore("acc-todo");
    const ctx1 = makeTestCtx({ store: store1, stagingId: "acc-st-1" });
    const res1 = await localTools.update_local_todo.execute(ctx1, {
      item: "salmon",
      status: "done",
    });
    expect(() => ToolResultPayload.parse(res1)).not.toThrow();
    expect(res1.status).toBe("ok");

    // Session 2: simulated restart — new instance, same backing.
    const store2 = new InMemoryFsStore("acc-todo");
    const todos = await getTodos(store2);
    expect(todos).toContainEqual({ item: "salmon", status: "done" });
  });

  it("check_local_inventory sees inventory seeded in a previous session", async () => {
    // Session 1: seed
    const store1 = new InMemoryFsStore("acc-inv");
    await seedInventory(store1, { salmon: { quantity: 25, unit: "lbs" } });

    // Session 2: read via the tool
    const store2 = new InMemoryFsStore("acc-inv");
    const ctx = makeTestCtx({ store: store2, stagingId: "acc-st-2" });
    const res = await localTools.check_local_inventory.execute(ctx, {
      item: "salmon",
    });
    expect(res.status).toBe("ok");
    expect((res.result as { quantity: number }).quantity).toBe(25);
    expect((res.result as { in_stock: boolean }).in_stock).toBe(true);
  });

  it("two unrelated 'devices' do not share state (isolation by id)", async () => {
    const alice = new InMemoryFsStore("acc-alice");
    const bob = new InMemoryFsStore("acc-bob");

    await localTools.update_local_todo.execute(
      makeTestCtx({ store: alice }),
      { item: "alice's todo", status: "done" },
    );

    const bobTodos = await getTodos(bob);
    expect(bobTodos).toEqual([]);
  });
});
