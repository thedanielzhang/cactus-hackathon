/**
 * WS-10 contract — LocalToolExecutor satisfies WS-09's ToolExecutor.
 *
 * Three properties pinned (test-plan-design-ws-10.md §"Contract tests" §4):
 *   - `LocalToolExecutor implements ToolExecutor` (compile-time — type
 *     annotation in the executor source). If WS-09's `ToolExecutor`
 *     drifts, the source no longer compiles. This test is the runtime
 *     companion that fails in CI as a backup.
 *   - Known-tool execute round-trips through `ToolResultPayload`.
 *   - Unknown-tool returns `status: "error", result.code: "unknown_tool"`
 *     (no throw — error surface is the payload).
 *   - Throwing-tool is caught and surfaced as `result.code: "execute_threw"`.
 */

import { describe, expect, it } from "vitest";
import type { ToolExecutor } from "@cactus/dispatcher";
import { ToolResultPayload } from "@cactus/api-types";

import { LocalToolExecutor } from "../executor.js";
import { localTools, type LocalTool } from "../tools.js";
import { InMemoryStore, makeTestCtx } from "../test-utils.js";

describe("WS-10 contract — LocalToolExecutor (WS-09 ToolExecutor consumer)", () => {
  it("type-implements ToolExecutor", () => {
    // Reaching for the structural type here proves the implementation
    // satisfies the WS-09 interface at compile time AND at runtime
    // (typeof execute === 'function').
    const executor: ToolExecutor = new LocalToolExecutor(localTools, {
      store: new InMemoryStore(),
    });
    expect(typeof executor.execute).toBe("function");
  });

  it("known-tool execute returns a parseable ToolResultPayload", async () => {
    const executor = new LocalToolExecutor(localTools, { store: new InMemoryStore() });
    const ctx = makeTestCtx({ stagingId: "st-known" });
    const res = await executor.execute(
      "update_local_todo",
      { item: "x", status: "done" },
      ctx,
    );
    expect(() => ToolResultPayload.parse(res)).not.toThrow();
    expect(res.status).toBe("ok");
    expect(res.staging_id).toBe("st-known");
  });

  it("unknown-tool returns error payload (does not throw)", async () => {
    const executor = new LocalToolExecutor(localTools, { store: new InMemoryStore() });
    const ctx = makeTestCtx({ stagingId: "st-unknown" });
    const res = await executor.execute("nonexistent_tool", {}, ctx);
    expect(() => ToolResultPayload.parse(res)).not.toThrow();
    expect(res.status).toBe("error");
    expect((res.result as { code: string }).code).toBe("unknown_tool");
    expect(res.staging_id).toBe("st-unknown");
  });

  it("throwing-tool is caught and surfaced as execute_threw", async () => {
    const throwingTool: LocalTool = {
      name: "boom",
      kind: "local",
      default_description: "Throws unconditionally — for negative-path tests.",
      args_schema: { safeParse: () => ({ success: true }) },
      execute: async () => {
        throw new Error("kaboom");
      },
    };
    const executor = new LocalToolExecutor(
      { ...localTools, boom: throwingTool },
      { store: new InMemoryStore() },
    );
    const ctx = makeTestCtx({ stagingId: "st-boom" });
    const res = await executor.execute("boom", {}, ctx);
    expect(() => ToolResultPayload.parse(res)).not.toThrow();
    expect(res.status).toBe("error");
    expect((res.result as { code: string; message: string }).code).toBe(
      "execute_threw",
    );
    expect((res.result as { message: string }).message).toContain("kaboom");
  });

  it("uses ctx.store when supplied; falls back to options.store otherwise", async () => {
    const ctxStore = new InMemoryStore();
    const fallbackStore = new InMemoryStore();
    const executor = new LocalToolExecutor(localTools, { store: fallbackStore });

    // ctx-supplied store wins
    await executor.execute(
      "update_local_todo",
      { item: "from-ctx", status: "done" },
      makeTestCtx({ store: ctxStore }),
    );
    const ctxState = await ctxStore.get<{ todos: Array<{ item: string }> }>(
      "@cactus/local-tools/state",
    );
    expect(ctxState?.todos.map((t) => t.item)).toContain("from-ctx");

    // No ctx store → falls back to options.store
    await executor.execute(
      "update_local_todo",
      { item: "from-fallback", status: "done" },
      makeTestCtx({ store: undefined }),
    );
    const fbState = await fallbackStore.get<{ todos: Array<{ item: string }> }>(
      "@cactus/local-tools/state",
    );
    expect(fbState?.todos.map((t) => t.item)).toContain("from-fallback");
  });
});
