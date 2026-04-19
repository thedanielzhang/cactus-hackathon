/**
 * WS-10 unit — `update_local_todo` pure logic.
 *
 * Coverage matches `test-plan-design-ws-10.md` §"Unit tests" §1:
 *   - empty store → add new
 *   - existing item → status update with previous_status
 *   - unknown status values → invalid_status
 *   - empty / whitespace item → invalid_item
 *   - idempotent
 *   - concurrent updates on different items
 *
 * Tests run against `InMemoryStore` (JSON round-trip) so any
 * non-serializable value the tool tries to persist surfaces here, not
 * in production against `expo-file-system`/`idb-keyval`.
 */

import { describe, expect, it } from "vitest";
import {
  ToolResultPayload,
  type ToolResultPayload as ToolResultPayloadT,
} from "@cactus/api-types";

import { localTools, getTodos, type Todo } from "../tools.js";
import { InMemoryStore, makeTestCtx } from "../test-utils.js";

const tool = localTools.update_local_todo;

describe("WS-10 unit — update_local_todo", () => {
  it("empty store → adds a new todo, returns ok with previous_status: null", async () => {
    const store = new InMemoryStore();
    const ctx = makeTestCtx({ store, stagingId: "st-1" });

    const res: ToolResultPayloadT = await tool.execute(ctx, {
      item: "buy salmon",
      status: "done",
    });

    // Round-trips through WS-00 schema (regression hook 1).
    expect(() => ToolResultPayload.parse(res)).not.toThrow();

    expect(res.status).toBe("ok");
    expect(res.staging_id).toBe("st-1");
    expect(res.result).toEqual({
      item: "buy salmon",
      status: "done",
      previous_status: null,
    });
    expect(typeof res.summary).toBe("string");
    expect(res.summary.length).toBeGreaterThan(0);

    const todos = await getTodos(store);
    expect(todos).toEqual([{ item: "buy salmon", status: "done" }]);
  });

  it("existing item → updates status, returns previous_status", async () => {
    const store = new InMemoryStore();
    const ctx = makeTestCtx({ store });
    await tool.execute(ctx, { item: "buy salmon", status: "pending" });

    const res = await tool.execute(ctx, {
      item: "buy salmon",
      status: "done",
    });

    expect(res.status).toBe("ok");
    expect((res.result as { previous_status: string | null }).previous_status).toBe(
      "pending",
    );
    const todos = await getTodos(store);
    expect(todos).toEqual([{ item: "buy salmon", status: "done" }]);
    // No duplicate entry.
    expect(todos.length).toBe(1);
  });

  it("rejects unknown status values with invalid_status", async () => {
    const store = new InMemoryStore();
    const ctx = makeTestCtx({ store });

    const res = await tool.execute(ctx, {
      item: "x",
      status: "maybe",
    } as unknown as { item: string; status: "pending" });

    expect(res.status).toBe("error");
    expect((res.result as { code: string }).code).toBe("invalid_status");
  });

  it("rejects empty item with invalid_item", async () => {
    const store = new InMemoryStore();
    const ctx = makeTestCtx({ store });

    const res = await tool.execute(ctx, { item: "", status: "done" });
    expect(res.status).toBe("error");
    expect((res.result as { code: string }).code).toBe("invalid_item");
  });

  it("rejects whitespace-only item with invalid_item", async () => {
    const store = new InMemoryStore();
    const ctx = makeTestCtx({ store });

    const res = await tool.execute(ctx, { item: "   ", status: "done" });
    expect(res.status).toBe("error");
    expect((res.result as { code: string }).code).toBe("invalid_item");
  });

  it("is idempotent — second identical call leaves state byte-identical", async () => {
    const store = new InMemoryStore();
    const ctx = makeTestCtx({ store });
    await tool.execute(ctx, { item: "x", status: "done" });
    const after1 = JSON.stringify(await getTodos(store));
    await tool.execute(ctx, { item: "x", status: "done" });
    const after2 = JSON.stringify(await getTodos(store));
    expect(after2).toBe(after1);
  });

  it("returns no-store error when ExecCtx has no store", async () => {
    const ctx = makeTestCtx({ store: undefined });
    const res = await tool.execute(ctx, { item: "x", status: "done" });
    expect(res.status).toBe("error");
    expect((res.result as { code: string }).code).toBe("no_store");
  });

  it("concurrent updates on different items both land", async () => {
    // JS event loop is single-threaded so these sequence; the test
    // verifies the execute body doesn't blow away unrelated entries.
    const store = new InMemoryStore();
    const ctx = makeTestCtx({ store });
    await Promise.all([
      tool.execute(ctx, { item: "a", status: "done" }),
      tool.execute(ctx, { item: "b", status: "done" }),
    ]);
    const todos = await getTodos(store);
    const items = todos.map((t: Todo) => t.item).sort();
    expect(items).toEqual(["a", "b"]);
  });
});
