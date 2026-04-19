/**
 * WS-06 / R-05 — `produceStagedCalls`.
 *
 * The boundary the rest of the app sees. `produceStagedCalls` must:
 *
 *   1. Always return `ToolStagedPayload[]` matching the WS-00 schema.
 *   2. Run `analyzeTranscriptHeuristically` first (PRIMARY demo path
 *      per plan.md Phase 2.5; FunctionGemma BFCL Simple is 61.6% per
 *      the model card — too low to ride alone).
 *   3. Optionally invoke FunctionGemma if a `cactusLM` is injected
 *      AND `opts.skipModel !== true`. The LM's role is to **decorate**
 *      the heuristic seeds with richer rationale text on the scripted
 *      path (test-plan §U-4.2) and to tie-break ambiguous turns. If
 *      the LM throws or returns null, the heuristic seeds pass through
 *      unchanged (test-plan §U-4.3 — heuristic fallback).
 *   4. Stamp `staging_id` via `@cactus/api-types` `makeStagingId(call_id,
 *      topic_id, tool, args)` — never hand-roll. Calls are scoped by
 *      `call_id + topic_id`, so the same tool+args under a different
 *      call/topic gets a different id (test-plan §U-4.4).
 *   5. Filter by enabled-tool catalog — disabled tools never reach the
 *      output (R-11 / WS-13 boundary; test-plan §U-3.8 / §I-3).
 *   6. Resolve `tool_kind: "local"|"cloud"` from the catalog's
 *      `kind` field per DEC-001 (NOT from the model — the model has no
 *      reliable view of catalog metadata).
 *
 * Raw FunctionGemma envelopes never leak past this boundary. Downstream
 * (WS-08 commit-review, WS-09 dispatcher) consume only `ToolStagedPayload`.
 */

import {
  type ToolStagedPayload,
  type UtterancePayload,
  type TopicChangedPayload,
  makeStagingId,
} from "@cactus/api-types";

import {
  analyzeTranscriptHeuristically,
  extractLocalAnalysis,
  type CactusLMCompleteResultLike,
  type LocalAnalysisResult,
  type StagedToolCallSeed,
} from "./localAnalysis.js";

import type { ToolCatalogEntry } from "../agent/pipeline.js";

/**
 * Optional LM stub matching the (subset of) `cactus-react-native`'s
 * `CactusLM.complete` we exercise. Production binding is the real
 * Cactus handle bundled at app startup (Phase 1.2 native build); tests
 * inject a fake.
 */
export interface LocalAnalysisCapableLM {
  complete(args: {
    messages: Array<{ role: string; content: string }>;
    options?: Record<string, unknown>;
    tools?: Array<Record<string, unknown>>;
  }): Promise<CactusLMCompleteResultLike | null>;
}

/** Input to {@link produceStagedCalls}. */
export interface ProduceStagedCallsInput {
  /** Required: the call we're staging for; stamped on every staging_id. */
  callId: string;
  /** The call's transcript so far (both speakers, in order). */
  transcript: UtterancePayload[];
  /** Current topic, or `null` if the call has not yet emitted one. */
  currentTopic: TopicChangedPayload | null;
  /** Catalog of tools enabled for this call (R-11 / WS-13). */
  enabledTools: ToolCatalogEntry[];
}

/** Options bag for {@link produceStagedCalls}. */
export interface ProduceStagedCallsOptions {
  /**
   * Optional LM. If absent OR `skipModel === true`, the heuristic
   * primary-path output passes through verbatim (modulo catalog-filter
   * and id-stamping). This is the knob CI / I-4 flips to keep
   * autonomous tests Cactus-free.
   */
  cactusLM?: LocalAnalysisCapableLM;
  /** If true, skip the LM even when one is injected. */
  skipModel?: boolean;
}

/** Output of {@link produceStagedCalls}. */
export interface ProduceStagedCallsResult {
  topic_guess: string;
  staged: ToolStagedPayload[];
}

/** Topic-id used in `makeStagingId` when no topic_changed has fired. */
const DEFAULT_TOPIC_ID = "topic_pending";

/**
 * The agent tick — the function `pipeline.ts` invokes once per
 * confirmed utterance and once per `topic_changed`.
 */
export async function produceStagedCalls(
  input: ProduceStagedCallsInput,
  opts: ProduceStagedCallsOptions = {},
): Promise<ProduceStagedCallsResult> {
  const transcriptText = stringifyTranscript(input.transcript);
  const heuristic = analyzeTranscriptHeuristically(transcriptText);

  let merged: LocalAnalysisResult = heuristic;

  // Optional FunctionGemma decoration. Catches and falls back to the
  // heuristic per test-plan §U-4.3.
  if (opts.cactusLM && !opts.skipModel) {
    try {
      const result = await opts.cactusLM.complete({
        messages: buildLmMessages(transcriptText, input),
        options: {
          temperature: 0,
          topK: 1,
          maxTokens: 220,
          stopSequences: [
            "<start_function_response>",
            "<|im_end|>",
            "<end_of_turn>",
          ],
          forceTools: true,
          enableThinking: false,
        },
      });
      if (result) {
        const lmAnalysis = extractLocalAnalysis(result);
        merged = mergeAnalyses(heuristic, lmAnalysis);
      }
    } catch {
      // Heuristic remains the source of truth.
      merged = heuristic;
    }
  }

  const topicId = input.currentTopic?.topic_id ?? DEFAULT_TOPIC_ID;
  const enabledByName = new Map(input.enabledTools.map((t) => [t.name, t]));

  const staged: ToolStagedPayload[] = [];
  for (const seed of merged.staged_tool_calls) {
    const catalogEntry = enabledByName.get(seed.tool);
    if (!catalogEntry) continue;
    // R-11: enabled-tool filter is enforced here — even if the catalog
    // entry is present but disabled, it should not have been included
    // in `enabledTools`. Defense-in-depth: also accept an `enabled`
    // field if WS-13 starts passing a richer entry.
    const maybeEnabled = (catalogEntry as { enabled?: boolean }).enabled;
    if (maybeEnabled === false) continue;

    const tool_kind = catalogEntry.kind === "cloud" ? "cloud" : "local";
    const staging_id = makeStagingId(
      input.callId,
      topicId,
      seed.tool,
      seed.args,
    );
    staged.push({
      kind: "tool_staged",
      staging_id,
      tool: seed.tool,
      args: seed.args,
      rationale: seed.rationale || "(no rationale)",
      tool_kind,
    });
  }

  return { topic_guess: merged.topic_guess, staged };
}

/**
 * Concatenate the transcript into the canonical model-input form:
 * one line per confirmed utterance, prefixed with the speaker.
 */
function stringifyTranscript(transcript: UtterancePayload[]): string {
  return transcript
    .filter((u) => u.confirmed && u.text)
    .map((u) => `${u.speaker}: ${u.text}`)
    .join("\n");
}

/**
 * Build the LM message array. The system prompt is pinned per plan.md
 * Phase 2.5 (`/no_think`, force-tools posture). The user message
 * carries the transcript + the live tool-list and topic.
 */
function buildLmMessages(
  transcriptText: string,
  input: ProduceStagedCallsInput,
): Array<{ role: string; content: string }> {
  const toolList = input.enabledTools
    .map((t) => `- ${t.name} (${t.kind}): ${t.description}`)
    .join("\n");
  const topicLabel = input.currentTopic?.label ?? "(unknown)";
  return [
    {
      role: "system",
      content:
        "/no_think You are an in-call agent. On each utterance, decide which of the user's enabled tools to STAGE (do not execute). Always call the `stage_calls` tool exactly once.",
    },
    {
      role: "developer",
      content:
        "Output the stage_calls tool ONCE. Schema: { topic_guess: string, staged_tool_calls: [{tool, args, rationale}] }. Stage no calls if none apply. Use only tools from the enabled list.",
    },
    {
      role: "user",
      content: `Topic: ${topicLabel}\nEnabled tools:\n${toolList}\n\nTranscript:\n${transcriptText}`,
    },
  ];
}

/**
 * Merge the heuristic primary output with the LM decoration.
 *
 * Policy (test-plan §U-4.2): heuristic owns `tool` + `args` on the
 * scripted demo path; the LM contributes the `rationale` field when it
 * proposes the same `(tool, args)` tuple. Tools the LM stages but the
 * heuristic didn't are appended too — but only if the catalog allows
 * (filtering happens downstream of this merge in `produceStagedCalls`).
 */
function mergeAnalyses(
  heuristic: LocalAnalysisResult,
  lm: LocalAnalysisResult,
): LocalAnalysisResult {
  const lmIndex = new Map<string, StagedToolCallSeed>();
  for (const lmSeed of lm.staged_tool_calls) {
    lmIndex.set(seedKey(lmSeed), lmSeed);
  }
  const merged: StagedToolCallSeed[] = heuristic.staged_tool_calls.map((h) => {
    const lmMatch = lmIndex.get(seedKey(h));
    if (lmMatch && lmMatch.rationale) {
      return { ...h, rationale: lmMatch.rationale };
    }
    return h;
  });
  // Append LM-only seeds that the heuristic missed (still subject to
  // catalog filter at the boundary).
  const heuristicKeys = new Set(heuristic.staged_tool_calls.map(seedKey));
  for (const lmSeed of lm.staged_tool_calls) {
    if (!heuristicKeys.has(seedKey(lmSeed))) merged.push(lmSeed);
  }
  return {
    topic_guess: heuristic.topic_guess || lm.topic_guess,
    staged_tool_calls: merged,
  };
}

function seedKey(seed: StagedToolCallSeed): string {
  // Cheap structural key. Args are canonicalized by JSON.stringify with
  // a sorted-keys replacer so order-equivalent args collapse.
  return `${seed.tool}:${stableStringify(seed.args)}`;
}

function stableStringify(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(stableStringify).join(",") + "]";
  const keys = Object.keys(v as Record<string, unknown>).sort();
  return (
    "{" +
    keys
      .map(
        (k) =>
          JSON.stringify(k) +
          ":" +
          stableStringify((v as Record<string, unknown>)[k]),
      )
      .join(",") +
    "}"
  );
}
