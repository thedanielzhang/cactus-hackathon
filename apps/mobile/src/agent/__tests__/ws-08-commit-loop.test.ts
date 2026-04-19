/**
 * WS-08 commit-loop unit + contract tests.
 *
 * Coverage map (test-plan-design-ws-08.md):
 *   U-7 commit-loop dispatches reviews per topic boundary
 *   U-8 commit-loop idempotency (replayed topic_changed → no double-emit)
 *   C-2 producer contract: emits ToolCommittedPayload matching WS-00
 *   C-3 producer contract: emits ToolDiscardedPayload matching WS-00
 *   C-4 consumer contract: getStagedForTopic signature pinned (compile-time)
 *   C-5 consumer contract: emit paths exist on dispatcher (typed optional)
 *   C-7 staging_id stability across review cycle
 *   I-2 empty staged buffer → no LM invocations, no emits
 *   I-3 LM failure → loop survives, emits critic_error: discard
 *
 * I-1 (full salmon→tuna integration) and A-1 (acceptance) live in
 * the integration test file.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EventEnvelope,
  ToolCommittedPayload,
  ToolDiscardedPayload,
  type ToolStagedPayload,
  type TopicChangedPayload,
  type UtterancePayload,
  makeStagingId,
} from "@cactus/api-types";
import { createMockDispatcher } from "@cactus/dispatcher/test-utils";
import { runCommitLoop, type CommitLoopDispatcher, type EventSink } from "../commit-loop.js";
import type { LMComplete, LMCompleteResult } from "../../lib/commitReview.js";

// -----------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------

const CALL_ID = "call_ws08_test";

function envelopeForTopic(topicId: string, label: string): TopicChangedPayload {
  return {
    kind: "topic_changed",
    topic_id: topicId,
    label,
    prev_topic_id: null,
    confidence: 0.85,
  };
}

function utterance(text: string, speaker: "self" | "peer" = "self"): UtterancePayload {
  return {
    kind: "utterance",
    speaker,
    text,
    confirmed: true,
    ts_started: "2026-04-19T11:00:00.000Z",
    ts_ended: "2026-04-19T11:00:02.500Z",
  };
}

function stagingFor(
  topicId: string,
  tool: string,
  args: Record<string, unknown>,
): ToolStagedPayload {
  return {
    kind: "tool_staged",
    staging_id: makeStagingId(CALL_ID, topicId, tool, args),
    tool,
    args,
    rationale: `staged for ${tool}`,
    tool_kind: "local",
  };
}

function makeLmTable(
  table: Record<string, LMCompleteResult>,
): { lm: LMComplete; calls: number } {
  let calls = 0;
  const lm: LMComplete = async (req) => {
    calls += 1;
    // Look up by staged tool args inside the user message — we encoded
    // it via JSON.stringify in buildReviewPrompt. Find the matching
    // staging by substring on `item` or `staging_id` mention. For the
    // tests below we key the table by `tool|item` or by exact substring.
    const userMsg = req.messages.find((m) => m.role === "user");
    const text = userMsg?.content ?? "";
    for (const [key, result] of Object.entries(table)) {
      if (text.includes(key)) return result;
    }
    throw new Error(`makeLmTable: no fixture matched user message: ${text.slice(0, 200)}`);
  };
  return {
    lm,
    get calls() {
      return calls;
    },
  } as { lm: LMComplete; calls: number };
}

function commitFixture(reason: string, confidence = 0.9): LMCompleteResult {
  return {
    response: "",
    functionCalls: [
      { name: "review_staged_call", arguments: { reason, decision: "commit", confidence } },
    ],
  };
}

function discardFixture(reason: string, confidence = 0.9): LMCompleteResult {
  return {
    response: "",
    functionCalls: [
      { name: "review_staged_call", arguments: { reason, decision: "discard", confidence } },
    ],
  };
}

// -----------------------------------------------------------------
// U-7 — per-topic-boundary dispatch
// -----------------------------------------------------------------

describe("ws-08 U-7: commit-loop dispatches one review per staged call", () => {
  it("emits exactly one discard for salmon and one commit for tuna at topic boundary", async () => {
    const topicId = "t1";
    const stagedSalmon = stagingFor(topicId, "check_local_inventory", { item: "salmon" });
    const stagedTuna = stagingFor(topicId, "check_local_inventory", { item: "tuna" });

    const dispatcher = createMockDispatcher({
      staged: [stagedSalmon, stagedTuna],
      utterances: [
        utterance("I need salmon"),
        utterance("actually tuna"),
      ],
    });

    const sink: EventEnvelope[] = [];
    const eventSink: EventSink = async (env) => {
      sink.push(env);
    };

    const { lm } = makeLmTable({
      '"item":"salmon"': discardFixture("contradicted within topic"),
      '"item":"tuna"': commitFixture("speaker confirmed tuna"),
    });

    const handle = runCommitLoop({
      dispatcher,
      eventSink,
      lm,
      callId: CALL_ID,
    });

    await handle.handleTopicChange(envelopeForTopic(topicId, "negotiating"));
    handle.stop();

    expect(sink).toHaveLength(2);

    const discards = sink.filter((e) => e.kind === "tool_discarded");
    const commits = sink.filter((e) => e.kind === "tool_committed");
    expect(discards).toHaveLength(1);
    expect(commits).toHaveLength(1);
    expect((discards[0]!.payload as ToolDiscardedPayload).staging_id).toBe(
      stagedSalmon.staging_id,
    );
    expect((commits[0]!.payload as ToolCommittedPayload).staging_id).toBe(
      stagedTuna.staging_id,
    );
  });
});

// -----------------------------------------------------------------
// U-8 — idempotency under replayed topic_changed
// -----------------------------------------------------------------

describe("ws-08 U-8: commit-loop is idempotent under replay", () => {
  it("firing the same topic_changed twice emits commit/discard exactly once", async () => {
    const topicId = "t1";
    const staged = stagingFor(topicId, "check_local_inventory", { item: "salmon" });
    const dispatcher = createMockDispatcher({ staged: [staged], utterances: [utterance("salmon")] });

    const sink: EventEnvelope[] = [];
    const eventSink: EventSink = async (env) => {
      sink.push(env);
    };

    const { lm } = makeLmTable({
      '"item":"salmon"': commitFixture("ok"),
    });

    const handle = runCommitLoop({ dispatcher, eventSink, lm, callId: CALL_ID });

    await handle.handleTopicChange(envelopeForTopic(topicId, "x"));
    await handle.handleTopicChange(envelopeForTopic(topicId, "x"));
    handle.stop();

    expect(sink).toHaveLength(1);
    expect(sink[0]!.kind).toBe("tool_committed");
  });
});

// -----------------------------------------------------------------
// C-2 — producer contract: ToolCommittedPayload
// -----------------------------------------------------------------

describe("ws-08 C-2: emitted commit envelope matches WS-00 schema", () => {
  it("Zod-parses with ToolCommittedPayload schema", async () => {
    const topicId = "t_c2";
    const staged = stagingFor(topicId, "check_local_inventory", { item: "tuna" });
    const dispatcher = createMockDispatcher({ staged: [staged], utterances: [utterance("tuna")] });

    let captured: EventEnvelope | null = null;
    const eventSink: EventSink = async (env) => {
      captured = env;
    };

    const { lm } = makeLmTable({
      '"item":"tuna"': commitFixture("ok"),
    });

    const handle = runCommitLoop({ dispatcher, eventSink, lm, callId: CALL_ID });
    await handle.handleTopicChange(envelopeForTopic(topicId, "x"));
    handle.stop();

    expect(captured).not.toBeNull();
    const env = captured as unknown as EventEnvelope;
    expect(env.kind).toBe("tool_committed");
    const parsed = ToolCommittedPayload.parse(env.payload);
    expect(parsed.staging_id).toBe(staged.staging_id);
    expect(parsed.tool).toBe(staged.tool);
    expect(parsed.args).toEqual(staged.args);

    // Envelope-level WS-00 invariants
    expect(env.subject).toBe(env.kind);
    expect((env.payload as ToolCommittedPayload).kind).toBe(env.kind);
    expect(env.call_id).toBe(CALL_ID);
    expect(env.schema_version).toBe("1");
    expect(env.seq).toBe(null);
  });
});

// -----------------------------------------------------------------
// C-3 — producer contract: ToolDiscardedPayload
// -----------------------------------------------------------------

describe("ws-08 C-3: emitted discard envelope matches WS-00 schema", () => {
  it("Zod-parses with ToolDiscardedPayload and reason is non-empty", async () => {
    const topicId = "t_c3";
    const staged = stagingFor(topicId, "check_local_inventory", { item: "salmon" });
    const dispatcher = createMockDispatcher({
      staged: [staged],
      utterances: [utterance("salmon"), utterance("actually tuna")],
    });

    let captured: EventEnvelope | null = null;
    const eventSink: EventSink = async (env) => {
      captured = env;
    };

    const { lm } = makeLmTable({
      '"item":"salmon"': discardFixture("superseded by tuna"),
    });

    const handle = runCommitLoop({ dispatcher, eventSink, lm, callId: CALL_ID });
    await handle.handleTopicChange(envelopeForTopic(topicId, "x"));
    handle.stop();

    expect(captured).not.toBeNull();
    const env = captured as unknown as EventEnvelope;
    expect(env.kind).toBe("tool_discarded");
    const parsed = ToolDiscardedPayload.parse(env.payload);
    expect(parsed.staging_id).toBe(staged.staging_id);
    expect(parsed.reason.length).toBeGreaterThan(0);
  });
});

// -----------------------------------------------------------------
// C-4 — consumer contract: getStagedForTopic signature
// -----------------------------------------------------------------

describe("ws-08 C-4/C-5: dispatcher consumer contract", () => {
  it("createMockDispatcher conforms to CommitLoopDispatcher", () => {
    const mock = createMockDispatcher();
    // Compile-time: assignable to CommitLoopDispatcher
    const conformant: CommitLoopDispatcher = mock;
    expect(typeof conformant.getStagedForTopic).toBe("function");
    expect(typeof conformant.subscribe).toBe("function");
    expect(typeof conformant.getSnapshot).toBe("function");
  });

  it("getStagedForTopic returns a ToolStagedPayload[] (runtime contract)", () => {
    const staged = stagingFor("t1", "check_local_inventory", { item: "salmon" });
    const mock = createMockDispatcher({ staged: [staged] });
    const result = mock.getStagedForTopic("t1");
    expect(Array.isArray(result)).toBe(true);
    expect(result[0]!.staging_id).toBe(staged.staging_id);
  });
});

// -----------------------------------------------------------------
// C-7 — staging_id stability through commit-loop
// -----------------------------------------------------------------

describe("ws-08 C-7: staging_id is preserved through emit", () => {
  it("emitted ToolCommittedPayload.staging_id equals makeStagingId(call,topic,tool,args)", async () => {
    const topicId = "t_c7";
    const tool = "log_purchase_to_sheet";
    const args = { item: "salmon", qty: 15, unit_price: 7 };
    const expectedId = makeStagingId(CALL_ID, topicId, tool, args);

    const staged: ToolStagedPayload = {
      kind: "tool_staged",
      staging_id: expectedId,
      tool,
      args,
      rationale: "ok",
      tool_kind: "cloud",
    };

    const dispatcher = createMockDispatcher({ staged: [staged], utterances: [utterance("ok")] });

    let captured: EventEnvelope | null = null;
    const eventSink: EventSink = async (env) => {
      captured = env;
    };

    const { lm } = makeLmTable({
      '"item":"salmon"': commitFixture("ok"),
    });

    const handle = runCommitLoop({ dispatcher, eventSink, lm, callId: CALL_ID });
    await handle.handleTopicChange(envelopeForTopic(topicId, "x"));
    handle.stop();

    expect(captured).not.toBeNull();
    const env = captured as unknown as EventEnvelope;
    expect((env.payload as ToolCommittedPayload).staging_id).toBe(expectedId);
  });
});

// -----------------------------------------------------------------
// I-2 — empty staged buffer
// -----------------------------------------------------------------

describe("ws-08 I-2: empty staged buffer at topic boundary", () => {
  it("no emits and no LM invocations when prev topic has zero staged calls", async () => {
    const dispatcher = createMockDispatcher({ staged: [], utterances: [] });
    const sink: EventEnvelope[] = [];
    const eventSink: EventSink = async (env) => {
      sink.push(env);
    };

    const lm = vi.fn<LMComplete>(async () => {
      throw new Error("LM should never be called");
    });

    const handle = runCommitLoop({ dispatcher, eventSink, lm, callId: CALL_ID });
    await handle.handleTopicChange(envelopeForTopic("t_empty", "x"));
    handle.stop();

    expect(sink).toHaveLength(0);
    expect(lm).not.toHaveBeenCalled();
  });
});

// -----------------------------------------------------------------
// I-3 — LM failure survival
// -----------------------------------------------------------------

describe("ws-08 I-3: LM failure → loop survives", () => {
  it("emits a critic_error: discard for failing staging and continues to next", async () => {
    const topicId = "t_i3";
    const stagedSalmon = stagingFor(topicId, "check_local_inventory", { item: "salmon" });
    const stagedTuna = stagingFor(topicId, "check_local_inventory", { item: "tuna" });
    const dispatcher = createMockDispatcher({
      staged: [stagedSalmon, stagedTuna],
      utterances: [utterance("salmon"), utterance("actually tuna")],
    });

    const sink: EventEnvelope[] = [];
    const eventSink: EventSink = async (env) => {
      sink.push(env);
    };

    let firstCall = true;
    const lm: LMComplete = async (req) => {
      const userMsg = req.messages.find((m) => m.role === "user")?.content ?? "";
      if (firstCall && userMsg.includes('"item":"salmon"')) {
        firstCall = false;
        throw new Error("simulated LM failure");
      }
      return commitFixture("tuna ok");
    };

    const handle = runCommitLoop({ dispatcher, eventSink, lm, callId: CALL_ID });
    await handle.handleTopicChange(envelopeForTopic(topicId, "x"));
    handle.stop();

    expect(sink).toHaveLength(2);

    // First: salmon discarded with critic_error: prefix
    const salmonEnv = sink.find(
      (e) => (e.payload as ToolDiscardedPayload).staging_id === stagedSalmon.staging_id,
    );
    expect(salmonEnv).toBeDefined();
    expect(salmonEnv!.kind).toBe("tool_discarded");
    const salmonReason = (salmonEnv!.payload as ToolDiscardedPayload).reason;
    expect(salmonReason).toMatch(/^critic_error:/);

    // Second: tuna committed normally
    const tunaEnv = sink.find(
      (e) =>
        e.kind === "tool_committed" &&
        (e.payload as ToolCommittedPayload).staging_id === stagedTuna.staging_id,
    );
    expect(tunaEnv).toBeDefined();
  });
});

// -----------------------------------------------------------------
// Subscription path detects topic transitions via __setState
// -----------------------------------------------------------------

describe("ws-08 subscription path: detects topic transitions from dispatcher state", () => {
  it("transitions from topic A → topic B trigger review of A's staged buffer", async () => {
    const stagedA = stagingFor("topicA", "check_local_inventory", { item: "salmon" });
    const dispatcher = createMockDispatcher({
      topic: { kind: "topic_changed", topic_id: "topicA", label: "intro", prev_topic_id: null, confidence: 0.8 },
      staged: [stagedA],
      utterances: [utterance("salmon")],
    });

    const sink: EventEnvelope[] = [];
    const eventSink: EventSink = async (env) => {
      sink.push(env);
    };

    const { lm } = makeLmTable({
      '"item":"salmon"': commitFixture("ok"),
    });

    const handle = runCommitLoop({ dispatcher, eventSink, lm, callId: CALL_ID });

    // Transition: topicA → topicB. Subscription path should fire review of topicA staged buffer.
    dispatcher.__setState({
      topic: {
        kind: "topic_changed",
        topic_id: "topicB",
        label: "next",
        prev_topic_id: "topicA",
        confidence: 0.8,
      },
    });

    // Allow the fire-and-forget review promise to resolve.
    await new Promise((r) => setTimeout(r, 10));
    handle.stop();

    expect(sink).toHaveLength(1);
    expect(sink[0]!.kind).toBe("tool_committed");
    expect((sink[0]!.payload as ToolCommittedPayload).staging_id).toBe(stagedA.staging_id);
  });
});
