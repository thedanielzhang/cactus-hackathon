/**
 * WS-06 / R-05 — Local analysis adapter.
 *
 * Cloned + adapted from `voice-agents-hack/sample/sample-app/src/lib/localAnalysis.ts`.
 * Two surfaces:
 *
 *   - `extractLocalAnalysis(result)` — the 3-tier extractor for
 *     FunctionGemma's `STAGE_CALLS_TOOL` output (per workstreams.md
 *     §WS-06: "Reuse `LOCAL_ANALYSIS_TOOL` pattern exactly; define
 *     `STAGE_CALLS_TOOL` with args `{topic_guess, staged_tool_calls}`").
 *
 *   - `analyzeTranscriptHeuristically(transcript)` — the **primary**
 *     demo path per plan.md Phase 2.5 / PRD R-05 risk callout. Hardcoded
 *     trigger phrases for the salmon and on-call demo scripts. Pure TS,
 *     deterministic, no LLM.
 *
 * The 3 extractor tiers (precedence order — sample-app/src/lib/localAnalysis.ts:697-724):
 *   1. `result.functionCalls[0].arguments` — structured tool-call output, preferred.
 *   2. `extractToolCallPayload(result.response)` — regex over
 *      `<start_function_call>...<end_function_call>` raw tags when
 *      Cactus didn't surface a structured `functionCalls` array.
 *   3. `extractFirstJsonObject(result.response)` — last-ditch JSON-in-prose.
 *
 * All three normalize to `{topic_guess: string, staged_tool_calls:
 * StagedToolCallSeed[]}`. Empty / malformed input throws — upstream
 * (`staging.ts -> produceStagedCalls`) catches and falls back to the
 * heuristic path (test-plan §U-2.4 / §U-4.3).
 *
 * The `<escape>...<escape>` quoting convention (carried from the sample)
 * lets the model embed values containing commas, braces, or nested
 * JSON without the brittle `parseToolObject` walker getting confused
 * (test-plan §U-2.6).
 */

/**
 * Minimal Cactus LM result shape we depend on. Mirror of
 * `cactus-react-native`'s `CactusLMCompleteResult` — re-declared here
 * to avoid pulling the native module into autonomous tests
 * (test-plan-design-ws-06.md §A-5).
 */
export interface CactusLMCompleteResultLike {
  response: string;
  functionCalls?: Array<{
    name?: string;
    arguments?: Record<string, unknown>;
  }>;
  /** Free-form fields we don't read (timeToFirstTokenMs, totalTimeMs, etc). */
  [k: string]: unknown;
}

/**
 * One staged-call seed produced by either FunctionGemma or the
 * heuristic. `tool_kind` is NOT set here — it's resolved against the
 * enabled tool catalog at the `produceStagedCalls` boundary so this
 * file stays catalog-free.
 */
export interface StagedToolCallSeed {
  tool: string;
  args: Record<string, unknown>;
  rationale: string;
}

/** Normalized output of {@link extractLocalAnalysis}. */
export interface LocalAnalysisResult {
  topic_guess: string;
  staged_tool_calls: StagedToolCallSeed[];
}

/** Tool name FunctionGemma is prompted to call. */
export const STAGE_CALLS_TOOL_NAME = "stage_calls";

// ===================================================================
// Tier-1: structured `functionCalls[0].arguments`.
// Tier-2: raw `<start_function_call>...<end_function_call>` regex.
// Tier-3: `extractFirstJsonObject` — JSON anywhere in prose.
// ===================================================================

/**
 * Run the 3-tier extractor. Throws if all tiers fail; caller
 * (`produceStagedCalls`) catches and falls back to the heuristic.
 */
export function extractLocalAnalysis(
  result: CactusLMCompleteResultLike,
): LocalAnalysisResult {
  // Tier 1
  const toolPayload = result.functionCalls?.[0]?.arguments;
  if (toolPayload) {
    return normalizeAnalysis(toolPayload);
  }

  // Tier 2
  const rawToolPayload = extractToolCallPayload(result.response);
  if (rawToolPayload) {
    return normalizeAnalysis(rawToolPayload);
  }

  // Tier 3
  return normalizeAnalysis(extractFirstJsonObject(result.response));
}

// ----- Tier-2 implementation: tag-walker carried from sample-app -----

type ParsedToolValue = unknown;
type ParsedToolObject = Record<string, ParsedToolValue>;

function skipWhitespace(text: string, start: number): number {
  let index = start;
  while (index < text.length && /\s/.test(text[index] ?? "")) {
    index += 1;
  }
  return index;
}

function matchQuoteTag(text: string, start: number): string | null {
  if (text.startsWith("<escape>", start)) {
    return "<escape>";
  }
  if (text[start] === '"') {
    return '"';
  }
  return null;
}

function parseQuotedToolString(
  text: string,
  start: number,
): { value: string; nextIndex: number } | null {
  const tag = matchQuoteTag(text, start);
  if (!tag) {
    return null;
  }
  const contentStart = start + tag.length;
  const contentEnd = text.indexOf(tag, contentStart);
  if (contentEnd === -1) {
    return { value: text.slice(contentStart).trim(), nextIndex: text.length };
  }
  return {
    value: text.slice(contentStart, contentEnd),
    nextIndex: contentEnd + tag.length,
  };
}

function parseBareToolToken(
  text: string,
  start: number,
): { value: ParsedToolValue; nextIndex: number } {
  let index = start;
  while (index < text.length && ![",", "}", "]"].includes(text[index] ?? "")) {
    index += 1;
  }
  const token = text.slice(start, index).trim();
  if (!token) {
    return { value: "", nextIndex: index };
  }
  const lower = token.toLowerCase();
  if (lower === "true") return { value: true, nextIndex: index };
  if (lower === "false") return { value: false, nextIndex: index };
  if (lower === "null") return { value: null, nextIndex: index };
  const numeric = Number(token);
  if (!Number.isNaN(numeric) && token === String(numeric)) {
    return { value: numeric, nextIndex: index };
  }
  return { value: token, nextIndex: index };
}

function parseToolValue(
  text: string,
  start: number,
): { value: ParsedToolValue; nextIndex: number } {
  const index = skipWhitespace(text, start);
  if (index >= text.length) return { value: "", nextIndex: index };
  const quoted = parseQuotedToolString(text, index);
  if (quoted) return quoted;
  const current = text[index];
  if (current === "{") return parseToolObject(text, index);
  if (current === "[") return parseToolArray(text, index);
  return parseBareToolToken(text, index);
}

function parseToolArray(
  text: string,
  start: number,
): { value: ParsedToolValue[]; nextIndex: number } {
  const values: ParsedToolValue[] = [];
  let index = start + 1;
  while (index < text.length) {
    index = skipWhitespace(text, index);
    if (index >= text.length) break;
    if (text[index] === "]") return { value: values, nextIndex: index + 1 };
    if (text[index] === ",") {
      index += 1;
      continue;
    }
    const parsed = parseToolValue(text, index);
    values.push(parsed.value);
    index = skipWhitespace(text, parsed.nextIndex);
    if (text[index] === ",") index += 1;
  }
  return { value: values, nextIndex: index };
}

function parseToolKey(
  text: string,
  start: number,
): { key: string; nextIndex: number } {
  let index = skipWhitespace(text, start);
  const quoted = parseQuotedToolString(text, index);
  if (quoted) {
    index = skipWhitespace(text, quoted.nextIndex);
    if (text[index] === ":") index += 1;
    return { key: quoted.value.trim(), nextIndex: index };
  }
  const keyStart = index;
  while (index < text.length && text[index] !== ":") index += 1;
  const key = text.slice(keyStart, index).trim();
  if (text[index] === ":") index += 1;
  return { key, nextIndex: index };
}

function parseToolObject(
  text: string,
  start: number,
): { value: ParsedToolObject; nextIndex: number } {
  const objectValue: ParsedToolObject = {};
  let index = text[start] === "{" ? start + 1 : start;
  while (index < text.length) {
    index = skipWhitespace(text, index);
    if (index >= text.length) break;
    if (text[index] === "}") return { value: objectValue, nextIndex: index + 1 };
    if (text[index] === ",") {
      index += 1;
      continue;
    }
    const { key, nextIndex } = parseToolKey(text, index);
    if (!key) break;
    const parsedValue = parseToolValue(text, nextIndex);
    objectValue[key] = parsedValue.value;
    index = skipWhitespace(text, parsedValue.nextIndex);
    if (text[index] === ",") index += 1;
  }
  return { value: objectValue, nextIndex: index };
}

function extractToolCallContent(response: string): string | null {
  const tagPairs = [
    { start: "<start_function_call>", end: "<end_function_call>" },
    { start: "<|tool_call>", end: "<tool_call|>" },
  ];
  for (const tagPair of tagPairs) {
    const start = response.indexOf(tagPair.start);
    if (start === -1) continue;
    const contentStart = start + tagPair.start.length;
    const end = response.indexOf(tagPair.end, contentStart);
    return end === -1
      ? response.slice(contentStart)
      : response.slice(contentStart, end);
  }
  return null;
}

function extractToolCallPayload(response: string): Record<string, unknown> | null {
  const callContent = extractToolCallContent(response);
  if (!callContent) return null;
  let trimmed = callContent.trimStart();
  while (trimmed.startsWith(":")) trimmed = trimmed.slice(1).trimStart();
  if (!trimmed.startsWith("call:")) return null;
  const nameAndArgs = trimmed.slice("call:".length);
  const argsStart = nameAndArgs.indexOf("{");
  if (argsStart === -1) return null;
  const functionName = nameAndArgs.slice(0, argsStart).trim();
  if (functionName !== STAGE_CALLS_TOOL_NAME) return null;
  return parseToolObject(nameAndArgs.slice(argsStart), 0).value;
}

function extractFirstJsonObject(text: string): Record<string, unknown> {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error("Local model returned an empty response.");
  }
  try {
    return JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    /* keep looking */
  }
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start >= 0 && end > start) {
    return JSON.parse(trimmed.slice(start, end + 1)) as Record<string, unknown>;
  }
  throw new Error("Local model did not return valid JSON.");
}

function normalizeAnalysis(payload: Record<string, unknown>): LocalAnalysisResult {
  const topic =
    typeof payload.topic_guess === "string" ? payload.topic_guess.trim() : "";
  const rawStaged = payload.staged_tool_calls;
  const stagedArray = Array.isArray(rawStaged) ? rawStaged : [];
  const staged: StagedToolCallSeed[] = [];
  for (const entry of stagedArray) {
    if (!entry || typeof entry !== "object") continue;
    const e = entry as Record<string, unknown>;
    const tool = typeof e.tool === "string" ? e.tool.trim() : "";
    if (!tool) continue;
    const args =
      e.args && typeof e.args === "object" && !Array.isArray(e.args)
        ? (e.args as Record<string, unknown>)
        : {};
    const rationale = typeof e.rationale === "string" ? e.rationale : "";
    staged.push({ tool, args, rationale });
  }
  return { topic_guess: topic, staged_tool_calls: staged };
}

// ===================================================================
// Heuristic primary path (plan.md Phase 2.5; PRD R-05 risk-1 mitigation).
//
// Triggers covered by test-plan §U-3.1..U-3.8:
//   - salmon            -> check_local_inventory({item:"salmon"})
//   - "<N> pounds of X" -> log_purchase_to_sheet({item, qty, unit_price:null})
//   - "$P/lb"           -> log_purchase_to_sheet({item, qty, unit_price})
//   - thanks/great/closing token after purchase context
//                       -> update_local_todo({item:"buy <X>", status:"done"})
//   - "5xx on <service>"-> debug_oncall_issue({error_text, hypothesis:null})
//   - "post-mortem at T"-> create_google_calendar_event(...)
//
// Heuristic returns seeds; `produceStagedCalls` filters by enabled-tool
// catalog and stamps `tool_kind` + `staging_id`.
// ===================================================================

/** Defaulting heuristic-rationale string when no model rationale is present. */
export const HEURISTIC_RATIONALE = "heuristic primary-path trigger";

/**
 * Run the heuristic primary path over a full transcript string.
 *
 * The transcript is the concatenation of every utterance (both speakers,
 * in order) joined by newlines — the same format the LM gets. Returning
 * a fresh seed array each call keeps the function stateless (no
 * accumulator); `produceStagedCalls` is responsible for dedup.
 */
export function analyzeTranscriptHeuristically(
  transcript: string,
): LocalAnalysisResult {
  const text = transcript ?? "";
  const lower = text.toLowerCase();
  const staged: StagedToolCallSeed[] = [];
  const topic_guess = guessTopic(text);

  if (!text.trim()) {
    return { topic_guess: "", staged_tool_calls: [] };
  }

  // --- Salmon-script triggers ---

  // 1) Inventory check on "salmon" mention.
  const salmonItem = detectFoodItem(lower);
  if (salmonItem) {
    staged.push({
      tool: "check_local_inventory",
      args: { item: salmonItem },
      rationale: HEURISTIC_RATIONALE,
    });
  }

  // 2) Purchase-log staging once a quantity is known.
  const qtyMatch = lower.match(
    /(\d+(?:\.\d+)?)\s*(?:pound|pounds|lb|lbs|kg|kilo|kilos|kilogram|kilograms)\s+of\s+([a-z][a-z\s]+?)(?:[\.,!\?]|$)/,
  );
  // Generic "<N> <item>" without unit (less specific) — still useful.
  const qtyOnly = qtyMatch
    ? null
    : lower.match(
        /(?:i\s+(?:need|want|will\s+take|'?ll\s+take)|let'?s\s+do)\s+(\d+(?:\.\d+)?)\s+(?:pound|pounds|lb|lbs)?\s*(?:of\s+)?([a-z][a-z\s]+?)(?:[\.,!\?]|$)/,
      );
  const qtyParsed = qtyMatch ?? qtyOnly;
  let purchaseItem: string | undefined;
  let purchaseQty: number | undefined;
  if (qtyParsed) {
    purchaseQty = Number(qtyParsed[1]);
    purchaseItem = (qtyParsed[2] ?? "").trim().split(/\s+/)[0]; // first token
  }

  // 3) Unit-price extraction. "$7/lb", "seven dollars a pound",
  //    "seven per pound", "$7 a pound", etc.
  let unitPrice: number | null = null;
  const dollarSlash = lower.match(/\$\s*(\d+(?:\.\d+)?)\s*(?:\/|\s+(?:a|per)\s+)\s*(?:lb|pound|kg|kilo)/);
  if (dollarSlash) {
    unitPrice = Number(dollarSlash[1]);
  } else {
    const wordPrice = lower.match(
      /\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|twenty)\s+(?:dollars?\s+)?(?:per|a)\s+(?:lb|pound|kg|kilo)\b/,
    );
    if (wordPrice) {
      unitPrice = WORD_NUM[wordPrice[1] ?? ""] ?? null;
    } else {
      // "OK, $7/lb works." or "seven per pound works"
      const bareDollar = lower.match(/\$\s*(\d+(?:\.\d+)?)\s*\b/);
      if (bareDollar && /\b(per|a|\/)\s*(?:lb|pound)\b/.test(lower)) {
        unitPrice = Number(bareDollar[1]);
      }
    }
  }

  // We need at least an item AND a qty to stage a purchase; price is
  // optional (null = pending). Fall back to the salmon item if we
  // detected one but didn't extract a qty-bound item phrase.
  const itemForPurchase = purchaseItem ?? salmonItem;
  if (purchaseQty != null && itemForPurchase) {
    staged.push({
      tool: "log_purchase_to_sheet",
      args: {
        item: itemForPurchase,
        qty: purchaseQty,
        unit_price: unitPrice,
      },
      rationale: HEURISTIC_RATIONALE,
    });
  }

  // 4) Closing-affirmation -> update_local_todo done.
  const isClosing =
    /\b(thanks|thank you|great|perfect|sounds good|see you (tomorrow|later)|appreciate)\b/.test(lower);
  const itemForTodo = itemForPurchase ?? salmonItem;
  if (isClosing && itemForTodo) {
    staged.push({
      tool: "update_local_todo",
      args: { item: `buy ${itemForTodo}`, status: "done" },
      rationale: HEURISTIC_RATIONALE,
    });
  }

  // --- On-call-script triggers ---

  // 5) 5xx error mention -> debug_oncall_issue.
  const errorMatch = lower.match(
    /\b(?:a\s+)?(\d{3})\s+(?:error\s+)?(?:on|in|from|hitting|with)\s+(?:the\s+)?([a-z][a-z\s\-]+?)(?:\s+service)?(?:[\.,!\?]|$)/,
  );
  if (errorMatch && errorMatch[1] && /^[45]\d\d$/.test(errorMatch[1])) {
    const errorText = `${errorMatch[1]} on ${errorMatch[2]?.trim() ?? "service"}${errorMatch[2]?.includes(" service") ? "" : " service"}`;
    staged.push({
      tool: "debug_oncall_issue",
      args: { error_text: errorText, hypothesis: null },
      rationale: HEURISTIC_RATIONALE,
    });
  }

  // 6) Calendar event for post-mortem.
  const pm = lower.match(
    /\b(?:post-?mortem|postmortem|retro|review)\b.*?\b(tomorrow|today|monday|tuesday|wednesday|thursday|friday)?\b.*?\bat\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/,
  );
  if (pm) {
    const start = computePmTime(pm[1] ?? "tomorrow", pm[2] ?? "3", pm[3], pm[4]);
    const end = new Date(start.getTime() + 60 * 60 * 1000);
    staged.push({
      tool: "create_google_calendar_event",
      args: {
        title: "Post-mortem",
        start: start.toISOString(),
        end: end.toISOString(),
      },
      rationale: HEURISTIC_RATIONALE,
    });
  }

  return { topic_guess, staged_tool_calls: staged };
}

/** Approximate per-utterance topic guess (cheap; just a fallback label). */
function guessTopic(text: string): string {
  const lower = text.toLowerCase();
  if (/\bsalmon\b/.test(lower)) return "buying salmon";
  if (/\b(\d{3})\b.*\b(error|service|checkout|api)\b/.test(lower)) return "on-call triage";
  if (/\bpost-?mortem|retro\b/.test(lower)) return "scheduling post-mortem";
  return "";
}

const WORD_NUM: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  fourteen: 14, fifteen: 15, twenty: 20,
};

/** Detect a food item in the demo catalog. Salmon-script + tuna swap. */
function detectFoodItem(lower: string): string | undefined {
  // Order matters: most-recently-mentioned wins for the contradiction
  // case ("I need salmon... actually, make that tuna").
  const itemRe = /\b(salmon|tuna|halibut|cod)\b/g;
  const matches = [...lower.matchAll(itemRe)];
  if (matches.length === 0) return undefined;
  return matches[matches.length - 1]?.[1];
}

/** Compute the post-mortem Date from words. Uses the system clock. */
function computePmTime(
  day: string,
  hour: string,
  minute: string | undefined,
  meridiem: string | undefined,
): Date {
  const now = new Date();
  const target = new Date(now);
  // day offset
  if (day === "today") {
    /* noop */
  } else if (day === "tomorrow") {
    target.setDate(target.getDate() + 1);
  } else {
    // weekday — find the next occurrence
    const days = [
      "sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday",
    ];
    const idx = days.indexOf(day);
    if (idx >= 0) {
      const delta = (idx - target.getDay() + 7) % 7 || 7;
      target.setDate(target.getDate() + delta);
    }
  }
  let h = parseInt(hour, 10);
  if (Number.isNaN(h)) h = 15;
  const isPm = (meridiem ?? "pm").toLowerCase() === "pm";
  if (isPm && h < 12) h += 12;
  if (!isPm && h === 12) h = 0;
  target.setHours(h);
  target.setMinutes(minute ? parseInt(minute, 10) : 0);
  target.setSeconds(0);
  target.setMilliseconds(0);
  return target;
}
