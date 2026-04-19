/**
 * WS-08 integration + acceptance.
 *
 * Coverage:
 *   I-1 salmon→tuna contradiction end-to-end (in-memory)
 *   A-1 acceptance: salmon→tuna at topic boundary
 *
 * Setup per test-plan-design-ws-08.md §I-1:
 *   - createMockDispatcher (WS-09 mock contract — substitutes for the real
 *     `Dispatcher` until WS-09's Phase 1.2 reducer lands; the dispatcher
 *     interface seam is the same).
 *   - Real `runCommitLoop` (WS-08).
 *   - `MockCactusLM` driven by a response table keyed by staging_id:
 *     salmon-staging → discard fixture; tuna-staging → commit fixture.
 *
 * Driver: `fixtures/events/salmon_tuna_discard.jsonl` (8 utterance
 * envelopes already on disk under WS-08's mocks-only deliverables).
 *
 * Assertions:
 *   - Exactly one `tool_discarded` for the salmon staging.
 *   - Exactly one `tool_committed` for the tuna staging with args.item === "tuna".
 *   - Both events emitted at topic_end (after the topic_changed trigger).
 *   - Every emitted envelope Zod-parses against WS-00 schemas.
 */

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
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
import { runCommitLoop, type EventSink } from "../commit-loop.js";
import type { LMComplete, LMCompleteResult } from "../../lib/commitReview.js";

const REPO_ROOT = resolve(process.cwd().includes("apps/mobile") ? "../.." : ".");
const FIXTURE_PATH = resolve(REPO_ROOT, "fixtures/events/salmon_tuna_discard.jsonl");
const CALL_ID = "call_demo_salmon_tuna_001";
const TOPIC_ID = "topic_salmon_tuna";

// -----------------------------------------------------------------
// Load the fixture as UtterancePayload[] for transcript context
// -----------------------------------------------------------------

function loadSalmonTunaUtterances(): UtterancePayload[] {
  const text = readFileSync(FIXTURE_PATH, "utf8");
  const envelopes = text
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as { payload: UtterancePayload });
  return envelopes.map((e) => e.payload);
}

// -----------------------------------------------------------------
// Build staged calls under one shared topic. Salmon staged at turn 1;
// tuna staged at turn 5 (after the speaker contradicted to tuna).
// Both under the same topic — the commit-loop fires at topic close
// and decides salmon→discard, tuna→commit.
// -----------------------------------------------------------------

function buildStagedCalls(): { salmon: ToolStagedPayload; tuna: ToolStagedPayload } {
  const salmonArgs = { item: "salmon" };
  const tunaArgs = { item: "tuna" };
  return {
    salmon: {
      kind: "tool_staged",
      staging_id: makeStagingId(CALL_ID, TOPIC_ID, "check_local_inventory", salmonArgs),
      tool: "check_local_inventory",
      args: salmonArgs,
      rationale: "speaker first asked for salmon",
      tool_kind: "local",
    },
    tuna: {
      kind: "tool_staged",
      staging_id: makeStagingId(CALL_ID, TOPIC_ID, "check_local_inventory", tunaArgs),
      tool: "check_local_inventory",
      args: tunaArgs,
      rationale: "speaker switched to tuna",
      tool_kind: "local",
    },
  };
}

function topicAtClose(): TopicChangedPayload {
  return {
    kind: "topic_changed",
    topic_id: TOPIC_ID,
    label: "ordering seafood",
    prev_topic_id: null,
    confidence: 0.85,
  };
}

function commitFixture(reason: string): LMCompleteResult {
  return {
    response: "",
    functionCalls: [
      { name: "review_staged_call", arguments: { reason, decision: "commit", confidence: 0.92 } },
    ],
  };
}

function discardFixture(reason: string): LMCompleteResult {
  return {
    response: "",
    functionCalls: [
      { name: "review_staged_call", arguments: { reason, decision: "discard", confidence: 0.95 } },
    ],
  };
}

// MockCactusLM keyed by staging_id substring in the user prompt.
// `buildReviewPrompt` JSON-encodes the staged tool + args into the user
// message; we key the table by `args.item` substring which appears
// verbatim in that encoding (e.g. `"item":"salmon"`).
function makeKeyedLm(table: Record<string, LMCompleteResult>): LMComplete {
  return async (req) => {
    const userMsg = req.messages.find((m) => m.role === "user")?.content ?? "";
    for (const [key, result] of Object.entries(table)) {
      if (userMsg.includes(key)) return result;
    }
    throw new Error(
      `MockCactusLM: no fixture matched user message snippet (first 200 chars): ${userMsg.slice(0, 200)}`,
    );
  };
}

// -----------------------------------------------------------------
// I-1 / A-1
// -----------------------------------------------------------------

describe("ws-08 I-1 / A-1: salmon→tuna contradiction end-to-end", () => {
  it("emits exactly one tool_discarded(salmon) and one tool_committed(tuna) at topic boundary", async () => {
    const utterances = loadSalmonTunaUtterances();
    const { salmon, tuna } = buildStagedCalls();

    const dispatcher = createMockDispatcher({
      utterances,
      staged: [salmon, tuna],
    });

    const sink: EventEnvelope[] = [];
    const eventSink: EventSink = async (env) => {
      sink.push(env);
    };

    // Capture topic_changed timestamp for the "after-topic_changed"
    // ordering assertion.
    const topicChangedTs = new Date().toISOString();

    const lm = makeKeyedLm({
      '"item":"salmon"': discardFixture("speaker superseded salmon with tuna"),
      '"item":"tuna"': commitFixture("speaker confirmed 15 lbs of tuna"),
    });

    const handle = runCommitLoop({
      dispatcher,
      eventSink,
      lm,
      callId: CALL_ID,
    });

    // Drive the topic boundary directly (matches I-1 step 5: emit topic_changed).
    await handle.handleTopicChange(topicAtClose());
    handle.stop();

    // ---- Assertion 1: exactly two events, in the expected shapes ----
    expect(sink).toHaveLength(2);

    const discards = sink.filter((e) => e.kind === "tool_discarded");
    const commits = sink.filter((e) => e.kind === "tool_committed");
    expect(discards).toHaveLength(1);
    expect(commits).toHaveLength(1);

    // ---- Assertion 2: discard targets salmon ----
    const discardPayload = ToolDiscardedPayload.parse(discards[0]!.payload);
    expect(discardPayload.staging_id).toBe(salmon.staging_id);
    expect(discardPayload.reason.length).toBeGreaterThan(0);

    // ---- Assertion 3: commit targets tuna with correct args ----
    const commitPayload = ToolCommittedPayload.parse(commits[0]!.payload);
    expect(commitPayload.staging_id).toBe(tuna.staging_id);
    expect(commitPayload.tool).toBe("check_local_inventory");
    expect(commitPayload.args).toEqual({ item: "tuna" });

    // ---- Assertion 4: every emitted envelope round-trips through WS-00 ----
    for (const env of sink) {
      const reparsed = EventEnvelope.parse(env);
      expect(reparsed.subject).toBe(reparsed.kind);
      expect(reparsed.payload.kind).toBe(reparsed.kind);
      expect(reparsed.call_id).toBe(CALL_ID);
    }

    // ---- Assertion 5: both events ts >= topic_changed ts ----
    for (const env of sink) {
      expect(env.ts >= topicChangedTs).toBe(true);
    }

    // ---- Assertion 6: no extraneous staging ids ----
    const seenStagingIds = new Set(
      sink.map((e) => {
        const p = e.payload as ToolCommittedPayload | ToolDiscardedPayload;
        return p.staging_id;
      }),
    );
    expect(seenStagingIds).toEqual(new Set([salmon.staging_id, tuna.staging_id]));
  });
});
