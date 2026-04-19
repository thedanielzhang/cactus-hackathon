/**
 * WS-07 cross-language consumer-contract tests.
 *
 * These tests parse Python-emitted fixture JSON (from
 * `cloud_server/tests/fixtures/llm_response_stub.json` and the
 * StubSttEngine's per-chunk reply) using the Zod schemas in
 * `../src/infer.ts`. If WS-07 renames `confirmed`/`pending`/`confidence`
 * or alters the `CactusLMCompleteResult` shape, this test fails in
 * WS-15's CI before WS-07 merges — the regression hook called out in
 * `test-plan-design-ws-07.md` §"WS-07 → WS-06/WS-15 regression".
 *
 * Twin Python fixture: `cloud_server/tests/fixtures/llm_response_stub.json`
 * — the file ends up duplicated here only because vitest can't reach
 * across packages cleanly without the dist build. The Python unit-test
 * `test_stub_llm_complete_matches_fixture` keeps the two copies in
 * lock-step (it asserts the Python stub returns a dict equal to its
 * own fixture; the file regen script copies fixtures across packages).
 */

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  CactusLMCompleteResultSchema,
  SttResponseSchema,
} from "../src/infer.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = resolve(HERE, "../fixtures");

describe("WS-07 cross-language consumer contract", () => {
  it("parses the Python stub LLM response fixture", () => {
    const raw = readFileSync(resolve(FIXTURES, "llm_response_stub.json"), "utf-8");
    const json = JSON.parse(raw);
    const result = CactusLMCompleteResultSchema.parse(json);
    expect(result.response).toBe("");
    expect(result.functionCalls).toBeDefined();
    expect(result.functionCalls?.[0].name).toBe("STAGE_CALLS");
    // Optional `thinking` is null on the wire when iOS request had
    // `enableThinking:false`; Zod schema permits null | undefined.
    expect(result.thinking).toBeNull();
    // `cloud_handoff` absent → undefined.
    expect(result.cloud_handoff).toBeUndefined();
  });

  it("parses a partial /infer/stt/ws chunk reply", () => {
    const raw = readFileSync(resolve(FIXTURES, "stt_partial_chunk1.json"), "utf-8");
    const reply = SttResponseSchema.parse(JSON.parse(raw));
    expect(reply.pending).toBe("I need");
    expect(reply.confirmed).toBe("");
    expect(reply.confidence).toBeCloseTo(0.4, 2);
  });

  it("parses the finalized /infer/stt/ws reply (chunk-4 of stub script)", () => {
    const raw = readFileSync(resolve(FIXTURES, "stt_finalized.json"), "utf-8");
    const reply = SttResponseSchema.parse(JSON.parse(raw));
    expect(reply.confirmed).toBe("I need 15 pounds of salmon");
    expect(reply.pending).toBe("");
    expect(reply.confidence).toBeGreaterThan(0.9);
  });

  it("rejects a stt reply missing `confidence`", () => {
    const bad = { confirmed: "", pending: "I need" };
    expect(() => SttResponseSchema.parse(bad)).toThrow();
  });

  it("rejects an LLM result missing `timeToFirstTokenMs`", () => {
    const bad = {
      response: "",
      totalTimeMs: 100,
    };
    expect(() => CactusLMCompleteResultSchema.parse(bad)).toThrow();
  });
});
