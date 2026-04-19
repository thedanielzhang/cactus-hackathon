/**
 * WS-08 / R-08 + R-26 — Commit-review (Phase 1.2 implementation).
 *
 * Loads conceptually as a SECOND on-device Gemma (plain Gemma-3 270M base,
 * stepping up to Gemma-3/4 1B if memory permits) loaded alongside
 * FunctionGemma in the same Cactus runtime owned by WS-06. The Cactus
 * runtime instance itself is a process-coupling with WS-06; this module
 * does not own runtime init/teardown — it accepts a `LMComplete` callable
 * via dependency injection so:
 *
 *   1. Tests can substitute a `MockCactusLM` that replays recorded
 *      JSON fixtures without touching the dylib (test-plan-design-ws-08
 *      §"Unit tests" + §I-1).
 *   2. The WS-06 owner picks the actual Cactus loader call without WS-08
 *      reaching into runtime init code (avoids the SHARED-EDIT RISK
 *      flagged in the team-lead notes).
 *   3. The dual-resident vs time-slice configuration (R-26 day-1
 *      benchmark outcome) is a one-line swap of which lm callable is
 *      injected — the prompt + extractor logic is unchanged.
 *
 * Prompt design (per implementation-research-web-cactus.md §R-08):
 *   - `REVIEW_STAGED_CALL_TOOL` declares args in this exact order:
 *       reason  (string) — emitted FIRST so the model commits to a
 *                          rationale before the decision token.
 *       decision (enum)  — commit | discard.
 *       confidence (number) — clamped to [0, 1] by the extractor.
 *     `defer` is added as a third decision variant only after CP2 is
 *     green (gated behind `ENABLE_DEFER`).
 *   - One-shot negative example (salmon → tuna contradiction) anchored
 *     in the prompt body to bias the critic toward discarding stale
 *     staged calls rather than defaulting to commit (tiny-critic
 *     commit-bias risk).
 *
 * Extractor pipeline (3-tier, mirrors localAnalysis.ts):
 *   tier 1: `result.functionCalls?.[0]?.arguments` — preferred path.
 *   tier 2: JSON-in-text — best-effort `JSON.parse` of a brace-delimited
 *           substring of `result.response`.
 *   tier 3: deterministic fallback — `discard` with `confidence: 0`,
 *           `reason: "critic_missing_tool_call"` (per U-9; guards
 *           against the 270M critic omitting the tool call entirely).
 */

import type {
  ToolStagedPayload,
  TopicChangedPayload,
  UtterancePayload,
} from "@cactus/api-types";

// -----------------------------------------------------------------
// Public types
// -----------------------------------------------------------------

/**
 * Result shape returned by `reviewStagedCall`. 2-option at CP2; `defer`
 * is added as a third variant post-CP2 behind the `ENABLE_DEFER` flag
 * (see test-plan-design-ws-08.md §U-5 / §U-6). Downstream should
 * tolerate only `"commit" | "discard"` until that flag flips.
 */
export interface CommitReviewResult {
  /** Decision keyed off the reasoning field that precedes it. */
  decision: "commit" | "discard";
  /** Model-reported confidence, clamped to [0, 1] by the extractor. */
  confidence: number;
  /**
   * Free-text rationale from the critic. Tests never assert on content
   * (autonomy-only, no human judgment — see test-plan-design-ws-08.md
   * §"Non-negotiable test constraints").
   */
  reason: string;
}

/**
 * Subset of `CactusLMCompleteResult` (from R-13 / WS-07) that the
 * commit-review pass actually consumes. Kept narrow so tests can build
 * conformant fakes without depending on the full Cactus SDK type.
 *
 * Real Cactus SDK shape (per `sample-app/src/lib/localAnalysis.ts` and
 * R-13 contract):
 *   { response: string; functionCalls?: Array<{name, arguments}>;
 *     thinking?: string|null; timeToFirstTokenMs?: number;
 *     totalTimeMs?: number; confidence?: number; cloud_handoff?: ...; }
 */
export interface LMCompleteResult {
  response: string;
  functionCalls?: Array<{ name: string; arguments: unknown }>;
  thinking?: string | null;
  timeToFirstTokenMs?: number;
  totalTimeMs?: number;
  confidence?: number;
}

/**
 * `CactusLM.complete`-shaped callable. The seam between WS-08 and the
 * Cactus runtime instance owned by WS-06.
 *
 * Real wiring (Phase 1.2 device path, NOT in this file):
 *
 *   const lm: LMComplete = async (req) =>
 *     cactusLm.complete(req.messages, {
 *       tools: req.tools,
 *       temperature: 0,
 *       topK: 1,
 *       forceTools: true,
 *       enableThinking: false,
 *       stopSequences: ['<start_function_response>', '<|im_end|>', '<end_of_turn>'],
 *     });
 *
 * Tests inject a `MockCactusLM` returning recorded fixtures.
 */
export type LMComplete = (req: {
  messages: Array<{ role: string; content: string }>;
  tools: Array<unknown>;
}) => Promise<LMCompleteResult>;

/**
 * Tool definition consumed by `CactusLM.complete`. Field order in
 * `parameters.properties` is contract-asserted by U-3:
 *   ["reason", "decision", "confidence"]
 * Object key insertion order is preserved by V8/Hermes for string keys
 * (ES2015 spec). Do NOT alphabetize this object — the order IS the spec.
 */
export const REVIEW_STAGED_CALL_TOOL = {
  name: "review_staged_call",
  description:
    "Review a single staged tool call at the topic boundary. Decide whether the call should commit (the staging is still consistent with the resolved topic) or discard (the staging was contradicted, superseded, or never confirmed).",
  parameters: {
    type: "object",
    properties: {
      reason: {
        type: "string",
        description:
          "Brief rationale (1-2 sentences) anchored in transcript evidence. Emitted before `decision` so the model commits to a rationale first.",
      },
      decision: {
        type: "string",
        enum: ["commit", "discard"],
        description:
          "`commit` if the staging is still consistent with the resolved topic; `discard` if it was contradicted or superseded.",
      },
      confidence: {
        type: "number",
        description:
          "Self-reported confidence in [0, 1]. Clamped by the extractor.",
      },
    },
    required: ["reason", "decision", "confidence"],
  },
} as const;

// -----------------------------------------------------------------
// One-shot negative example (anti-commit-bias anchor)
// -----------------------------------------------------------------

/**
 * Salmon → tuna contradiction one-shot. Pinned literal — guards against
 * a future refactor silently dropping the anti-commit-bias anchor (per
 * test-plan-design-ws-08.md §U-4).
 */
export const ONE_SHOT_NEGATIVE_EXAMPLE = `EXAMPLE — discard a contradicted staging:
Resolved topic: "negotiating quantity"
Staged call: check_local_inventory({"item": "salmon"})
Transcript:
- self: "I need salmon for tomorrow"
- self: "actually, make that tuna instead"
- self: "fifteen pounds of tuna"
Critic output:
{
  "reason": "Speaker explicitly superseded salmon with tuna within the same topic; the salmon staging is stale.",
  "decision": "discard",
  "confidence": 0.95
}
`;

// -----------------------------------------------------------------
// Prompt builder
// -----------------------------------------------------------------

/**
 * Build the message array passed to `lm.complete`.
 *
 * Returns the full prompt context the critic sees: a system message
 * pinning the task + the one-shot negative example, plus a user message
 * carrying the resolved topic, the staged call, and the transcript
 * slice for the just-ended topic.
 *
 * Exported so U-3 / U-4 can introspect the prompt without invoking the
 * critic.
 */
export function buildReviewPrompt(
  staged: ToolStagedPayload,
  resolvedTopic: TopicChangedPayload,
  transcript: UtterancePayload[],
): Array<{ role: string; content: string }> {
  const transcriptText = transcript
    .map((u) => `- ${u.speaker}: "${u.text}"`)
    .join("\n");

  const stagedJson = JSON.stringify(
    {
      tool: staged.tool,
      args: staged.args,
      rationale: staged.rationale,
    },
    null,
    0,
  );

  const system = `You are the commit-review critic. At each topic boundary, you decide whether each staged tool call should commit or be discarded based on whether the topic's transcript evidence still supports it.

Output the JSON tool call \`review_staged_call\` with fields in this exact order:
  1. \`reason\`: brief rationale grounded in transcript evidence.
  2. \`decision\`: "commit" or "discard".
  3. \`confidence\`: a number in [0, 1].

Bias toward DISCARD when the speaker contradicts, supersedes, or never confirms the staged call's args. Only commit if the resolved topic still cleanly supports the staging.

${ONE_SHOT_NEGATIVE_EXAMPLE}`;

  const user = `Resolved topic: "${resolvedTopic.label}" (id: ${resolvedTopic.topic_id})
Staged call: ${stagedJson}
Transcript for this topic:
${transcriptText}

Emit the \`review_staged_call\` tool call now.`;

  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

// -----------------------------------------------------------------
// Extractor (3-tier) + deterministic fallback
// -----------------------------------------------------------------

/**
 * Sentinel reasons emitted by the deterministic fallback paths. Tests
 * do not assert on free-text reason content but DO assert on these
 * sentinel prefixes.
 */
export const FALLBACK_REASON_MISSING = "critic_missing_tool_call";
export const FALLBACK_REASON_INVALID_DECISION =
  "critic_invalid_decision_coerced_to_discard";

interface RawCriticArgs {
  reason?: unknown;
  decision?: unknown;
  confidence?: unknown;
}

/**
 * Try tier 1 → tier 2 of the extractor pipeline. Returns `null` if
 * neither tier surfaces a usable args object; caller handles the
 * deterministic fallback (tier 3).
 */
function extractRawArgs(result: LMCompleteResult): RawCriticArgs | null {
  // Tier 1 — preferred: structured `functionCalls` shape from Cactus SDK.
  const fc = result.functionCalls?.[0];
  if (fc && fc.name === REVIEW_STAGED_CALL_TOOL.name) {
    const args = fc.arguments;
    if (args && typeof args === "object") {
      return args as RawCriticArgs;
    }
  }

  // Tier 2 — best-effort: JSON-in-text. The 270M critic occasionally
  // emits the args as a free-JSON object inside `response` instead of
  // through the `functionCalls` path. Lift the first brace-delimited
  // substring and try `JSON.parse`.
  const text = result.response ?? "";
  const open = text.indexOf("{");
  const close = text.lastIndexOf("}");
  if (open >= 0 && close > open) {
    const candidate = text.slice(open, close + 1);
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object") {
        return parsed as RawCriticArgs;
      }
    } catch {
      /* fall through to tier 3 */
    }
  }

  return null;
}

/** Clamp any number-ish value to `[0, 1]`. NaN / non-finite → 0. */
function clampConfidence(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

/**
 * Coerce a raw extractor output into a `CommitReviewResult`. Applies
 * U-6 (invalid decision → deterministic discard) and U-9 contract.
 */
function coerceResult(raw: RawCriticArgs | null): CommitReviewResult {
  if (raw === null) {
    // Tier 3 — deterministic fallback per U-9.
    return {
      decision: "discard",
      confidence: 0,
      reason: FALLBACK_REASON_MISSING,
    };
  }

  const reason =
    typeof raw.reason === "string" && raw.reason.length > 0
      ? raw.reason
      : "critic_empty_reason";
  const confidence = clampConfidence(raw.confidence);

  if (raw.decision === "commit" || raw.decision === "discard") {
    return { decision: raw.decision, confidence, reason };
  }

  // U-6: any decision token that isn't `commit` or `discard` (including
  // a hallucinated `defer` while the 2-option mode is active) collapses
  // to a deterministic `discard` with a sentinel reason.
  return {
    decision: "discard",
    confidence: 0,
    reason: FALLBACK_REASON_INVALID_DECISION,
  };
}

// -----------------------------------------------------------------
// Public entry point
// -----------------------------------------------------------------

/**
 * Review a single staged tool call at the topic boundary.
 *
 * @param staged          The staged tool call to review.
 * @param resolvedTopic   The topic that just closed.
 * @param transcript      Transcript slice for the just-ended topic.
 * @param lm              `CactusLM.complete`-shaped callable. Required.
 *                        The default factory is intentionally absent —
 *                        callers (real on-device pipeline OR tests)
 *                        must explicitly inject the LM so this module
 *                        does not own Cactus runtime init/teardown
 *                        (shared-process coupling with WS-06).
 *
 * Never throws under normal operation. Malformed critic output is
 * coerced to a deterministic `discard` fallback so the surrounding
 * commit-loop never crashes mid-batch.
 */
export async function reviewStagedCall(
  staged: ToolStagedPayload,
  resolvedTopic: TopicChangedPayload,
  transcript: UtterancePayload[],
  lm: LMComplete,
): Promise<CommitReviewResult> {
  const messages = buildReviewPrompt(staged, resolvedTopic, transcript);

  let raw: LMCompleteResult;
  try {
    raw = await lm({ messages, tools: [REVIEW_STAGED_CALL_TOOL] });
  } catch (err) {
    // LM failure is converted into a deterministic discard so the
    // commit-loop can continue. The surrounding loop (commit-loop.ts)
    // will additionally tag the reason with `critic_error:` per I-3.
    return {
      decision: "discard",
      confidence: 0,
      reason: `critic_lm_error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  return coerceResult(extractRawArgs(raw));
}
