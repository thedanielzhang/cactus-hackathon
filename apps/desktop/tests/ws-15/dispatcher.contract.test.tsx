/**
 * WS-15 §C-4 — DispatcherState + useDispatcherState contract.
 *
 * Type-level + runtime tripwires that fire if WS-09 changes the
 * exported names or shape. The expectation is that any rename of
 * `DispatcherState.staged` or removal of `useDispatcherState` breaks
 * `tsc --noEmit` AND this file's runtime checks loudly.
 */

import { describe, expect, expectTypeOf, it } from "vitest";
import { renderHook } from "@testing-library/react";
import {
  EMPTY_DISPATCHER_STATE,
  useDispatcherState,
  type DispatcherState,
} from "@cactus/dispatcher";
import {
  createMockDispatcher,
  emptyDispatcherState,
} from "@cactus/dispatcher/test-utils";
import type {
  ToolCommittedPayload,
  ToolDiscardedPayload,
  ToolResultPayload,
  ToolStagedPayload,
  TopicChangedPayload,
  UtterancePayload,
} from "@cactus/api-types";

describe("WS-09 dispatcher contract (C-4)", () => {
  it("DispatcherState has the five canonical fields", () => {
    const s: DispatcherState = emptyDispatcherState;
    expect(Object.keys(s).sort()).toEqual(
      ["committed", "discarded", "staged", "topic", "utterances"],
    );
  });

  it("DispatcherState fields are typed against api-types payload types", () => {
    expectTypeOf<DispatcherState["utterances"]>().toEqualTypeOf<UtterancePayload[]>();
    expectTypeOf<DispatcherState["topic"]>().toEqualTypeOf<TopicChangedPayload | null>();
    expectTypeOf<DispatcherState["staged"]>().toEqualTypeOf<ToolStagedPayload[]>();
    expectTypeOf<DispatcherState["discarded"]>().toEqualTypeOf<ToolDiscardedPayload[]>();
    expectTypeOf<DispatcherState["committed"]>().toEqualTypeOf<
      Array<ToolCommittedPayload & { result?: ToolResultPayload }>
    >();
  });

  it("useDispatcherState(callId) returns DispatcherState", () => {
    const { result } = renderHook(() => useDispatcherState("test-call"));
    // Phase 1.1 stub: returns EMPTY_DISPATCHER_STATE every render.
    expect(result.current).toBe(EMPTY_DISPATCHER_STATE);
    expect(result.current).toEqual(emptyDispatcherState);
  });

  it("createMockDispatcher returns a subscribable handle the components consume", () => {
    const mock = createMockDispatcher({});
    expect(typeof mock.getSnapshot).toBe("function");
    expect(typeof mock.subscribe).toBe("function");
    expect(typeof mock.getStagedForTopic).toBe("function");
    let calls = 0;
    const unsub = mock.subscribe(() => {
      calls += 1;
    });
    mock.__setState({});
    expect(calls).toBe(1);
    unsub();
    mock.__setState({});
    expect(calls).toBe(1);
  });
});
