/**
 * WS-15 §C-2 — `/infer/llm` request/response Zod contract.
 *
 * Just the schema round-trip — msw-backed fault injection is in §C-2's
 * full body and lands in the next pass once the agent client is real.
 */

import { describe, expect, it } from "vitest";
import {
  CactusLMCompleteResultSchema,
  FunctionCallSchema,
} from "@cactus/api-types/infer";

describe("llm-client contract (C-2 schema slice)", () => {
  it("CactusLMCompleteResult parses a recorded staging response", () => {
    const fixture = {
      response: "Staging check_local_inventory({item:'salmon'})",
      functionCalls: [
        {
          name: "STAGE_CALLS",
          arguments: {
            topic_guess: "negotiating quantity",
            staged_tool_calls: [
              { tool: "check_local_inventory", args: { item: "salmon" } },
            ],
          },
        },
      ],
      thinking: null,
      timeToFirstTokenMs: 234,
      totalTimeMs: 812,
      confidence: 0.89,
    };
    const parsed = CactusLMCompleteResultSchema.parse(fixture);
    expect(parsed.functionCalls?.[0]?.name).toBe("STAGE_CALLS");
  });

  it("CactusLMCompleteResult tolerates missing functionCalls (response-only completion)", () => {
    const minimal = {
      response: "ok",
      timeToFirstTokenMs: 1,
      totalTimeMs: 1,
    };
    expect(() => CactusLMCompleteResultSchema.parse(minimal)).not.toThrow();
  });

  it("FunctionCallSchema requires name + arguments", () => {
    expect(() => FunctionCallSchema.parse({ name: "x" })).toThrow();
    expect(() => FunctionCallSchema.parse({ arguments: {} })).toThrow();
    expect(() =>
      FunctionCallSchema.parse({ name: "x", arguments: {} }),
    ).not.toThrow();
  });
});
