/**
 * Smoke test for `@cactus/dispatcher/test-utils`.
 *
 * Exercises the mock-contract surface only — proves that:
 *   1. `createMockDispatcher()` builds a working mock with the empty
 *      default state.
 *   2. Consumer-supplied `initialState` lands on the snapshot.
 *   3. `subscribe` fires on `__setState`.
 *   4. `MockToolExecutor` dispatches to registered handlers and throws
 *      for unknown tools.
 *   5. `MemoryLocalStore` round-trips.
 *
 * Real dispatch/dedup/commit-idempotency tests land in Phase 1.2 per
 * `test-plan-design-ws-09.md` §U1–U5.
 */

import { describe, expect, it, vi } from "vitest";
import type { ToolStagedPayload } from "@cactus/api-types/events";
import {
  createMockDispatcher,
  emptyDispatcherState,
  MemoryLocalStore,
  MockToolExecutor,
} from "./test-utils.js";
import type { ExecCtx } from "./types.js";

const SAMPLE_STAGED: ToolStagedPayload = {
  kind: "tool_staged",
  staging_id: "abc123def456",
  tool: "check_local_inventory",
  args: { item: "salmon" },
  rationale: "user asked about salmon stock",
  tool_kind: "local",
};

describe("createMockDispatcher", () => {
  it("defaults to the empty dispatcher state", () => {
    const d = createMockDispatcher();
    expect(d.getSnapshot()).toEqual(emptyDispatcherState);
  });

  it("applies initialState to the snapshot", () => {
    const d = createMockDispatcher({ staged: [SAMPLE_STAGED] });
    const snap = d.getSnapshot();
    expect(snap.staged).toHaveLength(1);
    expect(snap.staged[0]).toBe(SAMPLE_STAGED);
    // Untouched fields keep empty defaults.
    expect(snap.utterances).toEqual([]);
    expect(snap.topic).toBeNull();
  });

  it("notifies subscribers on __setState", () => {
    const d = createMockDispatcher();
    const listener = vi.fn();
    const unsubscribe = d.subscribe(listener);
    d.__setState({ staged: [SAMPLE_STAGED] });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(d.getSnapshot().staged).toHaveLength(1);
    unsubscribe();
    d.__setState({ staged: [] });
    expect(listener).toHaveBeenCalledTimes(1); // no further calls after unsubscribe
  });

  it("getStagedForTopic returns currently-staged entries (Phase 1.1 semantics)", () => {
    const d = createMockDispatcher({ staged: [SAMPLE_STAGED] });
    const got = d.getStagedForTopic("topic_1");
    expect(got).toHaveLength(1);
    expect(got[0].staging_id).toBe("abc123def456");
  });
});

describe("MockToolExecutor", () => {
  it("dispatches to a registered handler", async () => {
    const ctx: ExecCtx = {
      callId: "call_test",
      topicId: "topic_1",
      stagingId: "abc123def456",
    };
    const exec = new MockToolExecutor({
      check_local_inventory: async () => ({
        kind: "tool_result",
        staging_id: "abc123def456",
        status: "ok",
        result: { qty: 25, unit: "lbs" },
        summary: "25 lbs in stock",
      }),
    });
    const result = await exec.execute(
      "check_local_inventory",
      { item: "salmon" },
      ctx,
    );
    expect(result.status).toBe("ok");
    expect(result.summary).toBe("25 lbs in stock");
  });

  it("throws for unknown tools", async () => {
    const exec = new MockToolExecutor({});
    const ctx: ExecCtx = {
      callId: "call_test",
      topicId: null,
      stagingId: "deadbeef",
    };
    await expect(
      exec.execute("no_such_tool", {}, ctx),
    ).rejects.toThrow(/no handler registered/);
  });
});

describe("MemoryLocalStore", () => {
  it("round-trips set -> get", async () => {
    const store = new MemoryLocalStore();
    await store.set("todos", [{ item: "salmon", status: "open" }]);
    const got = await store.get<Array<{ item: string; status: string }>>("todos");
    expect(got).toEqual([{ item: "salmon", status: "open" }]);
  });

  it("returns undefined for missing keys", async () => {
    const store = new MemoryLocalStore();
    const got = await store.get("missing");
    expect(got).toBeUndefined();
  });
});
