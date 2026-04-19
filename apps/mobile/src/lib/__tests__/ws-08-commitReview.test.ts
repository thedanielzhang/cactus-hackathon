/**
 * WS-08 unit tests for `reviewStagedCall` and the prompt builder.
 *
 * Coverage map (test-plan-design-ws-08.md §"Unit tests"):
 *   U-1 happy-path commit
 *   U-2 happy-path discard
 *   U-3 reasoning-field-first ordering in REVIEW_STAGED_CALL_TOOL
 *   U-4 one-shot negative example present in prompt
 *   U-6 two-option mode rejects hallucinated `defer`
 *   U-9 missing tool call → deterministic fallback
 *   U-10 JSON-in-text → tier-2 extractor lifts; garbage → tier-3 fallback
 *
 * U-5 (defer-carry) is gated behind `ENABLE_DEFER` and intentionally
 * skipped at this pass; the production code is two-option only until
 * the post-CP2 flag flip lands.
 *
 * Per the test plan's non-negotiable constraint: no test reads critic
 * `reason` content for "quality." Reason is asserted only on length,
 * type, or sentinel prefix.
 */

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import {
  FALLBACK_REASON_INVALID_DECISION,
  FALLBACK_REASON_MISSING,
  ONE_SHOT_NEGATIVE_EXAMPLE,
  REVIEW_STAGED_CALL_TOOL,
  buildReviewPrompt,
  reviewStagedCall,
  type LMComplete,
  type LMCompleteResult,
} from "../commitReview.js";
import type {
  ToolStagedPayload,
  TopicChangedPayload,
  UtterancePayload,
} from "@cactus/api-types";

// -----------------------------------------------------------------
// Fixture loading
// -----------------------------------------------------------------

const FIXTURE_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../__fixtures__/commit_review",
);

function loadFixture(name: string): LMCompleteResult {
  const text = readFileSync(`${FIXTURE_DIR}/${name}`, "utf8");
  return JSON.parse(text) as LMCompleteResult;
}

function fakeLm(result: LMCompleteResult): LMComplete {
  return async () => result;
}

// -----------------------------------------------------------------
// Test fixtures (hand-authored)
// -----------------------------------------------------------------

const stagedSalmon: ToolStagedPayload = {
  kind: "tool_staged",
  staging_id: "salmon000001",
  tool: "check_local_inventory",
  args: { item: "salmon" },
  rationale: "speaker asked for salmon",
  tool_kind: "local",
};

const topicQty: TopicChangedPayload = {
  kind: "topic_changed",
  topic_id: "t_qty",
  label: "negotiating quantity",
  prev_topic_id: null,
  confidence: 0.82,
};

const transcriptSalmonConfirm: UtterancePayload[] = [
  {
    kind: "utterance",
    speaker: "self",
    text: "I need salmon for tomorrow",
    confirmed: true,
    ts_started: "2026-04-19T11:00:00.000Z",
    ts_ended: "2026-04-19T11:00:02.500Z",
  },
  {
    kind: "utterance",
    speaker: "self",
    text: "fifteen pounds, sounds good",
    confirmed: true,
    ts_started: "2026-04-19T11:00:05.000Z",
    ts_ended: "2026-04-19T11:00:07.500Z",
  },
];

const transcriptTunaSwitch: UtterancePayload[] = [
  {
    kind: "utterance",
    speaker: "self",
    text: "I need salmon for tomorrow",
    confirmed: true,
    ts_started: "2026-04-19T11:00:00.000Z",
    ts_ended: "2026-04-19T11:00:02.500Z",
  },
  {
    kind: "utterance",
    speaker: "self",
    text: "actually, make that tuna instead",
    confirmed: true,
    ts_started: "2026-04-19T11:00:10.000Z",
    ts_ended: "2026-04-19T11:00:12.700Z",
  },
];

// -----------------------------------------------------------------
// U-1 happy-path commit
// -----------------------------------------------------------------

describe("ws-08 U-1: reviewStagedCall happy-path commit", () => {
  it("returns commit decision with confidence in [0,1] and non-empty reason", async () => {
    const lm = fakeLm(loadFixture("salmon_commit.json"));
    const result = await reviewStagedCall(stagedSalmon, topicQty, transcriptSalmonConfirm, lm);

    expect(result.decision).toBe("commit");
    expect(result.confidence).toBeGreaterThanOrEqual(0);
    expect(result.confidence).toBeLessThanOrEqual(1);
    expect(typeof result.reason).toBe("string");
    expect(result.reason.length).toBeGreaterThan(0);
    // Explicitly do NOT assert on reason text content (autonomy-only).
  });
});

// -----------------------------------------------------------------
// U-2 happy-path discard
// -----------------------------------------------------------------

describe("ws-08 U-2: reviewStagedCall happy-path discard", () => {
  it("returns discard decision when fixture says discard", async () => {
    const lm = fakeLm(loadFixture("salmon_tuna_discard.json"));
    const result = await reviewStagedCall(stagedSalmon, topicQty, transcriptTunaSwitch, lm);

    expect(result.decision).toBe("discard");
    expect(result.confidence).toBeGreaterThanOrEqual(0);
    expect(result.confidence).toBeLessThanOrEqual(1);
  });
});

// -----------------------------------------------------------------
// U-3 reasoning-field-first ordering
// -----------------------------------------------------------------

describe("ws-08 U-3: REVIEW_STAGED_CALL_TOOL field ordering", () => {
  it("declares parameters.properties keys in ['reason','decision','confidence'] order", () => {
    const keys = Object.keys(REVIEW_STAGED_CALL_TOOL.parameters.properties);
    expect(keys).toEqual(["reason", "decision", "confidence"]);
  });

  it("lists `reason` ahead of `decision` in the required array", () => {
    const required = REVIEW_STAGED_CALL_TOOL.parameters.required;
    const reasonIdx = required.indexOf("reason");
    const decisionIdx = required.indexOf("decision");
    expect(reasonIdx).toBeGreaterThanOrEqual(0);
    expect(decisionIdx).toBeGreaterThan(reasonIdx);
  });
});

// -----------------------------------------------------------------
// U-4 one-shot negative example present in prompt
// -----------------------------------------------------------------

describe("ws-08 U-4: one-shot negative example in prompt", () => {
  it("ONE_SHOT_NEGATIVE_EXAMPLE matches the published anchor fixture verbatim", () => {
    const anchor = readFileSync(`${FIXTURE_DIR}/one_shot_negative.txt`, "utf8");
    expect(ONE_SHOT_NEGATIVE_EXAMPLE).toBe(anchor);
  });

  it("buildReviewPrompt emits the salmon→tuna anchor in the system message", () => {
    const messages = buildReviewPrompt(stagedSalmon, topicQty, transcriptSalmonConfirm);
    const system = messages.find((m) => m.role === "system");
    expect(system).toBeDefined();
    expect(system!.content).toContain("salmon");
    expect(system!.content).toContain("tuna");
    expect(system!.content).toContain('"discard"');
    // Substring check against the canonical anchor — guards a future
    // refactor that silently strips the example.
    expect(system!.content).toContain(ONE_SHOT_NEGATIVE_EXAMPLE);
  });

  it("buildReviewPrompt user message embeds the resolved topic label and staged tool name", () => {
    const messages = buildReviewPrompt(stagedSalmon, topicQty, transcriptSalmonConfirm);
    const user = messages.find((m) => m.role === "user");
    expect(user).toBeDefined();
    expect(user!.content).toContain(topicQty.label);
    expect(user!.content).toContain(stagedSalmon.tool);
  });
});

// -----------------------------------------------------------------
// U-6 two-option mode rejects hallucinated `defer`
// -----------------------------------------------------------------

describe("ws-08 U-6: two-option mode coerces hallucinated defer to discard", () => {
  it("hallucinated decision='defer' collapses to deterministic discard", async () => {
    const lm = fakeLm(loadFixture("hallucinated_defer.json"));
    const result = await reviewStagedCall(stagedSalmon, topicQty, transcriptSalmonConfirm, lm);

    expect(result.decision).toBe("discard");
    expect(result.reason).toBe(FALLBACK_REASON_INVALID_DECISION);
    expect(result.confidence).toBe(0);
  });
});

// -----------------------------------------------------------------
// U-9 missing tool call → deterministic fallback
// -----------------------------------------------------------------

describe("ws-08 U-9: missing tool call → deterministic fallback", () => {
  it("returns discard with confidence 0 and sentinel reason when functionCalls is empty and response has no JSON", async () => {
    const lm = fakeLm(loadFixture("missing_tool_call.json"));
    const result = await reviewStagedCall(stagedSalmon, topicQty, transcriptSalmonConfirm, lm);

    expect(result.decision).toBe("discard");
    expect(result.confidence).toBe(0);
    expect(result.reason).toBe(FALLBACK_REASON_MISSING);
  });

  it("does not throw when LM rejects — returns discard with critic_lm_error reason", async () => {
    const lm: LMComplete = async () => {
      throw new Error("kaboom");
    };
    const result = await reviewStagedCall(stagedSalmon, topicQty, transcriptSalmonConfirm, lm);

    expect(result.decision).toBe("discard");
    expect(result.confidence).toBe(0);
    expect(result.reason).toMatch(/^critic_lm_error:/);
  });
});

// -----------------------------------------------------------------
// U-10 3-tier extractor lifts JSON-in-text; garbage rejects
// -----------------------------------------------------------------

describe("ws-08 U-10: 3-tier extractor", () => {
  it("tier 2 lifts a JSON-in-text discard response", async () => {
    const lm = fakeLm(loadFixture("json_in_text.json"));
    const result = await reviewStagedCall(stagedSalmon, topicQty, transcriptTunaSwitch, lm);

    expect(result.decision).toBe("discard");
    // confidence is whatever the embedded JSON said, clamped to [0,1].
    expect(result.confidence).toBeCloseTo(0.7, 5);
  });

  it("tier 3 rejection: garbage with no parseable JSON falls back to discard sentinel", async () => {
    const lm = fakeLm(loadFixture("garbage.json"));
    const result = await reviewStagedCall(stagedSalmon, topicQty, transcriptTunaSwitch, lm);

    expect(result.decision).toBe("discard");
    expect(result.reason).toBe(FALLBACK_REASON_MISSING);
  });

  it("clamps an out-of-range confidence to [0, 1]", async () => {
    const overConfident: LMCompleteResult = {
      response: "",
      functionCalls: [
        {
          name: "review_staged_call",
          arguments: { reason: "ok", decision: "commit", confidence: 4.2 },
        },
      ],
    };
    const result = await reviewStagedCall(
      stagedSalmon,
      topicQty,
      transcriptSalmonConfirm,
      fakeLm(overConfident),
    );
    expect(result.confidence).toBe(1);
    expect(result.decision).toBe("commit");
  });

  it("clamps a negative confidence to 0", async () => {
    const underConfident: LMCompleteResult = {
      response: "",
      functionCalls: [
        {
          name: "review_staged_call",
          arguments: { reason: "ok", decision: "discard", confidence: -1 },
        },
      ],
    };
    const result = await reviewStagedCall(
      stagedSalmon,
      topicQty,
      transcriptTunaSwitch,
      fakeLm(underConfident),
    );
    expect(result.confidence).toBe(0);
  });
});
