/**
 * U1 — Dedup: staged by `(tool, canonical_args_hash)` per topic.
 * test-plan-design-ws-09.md §U1.
 */

import { describe, expect, it } from "vitest";
import type {
  EventEnvelope,
  ToolStagedPayload,
  TopicChangedPayload,
} from "@cactus/api-types/events";
import { Dispatcher } from "./dispatcher.js";
import { MockToolExecutor } from "./test-utils.js";
import { canonicalArgsHash, canonicalArgsJson } from "./canonical.js";

const NOW = "2026-04-19T12:00:00.000Z";

function topicChanged(
  topicId: string,
  seq: number,
  label = "topic",
): EventEnvelope {
  const payload: TopicChangedPayload = {
    kind: "topic_changed",
    topic_id: topicId,
    label,
    prev_topic_id: null,
    confidence: 0.9,
  };
  return {
    event_id: `tc-${topicId}-${seq}`,
    call_id: "call_dedup",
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
  opts: {
    tool: string;
    args: Record<string, unknown>;
    rationale?: string;
    tool_kind?: "local" | "cloud";
  },
): EventEnvelope {
  const payload: ToolStagedPayload = {
    kind: "tool_staged",
    staging_id,
    tool: opts.tool,
    args: opts.args,
    rationale: opts.rationale ?? "test",
    tool_kind: opts.tool_kind ?? "local",
  };
  return {
    event_id: `ts-${staging_id}`,
    call_id: "call_dedup",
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
    callId: "call_dedup",
    executor: new MockToolExecutor({}),
  });
}

describe("U1 dedup — canonicalArgsHash helper", () => {
  it("collapses key order on flat objects", () => {
    expect(canonicalArgsJson({ a: 1, b: 2 })).toBe(
      canonicalArgsJson({ b: 2, a: 1 }),
    );
  });

  it("collapses key order at depth", () => {
    expect(canonicalArgsJson({ a: 1, b: [2, 3] })).toBe(
      canonicalArgsJson({ b: [2, 3], a: 1 }),
    );
    expect(canonicalArgsJson({ outer: { z: 1, a: 2 } })).toBe(
      canonicalArgsJson({ outer: { a: 2, z: 1 } }),
    );
  });

  it("array order is significant", () => {
    expect(canonicalArgsJson({ a: [1, 2] })).not.toBe(
      canonicalArgsJson({ a: [2, 1] }),
    );
  });

  it("hash includes the tool name", () => {
    expect(canonicalArgsHash("tool_a", { x: 1 })).not.toBe(
      canonicalArgsHash("tool_b", { x: 1 }),
    );
  });

  it("preserves null values", () => {
    expect(canonicalArgsJson({ a: null, b: 1 })).toContain("null");
  });
});

describe("U1 dedup — Dispatcher staged-buffer behaviour", () => {
  it("collapses two stages with same tool + key-reordered args", () => {
    const d = freshDispatcher();
    d.apply(topicChanged("t1", 1));
    d.apply(
      toolStaged("aaaaaaaaaaaa", 2, {
        tool: "check_local_inventory",
        args: { a: 1, b: 2 },
        rationale: "first",
      }),
    );
    d.apply(
      toolStaged("bbbbbbbbbbbb", 3, {
        tool: "check_local_inventory",
        args: { b: 2, a: 1 },
        rationale: "second-with-different-prefix",
      }),
    );
    const snap = d.getSnapshot();
    expect(snap.staged).toHaveLength(1);
    // First-staged wins — rationale + staging_id are preserved.
    expect(snap.staged[0]!.rationale).toBe("first");
    expect(snap.staged[0]!.staging_id).toBe("aaaaaaaaaaaa");
  });

  it("keeps both stages when args differ", () => {
    const d = freshDispatcher();
    d.apply(topicChanged("t1", 1));
    d.apply(
      toolStaged("aaaaaaaaaaaa", 2, {
        tool: "check_local_inventory",
        args: { item: "salmon" },
      }),
    );
    d.apply(
      toolStaged("bbbbbbbbbbbb", 3, {
        tool: "check_local_inventory",
        args: { item: "tuna" },
      }),
    );
    expect(d.getSnapshot().staged).toHaveLength(2);
  });

  it("keeps both stages when tool differs but args identical", () => {
    const d = freshDispatcher();
    d.apply(topicChanged("t1", 1));
    d.apply(
      toolStaged("aaaaaaaaaaaa", 2, {
        tool: "check_local_inventory",
        args: { item: "salmon" },
      }),
    );
    d.apply(
      toolStaged("bbbbbbbbbbbb", 3, {
        tool: "update_local_todo",
        args: { item: "salmon" },
      }),
    );
    expect(d.getSnapshot().staged).toHaveLength(2);
  });

  it("dedup is per-topic — same (tool,args) in a different topic survives", () => {
    const d = freshDispatcher();
    d.apply(topicChanged("t1", 1));
    d.apply(
      toolStaged("aaaaaaaaaaaa", 2, {
        tool: "check_local_inventory",
        args: { item: "salmon" },
      }),
    );
    d.apply(topicChanged("t2", 3));
    d.apply(
      toolStaged("bbbbbbbbbbbb", 4, {
        tool: "check_local_inventory",
        args: { item: "salmon" },
      }),
    );
    expect(d.getSnapshot().staged).toHaveLength(2);
    expect(d.getStagedForTopic("t1").map((s) => s.staging_id)).toEqual([
      "aaaaaaaaaaaa",
    ]);
    expect(d.getStagedForTopic("t2").map((s) => s.staging_id)).toEqual([
      "bbbbbbbbbbbb",
    ]);
  });

  it("idempotent re-application of the SAME staging_id is dropped", () => {
    const d = freshDispatcher();
    d.apply(topicChanged("t1", 1));
    const env = toolStaged("aaaaaaaaaaaa", 2, {
      tool: "check_local_inventory",
      args: { item: "salmon" },
    });
    d.apply(env);
    // Re-deliver with a DIFFERENT seq (otherwise U5 idempotency
    // short-circuits before we reach the dedup logic).
    d.apply({ ...env, seq: 99 });
    expect(d.getSnapshot().staged).toHaveLength(1);
  });
});
