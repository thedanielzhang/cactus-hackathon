/**
 * Acceptance — Salmon-fixture replay.
 *
 * test-plan-design-ws-09.md §"Acceptance test":
 *   1. Load utterance fixture lines from `fixtures/events/salmon.jsonl`
 *      (WS-06 deliverable).
 *   2. Splice in the canonical tool/topic envelopes that the agent
 *      tick + commit-loop would produce in the live demo (the JSONL
 *      itself is utterance-only by WS-06's design — see
 *      fixtures/events/README.md "Who consumes these"). The splice
 *      mirrors the "salmon-demo" script in `prd.md` §2 Demo A.
 *   3. Construct a `Dispatcher` with a `MockToolExecutor` wired for
 *      the three salmon-demo tools.
 *   4. Feed every envelope in seq order through `dispatcher.apply`.
 *   5. Assert final `DispatcherState` matches the expected shape:
 *        - 8 utterances landed.
 *        - last topic is `topic_close`.
 *        - all 3 tool_committed entries have a result attached.
 *        - no entries left in `staged` or `discarded`.
 *
 * Workstream lead's acceptance signal (workstreams.md §WS-09):
 *   "Unit test — replay salmon fixture event-by-event through Dispatcher
 *    with mock ToolExecutor; assert final DispatcherState matches
 *    expected (staged → committed transitions, result payloads
 *    present). No network."
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type {
  EventEnvelope,
  TopicChangedPayload,
  ToolCommittedPayload,
  ToolDiscardedPayload,
  ToolResultPayload,
  ToolStagedPayload,
} from "@cactus/api-types/events";
import { Dispatcher } from "./dispatcher.js";
import { MockToolExecutor } from "./test-utils.js";

const CALL_ID = "call_salmon_demo";

// ---------------------------------------------------------------------
// Load WS-06's utterance fixture.
//
// The repo lives at <root>/fixtures/events/salmon.jsonl; this test
// file lives at <root>/packages/dispatcher/src/. Resolve relative to
// the dispatcher package root so the test is portable across pnpm
// link layouts.
// ---------------------------------------------------------------------

const SALMON_JSONL = join(
  __dirname,
  "..",
  "..",
  "..",
  "fixtures",
  "events",
  "salmon.jsonl",
);

function loadUtteranceFixture(): EventEnvelope[] {
  const raw = readFileSync(SALMON_JSONL, "utf8");
  return raw
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .map((line) => JSON.parse(line) as EventEnvelope);
}

// ---------------------------------------------------------------------
// Inline tool/topic envelopes — the slice the agent tick + commit
// loop would have appended in the live demo. Sequence numbers are
// chosen to interleave naturally with the WS-06 utterances.
// ---------------------------------------------------------------------

const TS_INTRO = "2026-04-19T17:00:01.000Z";
const TS_CHECK_INV_STAGED = "2026-04-19T17:00:07.000Z";
const TS_CHECK_INV_COMMITTED = "2026-04-19T17:00:10.500Z";
const TS_CLOSE = "2026-04-19T17:00:18.000Z";
const TS_TODO_STAGED = "2026-04-19T17:00:18.500Z";
const TS_SHEET_STAGED = "2026-04-19T17:00:18.700Z";
const TS_TODO_COMMITTED = "2026-04-19T17:00:20.500Z";
const TS_SHEET_COMMITTED = "2026-04-19T17:00:20.700Z";

const TOPIC_INTRO: TopicChangedPayload = {
  kind: "topic_changed",
  topic_id: "topic_intro",
  label: "introducing need",
  prev_topic_id: null,
  confidence: 0.78,
};

const TOPIC_CLOSE: TopicChangedPayload = {
  kind: "topic_changed",
  topic_id: "topic_close",
  label: "wrap-up + commit",
  prev_topic_id: "topic_intro",
  confidence: 0.91,
};

// staging_ids are arbitrary in the test; they DO need to match the
// later commit/result envelopes. We fix them by hand here so the
// flow is self-evident.
const STAGING_CHECK_INV = "stg_check_inv";
const STAGING_TODO = "stg_todo";
const STAGING_SHEET = "stg_sheet";

const STAGED_CHECK_INV: ToolStagedPayload = {
  kind: "tool_staged",
  staging_id: STAGING_CHECK_INV,
  tool: "check_local_inventory",
  args: { item: "salmon" },
  rationale: "buyer needs salmon; check stock before quoting",
  tool_kind: "local",
};

const COMMITTED_CHECK_INV: ToolCommittedPayload = {
  kind: "tool_committed",
  staging_id: STAGING_CHECK_INV,
  tool: "check_local_inventory",
  args: { item: "salmon" },
};

const STAGED_TODO: ToolStagedPayload = {
  kind: "tool_staged",
  staging_id: STAGING_TODO,
  tool: "update_local_todo",
  args: { item: "buy salmon", status: "done" },
  rationale: "deal closed; mark salmon todo as done",
  tool_kind: "local",
};

const COMMITTED_TODO: ToolCommittedPayload = {
  kind: "tool_committed",
  staging_id: STAGING_TODO,
  tool: "update_local_todo",
  args: { item: "buy salmon", status: "done" },
};

const STAGED_SHEET: ToolStagedPayload = {
  kind: "tool_staged",
  staging_id: STAGING_SHEET,
  tool: "log_purchase_to_sheet",
  args: { item: "salmon", pounds: 15, price: 7 },
  rationale: "log purchase to demo Sheet",
  tool_kind: "cloud",
};

const COMMITTED_SHEET: ToolCommittedPayload = {
  kind: "tool_committed",
  staging_id: STAGING_SHEET,
  tool: "log_purchase_to_sheet",
  args: { item: "salmon", pounds: 15, price: 7 },
};

function envelope(
  kind: EventEnvelope["kind"],
  seq: number,
  ts: string,
  payload: EventEnvelope["payload"],
  event_id: string,
): EventEnvelope {
  return {
    event_id,
    call_id: CALL_ID,
    kind,
    subject: kind,
    schema_version: "1",
    seq,
    ts,
    correlation_id: null,
    causation_id: null,
    payload,
  };
}

/**
 * Build the augmented event stream by interleaving WS-06's utterance
 * fixture with the canonical tool/topic envelopes. Renumbers seqs so
 * the whole stream is contiguous and in chronological order.
 */
function buildSalmonReplay(): EventEnvelope[] {
  const utterances = loadUtteranceFixture();
  // The fixture's seq-1 utterance is "Hey Bob, I need salmon for tomorrow."
  // Splice as: topic_intro, U1, U2, staged_check_inv, U3, U4,
  //            committed_check_inv, U5, U6, U7, topic_close,
  //            staged_todo, staged_sheet, committed_todo,
  //            committed_sheet, U8.
  const composed: EventEnvelope[] = [];
  composed.push(
    envelope(
      "topic_changed",
      0,
      TS_INTRO,
      TOPIC_INTRO,
      "topic-intro",
    ),
  );
  // U1, U2 (greetings).
  composed.push(utterances[0]!);
  composed.push(utterances[1]!);
  // After buyer says "I need 15 pounds" the agent stages check_inv.
  composed.push(
    envelope(
      "tool_staged",
      0,
      TS_CHECK_INV_STAGED,
      STAGED_CHECK_INV,
      "staged-checkinv",
    ),
  );
  // U3, U4 (15 lbs / "we've got 25").
  composed.push(utterances[2]!);
  composed.push(utterances[3]!);
  // Commit-loop fires at end of intro topic (just before topic_close
  // here for ordering simplicity).
  composed.push(
    envelope(
      "tool_committed",
      0,
      TS_CHECK_INV_COMMITTED,
      COMMITTED_CHECK_INV,
      "committed-checkinv",
    ),
  );
  // U5, U6, U7 (price negotiation + agreement).
  composed.push(utterances[4]!);
  composed.push(utterances[5]!);
  composed.push(utterances[6]!);
  // Topic shifts to close.
  composed.push(
    envelope("topic_changed", 0, TS_CLOSE, TOPIC_CLOSE, "topic-close"),
  );
  composed.push(
    envelope("tool_staged", 0, TS_TODO_STAGED, STAGED_TODO, "staged-todo"),
  );
  composed.push(
    envelope(
      "tool_staged",
      0,
      TS_SHEET_STAGED,
      STAGED_SHEET,
      "staged-sheet",
    ),
  );
  composed.push(
    envelope(
      "tool_committed",
      0,
      TS_TODO_COMMITTED,
      COMMITTED_TODO,
      "committed-todo",
    ),
  );
  composed.push(
    envelope(
      "tool_committed",
      0,
      TS_SHEET_COMMITTED,
      COMMITTED_SHEET,
      "committed-sheet",
    ),
  );
  // U8 (sign-off).
  composed.push(utterances[7]!);

  // Renumber seqs so they're contiguous starting at 1. The original
  // utterance seqs from the JSONL are discarded; we own the stream
  // shape here.
  return composed.map((e, i) => ({ ...e, seq: i + 1 }));
}

// ---------------------------------------------------------------------
// MockToolExecutor with canned salmon-demo handlers.
// ---------------------------------------------------------------------

function buildExecutor(): {
  executor: MockToolExecutor;
  invocations: Array<{ tool: string; stagingId: string }>;
} {
  const invocations: Array<{ tool: string; stagingId: string }> = [];

  const executor = new MockToolExecutor({
    check_local_inventory: async (_args, ctx) => {
      invocations.push({ tool: "check_local_inventory", stagingId: ctx.stagingId });
      const result: ToolResultPayload = {
        kind: "tool_result",
        staging_id: ctx.stagingId,
        status: "ok",
        result: { qty: 25, unit: "lbs" },
        summary: "25 lbs in stock",
      };
      return result;
    },
    update_local_todo: async (_args, ctx) => {
      invocations.push({ tool: "update_local_todo", stagingId: ctx.stagingId });
      return {
        kind: "tool_result",
        staging_id: ctx.stagingId,
        status: "ok",
        result: { written: true },
        summary: "todo updated",
      };
    },
    log_purchase_to_sheet: async (_args, ctx) => {
      invocations.push({ tool: "log_purchase_to_sheet", stagingId: ctx.stagingId });
      return {
        kind: "tool_result",
        staging_id: ctx.stagingId,
        status: "ok",
        result: { row_id: 42 },
        summary: "row appended",
      };
    },
  });

  return { executor, invocations };
}

// ---------------------------------------------------------------------
// Test
// ---------------------------------------------------------------------

describe("WS-09 acceptance — salmon fixture replay", () => {
  it("replays event-by-event and yields the expected final DispatcherState", async () => {
    const stream = buildSalmonReplay();
    const { executor, invocations } = buildExecutor();

    const transitions: Array<{
      stagingId: string;
      phase: "staged" | "committed" | "result" | "discarded";
    }> = [];

    let prevSnap: ReturnType<Dispatcher["getSnapshot"]> | null = null;

    const dispatcher = new Dispatcher({
      callId: CALL_ID,
      executor,
      now: () => "2026-04-19T17:00:99.000Z",
      newEventId: () => "synthetic",
    });

    dispatcher.subscribe(() => {
      const snap = dispatcher.getSnapshot();
      const oldStaged = new Set(prevSnap?.staged.map((s) => s.staging_id) ?? []);
      const newStaged = new Set(snap.staged.map((s) => s.staging_id));
      for (const id of newStaged) {
        if (!oldStaged.has(id)) {
          transitions.push({ stagingId: id, phase: "staged" });
        }
      }
      const oldCommitted = new Map(
        (prevSnap?.committed ?? []).map((c) => [c.staging_id, c.result]),
      );
      for (const c of snap.committed) {
        if (!oldCommitted.has(c.staging_id)) {
          transitions.push({ stagingId: c.staging_id, phase: "committed" });
        }
        const beforeResult = oldCommitted.get(c.staging_id);
        if (c.result && c.result !== beforeResult) {
          transitions.push({ stagingId: c.staging_id, phase: "result" });
        }
      }
      const oldDiscarded = new Set(
        (prevSnap?.discarded ?? []).map((d) => d.staging_id),
      );
      for (const dEntry of snap.discarded) {
        if (!oldDiscarded.has(dEntry.staging_id)) {
          transitions.push({ stagingId: dEntry.staging_id, phase: "discarded" });
        }
      }
      prevSnap = snap;
    });

    for (const env of stream) {
      dispatcher.apply(env);
    }

    // Wait for executor microtasks (post-commit auto-invokes) to drain.
    await new Promise((r) => setTimeout(r, 10));

    const final = dispatcher.getSnapshot();

    // --- Assertions on final state shape ---
    expect(final.utterances).toHaveLength(8);
    expect(final.utterances[0]!.text).toMatch(/Hey Bob/);
    expect(final.utterances[7]!.text).toMatch(/Thanks Bob/);

    expect(final.topic).not.toBeNull();
    expect(final.topic!.topic_id).toBe("topic_close");

    expect(final.staged).toHaveLength(0);
    expect(final.discarded).toHaveLength(0);

    // All 3 commits land with a result attached (auto-emitted by the
    // executor handlers).
    expect(final.committed).toHaveLength(3);
    const byStagingId = new Map(
      final.committed.map((c) => [c.staging_id, c]),
    );
    for (const id of [STAGING_CHECK_INV, STAGING_TODO, STAGING_SHEET]) {
      const rec = byStagingId.get(id);
      expect(rec).toBeDefined();
      expect(rec!.result).toBeDefined();
      expect(rec!.result!.status).toBe("ok");
    }

    // --- Assertions on observable transition order ---
    // For each staging_id, the transition log must contain
    // staged → committed → result (no result-before-committed,
    // no missing phases).
    for (const id of [STAGING_CHECK_INV, STAGING_TODO, STAGING_SHEET]) {
      const phases = transitions
        .filter((t) => t.stagingId === id)
        .map((t) => t.phase);
      expect(phases).toEqual(["staged", "committed", "result"]);
    }
    // No discarded transition occurred.
    expect(transitions.find((t) => t.phase === "discarded")).toBeUndefined();

    // --- Executor was invoked exactly once per commit ---
    expect(invocations).toHaveLength(3);
    expect(invocations.map((i) => i.tool).sort()).toEqual([
      "check_local_inventory",
      "log_purchase_to_sheet",
      "update_local_todo",
    ]);

    // --- getStagedForTopic for both topics returns [] (everything
    // was committed before the call ended) ---
    expect(dispatcher.getStagedForTopic("topic_intro")).toEqual([]);
    expect(dispatcher.getStagedForTopic("topic_close")).toEqual([]);
  });
});

describe("WS-09 acceptance — salmon→tuna discard", () => {
  it("discards a stale stage when the user changes their mind mid-topic", async () => {
    // Inline mini-stream: stage salmon, then user says "actually tuna",
    // commit-loop emits tool_discarded for salmon and tool_committed
    // for tuna. (Sketch; the full WS-08 logic is its own workstream.)
    const TS = "2026-04-19T11:00:00.000Z";
    const SALMON_ID = "stg_salmon";
    const TUNA_ID = "stg_tuna";

    const stream: EventEnvelope[] = [
      envelope(
        "topic_changed",
        1,
        TS,
        TOPIC_INTRO,
        "topic-intro",
      ),
      envelope(
        "tool_staged",
        2,
        TS,
        {
          kind: "tool_staged",
          staging_id: SALMON_ID,
          tool: "check_local_inventory",
          args: { item: "salmon" },
          rationale: "first ask",
          tool_kind: "local",
        } satisfies ToolStagedPayload,
        "stg-salmon",
      ),
      envelope(
        "tool_staged",
        3,
        TS,
        {
          kind: "tool_staged",
          staging_id: TUNA_ID,
          tool: "check_local_inventory",
          args: { item: "tuna" },
          rationale: "user changed mind",
          tool_kind: "local",
        } satisfies ToolStagedPayload,
        "stg-tuna",
      ),
      envelope(
        "tool_discarded",
        4,
        TS,
        {
          kind: "tool_discarded",
          staging_id: SALMON_ID,
          reason: "superseded by tuna",
        } satisfies ToolDiscardedPayload,
        "discard-salmon",
      ),
      envelope(
        "tool_committed",
        5,
        TS,
        {
          kind: "tool_committed",
          staging_id: TUNA_ID,
          tool: "check_local_inventory",
          args: { item: "tuna" },
        } satisfies ToolCommittedPayload,
        "commit-tuna",
      ),
    ];

    const { executor } = buildExecutor();
    const dispatcher = new Dispatcher({
      callId: "call_demo_salmon_tuna_001",
      executor,
    });
    for (const env of stream) dispatcher.apply(env);
    await new Promise((r) => setTimeout(r, 10));

    const snap = dispatcher.getSnapshot();
    expect(snap.staged).toHaveLength(0);
    expect(snap.discarded.map((d) => d.staging_id)).toEqual([SALMON_ID]);
    expect(snap.committed.map((c) => c.staging_id)).toEqual([TUNA_ID]);
    expect(snap.committed[0]!.result?.status).toBe("ok");
  });
});
