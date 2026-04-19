/**
 * U4 — `getStagedForTopic(topicId)` for WS-08.
 * test-plan-design-ws-09.md §U4.
 */

import { describe, expect, it } from "vitest";
import type {
  EventEnvelope,
  ToolStagedPayload,
  TopicChangedPayload,
} from "@cactus/api-types/events";
import { Dispatcher } from "./dispatcher.js";
import { MockToolExecutor } from "./test-utils.js";

const NOW = "2026-04-19T12:00:00.000Z";

function topicChanged(topicId: string, seq: number): EventEnvelope {
  const payload: TopicChangedPayload = {
    kind: "topic_changed",
    topic_id: topicId,
    label: topicId,
    prev_topic_id: null,
    confidence: 0.9,
  };
  return {
    event_id: `tc-${topicId}`,
    call_id: "call_u4",
    kind: "topic_changed",
    subject: "topic_changed",
    schema_version: "1",
    seq,
    ts: NOW,
    correlation_id: null,
    causation_id: null,
    payload,
  };
}

function toolStaged(
  staging_id: string,
  seq: number,
  args: Record<string, unknown>,
  tool = "check_local_inventory",
): EventEnvelope {
  const payload: ToolStagedPayload = {
    kind: "tool_staged",
    staging_id,
    tool,
    args,
    rationale: "test",
    tool_kind: "local",
  };
  return {
    event_id: `ts-${staging_id}`,
    call_id: "call_u4",
    kind: "tool_staged",
    subject: "tool_staged",
    schema_version: "1",
    seq,
    ts: NOW,
    correlation_id: null,
    causation_id: null,
    payload,
  };
}

function freshDispatcher() {
  return new Dispatcher({
    callId: "call_u4",
    executor: new MockToolExecutor({
      check_local_inventory: () => new Promise(() => {}),
    }),
  });
}

describe("U4 getStagedForTopic", () => {
  it("returns staged entries scoped to the requested topic in insertion order", () => {
    const d = freshDispatcher();
    d.apply(topicChanged("t1", 1));
    d.apply(toolStaged("aaaaaaaaaaaa", 2, { item: "salmon" }));
    d.apply(toolStaged("bbbbbbbbbbbb", 3, { item: "tuna" }));
    d.apply(toolStaged("cccccccccccc", 4, { item: "cod" }));
    d.apply(topicChanged("t2", 5));
    d.apply(toolStaged("dddddddddddd", 6, { item: "salmon" }));
    d.apply(toolStaged("eeeeeeeeeeee", 7, { item: "tuna" }));

    expect(d.getStagedForTopic("t1").map((s) => s.staging_id)).toEqual([
      "aaaaaaaaaaaa",
      "bbbbbbbbbbbb",
      "cccccccccccc",
    ]);
    expect(d.getStagedForTopic("t2").map((s) => s.staging_id)).toEqual([
      "dddddddddddd",
      "eeeeeeeeeeee",
    ]);
  });

  it("returns [] for an unknown topic", () => {
    const d = freshDispatcher();
    d.apply(topicChanged("t1", 1));
    d.apply(toolStaged("aaaaaaaaaaaa", 2, { item: "salmon" }));
    expect(d.getStagedForTopic("does_not_exist")).toEqual([]);
  });

  it("excludes already-discarded entries", () => {
    const d = freshDispatcher();
    d.apply(topicChanged("t1", 1));
    d.apply(toolStaged("aaaaaaaaaaaa", 2, { item: "salmon" }));
    d.apply(toolStaged("bbbbbbbbbbbb", 3, { item: "tuna" }));
    d.apply({
      event_id: "td-aaa",
      call_id: "call_u4",
      kind: "tool_discarded",
      subject: "tool_discarded",
      schema_version: "1",
      seq: 4,
      ts: NOW,
      correlation_id: null,
      causation_id: null,
      payload: {
        kind: "tool_discarded",
        staging_id: "aaaaaaaaaaaa",
        reason: "no",
      },
    });
    expect(d.getStagedForTopic("t1").map((s) => s.staging_id)).toEqual([
      "bbbbbbbbbbbb",
    ]);
  });

  it("excludes already-committed entries", () => {
    const d = freshDispatcher();
    d.apply(topicChanged("t1", 1));
    d.apply(toolStaged("aaaaaaaaaaaa", 2, { item: "salmon" }));
    d.apply(toolStaged("bbbbbbbbbbbb", 3, { item: "tuna" }));
    d.apply({
      event_id: "tc-aaa",
      call_id: "call_u4",
      kind: "tool_committed",
      subject: "tool_committed",
      schema_version: "1",
      seq: 4,
      ts: NOW,
      correlation_id: null,
      causation_id: null,
      payload: {
        kind: "tool_committed",
        staging_id: "aaaaaaaaaaaa",
        tool: "check_local_inventory",
        args: { item: "salmon" },
      },
    });
    expect(d.getStagedForTopic("t1").map((s) => s.staging_id)).toEqual([
      "bbbbbbbbbbbb",
    ]);
  });

  it("dedup happens before the topic-scoped view (same args once)", () => {
    const d = freshDispatcher();
    d.apply(topicChanged("t1", 1));
    d.apply(toolStaged("aaaaaaaaaaaa", 2, { item: "salmon" }));
    d.apply(toolStaged("bbbbbbbbbbbb", 3, { item: "salmon" })); // dup
    expect(d.getStagedForTopic("t1")).toHaveLength(1);
  });

  it("deferStagedToCurrentTopic moves staged scope into the new topic (R-08)", () => {
    const d = freshDispatcher();
    d.apply(topicChanged("t1", 1));
    d.apply(toolStaged("aaaaaaaaaaaa", 2, { item: "salmon" }));
    d.apply(topicChanged("t2", 3));
    // Before defer: t1 has the entry, t2 has none.
    expect(d.getStagedForTopic("t1").map((s) => s.staging_id)).toEqual([
      "aaaaaaaaaaaa",
    ]);
    expect(d.getStagedForTopic("t2")).toEqual([]);
    // Commit-loop decides "defer".
    d.deferStagedToCurrentTopic("aaaaaaaaaaaa");
    // Entry now appears under t2.
    expect(d.getStagedForTopic("t1")).toEqual([]);
    expect(d.getStagedForTopic("t2").map((s) => s.staging_id)).toEqual([
      "aaaaaaaaaaaa",
    ]);
  });
});
