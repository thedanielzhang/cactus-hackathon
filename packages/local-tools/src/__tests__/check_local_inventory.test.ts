/**
 * WS-10 unit — `check_local_inventory` pure logic.
 *
 * Coverage matches `test-plan-design-ws-10.md` §"Unit tests" §2:
 *   - empty store → zero inventory, in_stock: false
 *   - item present
 *   - case-insensitive lookup
 *   - invalid item arg
 *   - read-only (no mutation)
 */

import { describe, expect, it } from "vitest";
import { ToolResultPayload } from "@cactus/api-types";

import { localTools, seedInventory, readState } from "../tools.js";
import { InMemoryStore, makeTestCtx } from "../test-utils.js";

const tool = localTools.check_local_inventory;

describe("WS-10 unit — check_local_inventory", () => {
  it("empty store → returns zero, in_stock: false", async () => {
    const store = new InMemoryStore();
    const ctx = makeTestCtx({ store, stagingId: "st-2" });

    const res = await tool.execute(ctx, { item: "salmon" });

    expect(() => ToolResultPayload.parse(res)).not.toThrow();
    expect(res.status).toBe("ok");
    expect(res.staging_id).toBe("st-2");
    expect(res.result).toEqual({
      item: "salmon",
      quantity: 0,
      unit: null,
      in_stock: false,
    });
    expect(res.summary.toLowerCase()).toMatch(/0|not in stock/);
  });

  it("item present → returns quantity + unit + in_stock", async () => {
    const store = new InMemoryStore();
    await seedInventory(store, { salmon: { quantity: 25, unit: "lbs" } });
    const ctx = makeTestCtx({ store });

    const res = await tool.execute(ctx, { item: "salmon" });

    expect(res.status).toBe("ok");
    const r = res.result as {
      item: string;
      quantity: number;
      unit: string | null;
      in_stock: boolean;
    };
    expect(r.quantity).toBe(25);
    expect(r.unit).toBe("lbs");
    expect(r.in_stock).toBe(true);
    expect(res.summary).toContain("25");
    expect(res.summary).toContain("lbs");
  });

  it("case-insensitive lookup (display case preserved in seed → summary)", async () => {
    const store = new InMemoryStore();
    await seedInventory(store, { Salmon: { quantity: 25, unit: "lbs" } });
    const ctx = makeTestCtx({ store });

    const res = await tool.execute(ctx, { item: "salmon" });
    expect(res.status).toBe("ok");
    expect((res.result as { quantity: number }).quantity).toBe(25);
    // Summary uses the seeded display case.
    expect(res.summary).toContain("Salmon");
  });

  it("rejects empty item with invalid_item", async () => {
    const store = new InMemoryStore();
    const ctx = makeTestCtx({ store });
    const res = await tool.execute(ctx, { item: "" });
    expect(res.status).toBe("error");
    expect((res.result as { code: string }).code).toBe("invalid_item");
  });

  it("does not mutate store on read", async () => {
    const store = new InMemoryStore();
    await seedInventory(store, { salmon: { quantity: 25, unit: "lbs" } });
    const before = JSON.stringify(await readState(store));
    const ctx = makeTestCtx({ store });
    await tool.execute(ctx, { item: "salmon" });
    const after = JSON.stringify(await readState(store));
    expect(after).toBe(before);
  });
});
