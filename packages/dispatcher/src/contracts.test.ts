/**
 * C1+C2 — Surface contract: assert the public exports and runtime shapes
 * pinned by `workstreams.md` §WS-09 + `test-plan-design-ws-09.md` §C1/C2.
 *
 * Type-level assertions are co-located via `expectTypeOf`.
 */

import { describe, expect, it, expectTypeOf } from "vitest";
import * as Public from "./index.js";
import type {
  Dispatcher as DispatcherType,
  DispatcherState,
  ExecCtx,
  LocalStore,
  ToolExecutor,
} from "./index.js";
import type {
  ToolCommittedPayload,
  ToolDiscardedPayload,
  ToolResultPayload,
  ToolStagedPayload,
  TopicChangedPayload,
  UtterancePayload,
} from "@cactus/api-types/events";
import { MockToolExecutor } from "./test-utils.js";

describe("C2 — pinned barrel exports present", () => {
  it("exports the surface names", () => {
    expect(Public.Dispatcher).toBeTypeOf("function"); // class
    expect(Public.useDispatcherState).toBeTypeOf("function");
    expect(Public.EMPTY_DISPATCHER_STATE).toBeDefined();
    expect(Public.registerDispatcher).toBeTypeOf("function");
  });
});

describe("C1 — DispatcherState shape", () => {
  it("matches workstreams.md §WS-09 structurally", () => {
    expectTypeOf<DispatcherState>().toEqualTypeOf<{
      utterances: UtterancePayload[];
      topic: TopicChangedPayload | null;
      staged: ToolStagedPayload[];
      committed: Array<ToolCommittedPayload & { result?: ToolResultPayload }>;
      discarded: ToolDiscardedPayload[];
    }>();
  });

  it("ExecCtx carries the four expected fields", () => {
    expectTypeOf<ExecCtx>().toMatchTypeOf<{
      callId: string;
      topicId: string | null;
      stagingId: string;
      store?: LocalStore;
    }>();
  });

  it("ToolExecutor.execute signature matches", () => {
    expectTypeOf<ToolExecutor["execute"]>().parameters.toEqualTypeOf<
      [string, unknown, ExecCtx]
    >();
    expectTypeOf<
      ReturnType<ToolExecutor["execute"]>
    >().resolves.toEqualTypeOf<ToolResultPayload>();
  });

  it("LocalStore is async get/set", () => {
    expectTypeOf<LocalStore["get"]>().returns.resolves.toBeUnknown;
    expectTypeOf<LocalStore["set"]>().parameters.toMatchTypeOf<
      [string, unknown]
    >();
  });
});

describe("C1 — Dispatcher runtime surface", () => {
  it("exposes the four public methods", () => {
    const d = new Public.Dispatcher({
      callId: "call_test",
      executor: new MockToolExecutor({}),
    });
    const _typed: DispatcherType = d;
    expect(typeof d.getSnapshot).toBe("function");
    expect(typeof d.subscribe).toBe("function");
    expect(typeof d.getStagedForTopic).toBe("function");
    expect(typeof d.apply).toBe("function");
  });

  it("getSnapshot returns the empty state on a fresh instance", () => {
    const d = new Public.Dispatcher({
      callId: "call_test",
      executor: new MockToolExecutor({}),
    });
    expect(d.getSnapshot()).toEqual(Public.EMPTY_DISPATCHER_STATE);
  });
});
