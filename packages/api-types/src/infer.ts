/**
 * `/infer/llm` + `/infer/stt` Zod request/response schemas — v1
 * (R-04, R-13, R-25, WS-07).
 *
 * Twin of `cloud_server/inference/schemas.py` (Phase 1.2, not in this
 * mocks-only pass). Until the Pydantic side lands the cross-language
 * round-trip is one-sided: TS publishes the contract; Python's stub
 * (`cloud_server/inference/stub.py`) emits dicts that conform to it
 * verbatim. WS-15 imports these schemas to parse responses from the
 * stub server it boots in its CP2-phase dev loop.
 *
 * Design notes (mocks-only scope):
 *  - `CactusLMCompleteResult` is the exact shape iOS's
 *    `CactusLM.complete()` returns through
 *    `sample/sample-app/src/lib/localAnalysis.ts:extractLocalAnalysis`
 *    on iOS. Reusing the shape unchanged is R-13's parity goal: the
 *    desktop client can reuse the iOS pipeline byte-for-byte.
 *  - `functionCalls` is optional because the real engine may emit
 *    `response`-only completions (no tool call); the stub always emits
 *    a one-element `functionCalls` for the salmon-script "negotiating
 *    quantity" moment.
 *  - `thinking` is `null | undefined` — present on the wire as `null`
 *    when `enableThinking:false` was requested (the canonical iOS
 *    request shape per `buildLocalAnalysisRequest`).
 *  - `cloud_handoff` is the optional escape hatch: when on-device
 *    inference fails confidence threshold, the server falls back to
 *    `sample-server/sample_server/backends.py:ClaudeBackend` and tags
 *    the result with a `{kind, reason}` so the client can surface the
 *    handoff in the dashboard timeline (R-13 fallback path).
 *  - `SttResponse` is the per-chunk reply shape on `/infer/stt/ws`
 *    AND the one-shot reply on `POST /infer/stt`. Same parser handles
 *    both — one dependent (WS-15) consumes both surfaces.
 *  - All schemas are NOT `.strict()` — the real engine may add
 *    forward-compatible telemetry fields (e.g., per-token latencies)
 *    that older clients should not reject. The stub matches the
 *    minimum shape; consumers tolerate extras.
 */

import { z } from "zod";

// -----------------------------------------------------------------
// /infer/llm — one-shot completion result (R-05 + R-13 parity).
// -----------------------------------------------------------------

export const FunctionCallSchema = z.object({
  name: z.string(),
  arguments: z.record(z.unknown()),
});
export type FunctionCall = z.infer<typeof FunctionCallSchema>;

export const CloudHandoffSchema = z.object({
  kind: z.string(),
  reason: z.string(),
});
export type CloudHandoff = z.infer<typeof CloudHandoffSchema>;

export const CactusLMCompleteResultSchema = z.object({
  response: z.string(),
  functionCalls: z.array(FunctionCallSchema).optional(),
  thinking: z.string().nullable().optional(),
  timeToFirstTokenMs: z.number(),
  totalTimeMs: z.number(),
  confidence: z.number().optional(),
  cloud_handoff: CloudHandoffSchema.optional(),
});
export type CactusLMCompleteResult = z.infer<typeof CactusLMCompleteResultSchema>;

// -----------------------------------------------------------------
// /infer/stt + /infer/stt/ws — partial / one-shot transcript reply
// (R-04 + R-25). Same shape on both surfaces; consumer parses once.
// -----------------------------------------------------------------

export const SttResponseSchema = z.object({
  confirmed: z.string(),
  pending: z.string(),
  confidence: z.number(),
});
export type SttResponse = z.infer<typeof SttResponseSchema>;
