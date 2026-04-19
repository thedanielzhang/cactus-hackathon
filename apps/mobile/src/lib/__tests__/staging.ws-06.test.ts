/**
 * WS-06 unit + acceptance tests — `produceStagedCalls` (R-05).
 *
 * Covers test-plan-design-ws-06.md §U-3 (heuristic), §U-4
 * (`produceStagedCalls` boundary), §C-1 (contract), §C-3 (id helper),
 * and §A-1 (acceptance — fixture-driven salmon-script replay).
 */
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

import {
  ToolStagedPayload,
  EventEnvelope,
  makeStagingId,
  type UtterancePayload,
} from "@cactus/api-types";

import {
  produceStagedCalls,
  type LocalAnalysisCapableLM,
} from "../staging.js";
import {
  analyzeTranscriptHeuristically,
  HEURISTIC_RATIONALE,
} from "../localAnalysis.js";
import type { ToolCatalogEntry } from "../../agent/pipeline.js";

const TOOLS: ToolCatalogEntry[] = [
  {
    name: "check_local_inventory",
    kind: "local",
    description: "Check local inventory.",
  },
  {
    name: "log_purchase_to_sheet",
    kind: "cloud",
    description: "Log a purchase to the shared sheet.",
  },
  {
    name: "update_local_todo",
    kind: "local",
    description: "Update on-device todo list.",
  },
  {
    name: "debug_oncall_issue",
    kind: "cloud",
    description: "Look up service incidents.",
  },
  {
    name: "create_google_calendar_event",
    kind: "cloud",
    description: "Create a calendar event.",
  },
];

function utterance(speaker: "self" | "peer", text: string): UtterancePayload {
  return {
    kind: "utterance",
    speaker,
    text,
    confirmed: true,
    ts_started: "2026-04-19T17:00:00Z",
    ts_ended: "2026-04-19T17:00:02Z",
  };
}

// ===================================================================
// U-3 — heuristic primary-path triggers.
// ===================================================================

describe("WS-06 / R-05 analyzeTranscriptHeuristically", () => {
  it("U-3.1 salmon trigger -> check_local_inventory", () => {
    const r = analyzeTranscriptHeuristically(
      "Hey, I need salmon for tomorrow.",
    );
    expect(r.staged_tool_calls.find((s) => s.tool === "check_local_inventory"))
      .toEqual({
        tool: "check_local_inventory",
        args: { item: "salmon" },
        rationale: HEURISTIC_RATIONALE,
      });
  });

  it("U-3.2 quantity + unit-price extraction crystallizes purchase args", () => {
    const r1 = analyzeTranscriptHeuristically("I need 15 pounds of salmon.");
    const log1 = r1.staged_tool_calls.find(
      (s) => s.tool === "log_purchase_to_sheet",
    );
    expect(log1?.args).toEqual({ item: "salmon", qty: 15, unit_price: null });
    const r2 = analyzeTranscriptHeuristically(
      "I need 15 pounds of salmon.\nOK, $7/lb works.",
    );
    const log2 = r2.staged_tool_calls.find(
      (s) => s.tool === "log_purchase_to_sheet",
    );
    expect(log2?.args).toEqual({ item: "salmon", qty: 15, unit_price: 7 });
  });

  it("U-3.3 closing affirmation stages update_local_todo done", () => {
    const r = analyzeTranscriptHeuristically(
      "I need 15 pounds of salmon.\nGreat, thanks Bob.",
    );
    const todo = r.staged_tool_calls.find((s) => s.tool === "update_local_todo");
    expect(todo?.args).toEqual({ item: "buy salmon", status: "done" });
  });

  it("U-3.4 5xx error stages debug_oncall_issue", () => {
    const r = analyzeTranscriptHeuristically(
      "We're seeing a 500 on the checkout service.",
    );
    const dbg = r.staged_tool_calls.find((s) => s.tool === "debug_oncall_issue");
    expect(dbg).toBeDefined();
    expect((dbg!.args.error_text as string)).toMatch(/500/);
    expect(dbg!.args.hypothesis).toBeNull();
  });

  it("U-3.7 empty transcript is a no-op", () => {
    const r = analyzeTranscriptHeuristically("");
    expect(r).toEqual({ topic_guess: "", staged_tool_calls: [] });
  });
});

// ===================================================================
// U-4 — produceStagedCalls boundary.
// ===================================================================

describe("WS-06 / R-05 produceStagedCalls", () => {
  it("U-4.1 heuristic-only path stages check_local_inventory first", async () => {
    const result = await produceStagedCalls({
      callId: "call_test",
      transcript: [utterance("self", "Hey, I need salmon for tomorrow.")],
      currentTopic: null,
      enabledTools: TOOLS,
    });
    const staged = result.staged;
    expect(staged.length).toBeGreaterThan(0);
    expect(staged[0]?.tool).toBe("check_local_inventory");
    expect(staged[0]?.staging_id).toMatch(/^[0-9a-f]{12}$/);
    expect(staged[0]?.rationale).not.toBe("");
    expect(staged[0]?.tool_kind).toBe("local");
  });

  it("U-4.2 LM decoration replaces rationale but preserves tool/args", async () => {
    const lm: LocalAnalysisCapableLM = {
      complete: vi.fn(async () => ({
        response: "",
        functionCalls: [
          {
            name: "stage_calls",
            arguments: {
              topic_guess: "buying salmon",
              staged_tool_calls: [
                {
                  tool: "check_local_inventory",
                  args: { item: "salmon" },
                  rationale: "Buyer asked for salmon for tomorrow.",
                },
              ],
            },
          },
        ],
      })),
    };
    const result = await produceStagedCalls(
      {
        callId: "call_test",
        transcript: [utterance("self", "I need salmon for tomorrow.")],
        currentTopic: null,
        enabledTools: TOOLS,
      },
      { cactusLM: lm },
    );
    const inv = result.staged.find((s) => s.tool === "check_local_inventory");
    expect(inv).toBeDefined();
    expect(inv!.rationale).toBe("Buyer asked for salmon for tomorrow.");
    expect(inv!.args).toEqual({ item: "salmon" });
  });

  it("U-4.3 LM throws -> heuristic fallback", async () => {
    const lm: LocalAnalysisCapableLM = {
      complete: vi.fn(async () => {
        throw new Error("Local model did not return valid JSON.");
      }),
    };
    const result = await produceStagedCalls(
      {
        callId: "call_test",
        transcript: [utterance("self", "I need salmon for tomorrow.")],
        currentTopic: null,
        enabledTools: TOOLS,
      },
      { cactusLM: lm },
    );
    expect(result.staged.find((s) => s.tool === "check_local_inventory")).toBeDefined();
  });

  it("U-4.4 staging_id is call-scoped (different call_id -> different id)", async () => {
    const a = await produceStagedCalls({
      callId: "callA",
      transcript: [utterance("self", "I need salmon for tomorrow.")],
      currentTopic: null,
      enabledTools: TOOLS,
    });
    const b = await produceStagedCalls({
      callId: "callB",
      transcript: [utterance("self", "I need salmon for tomorrow.")],
      currentTopic: null,
      enabledTools: TOOLS,
    });
    expect(a.staged[0]?.staging_id).not.toEqual(b.staged[0]?.staging_id);
  });

  it("U-4.5 staging_id is canonical-args order-independent", () => {
    const id1 = makeStagingId("call_test", "topic_x", "log_purchase_to_sheet", {
      item: "salmon",
      qty: 15,
      unit_price: 7,
    });
    const id2 = makeStagingId("call_test", "topic_x", "log_purchase_to_sheet", {
      unit_price: 7,
      qty: 15,
      item: "salmon",
    });
    expect(id1).toBe(id2);
  });

  it("U-4.6 skipModel:true bypasses the LM entirely", async () => {
    const lm: LocalAnalysisCapableLM = {
      complete: vi.fn(async () => null),
    };
    await produceStagedCalls(
      {
        callId: "call_test",
        transcript: [utterance("self", "I need salmon for tomorrow.")],
        currentTopic: null,
        enabledTools: TOOLS,
      },
      { cactusLM: lm, skipModel: true },
    );
    expect(lm.complete).not.toHaveBeenCalled();
  });

  it("U-3.8 disabled tools are filtered (catalog excludes check_local_inventory)", async () => {
    const result = await produceStagedCalls({
      callId: "call_test",
      transcript: [utterance("self", "I need salmon for tomorrow.")],
      currentTopic: null,
      enabledTools: TOOLS.filter((t) => t.name !== "check_local_inventory"),
    });
    expect(result.staged.find((s) => s.tool === "check_local_inventory")).toBeUndefined();
  });
});

// ===================================================================
// C-1 / C-3 — contract: every staged payload parses as
// `ToolStagedPayloadZ` and `staging_id` flows through the WS-00 helper.
// ===================================================================

describe("WS-06 / R-05 contract", () => {
  it("C-1.1 all staged outputs parse as WS-00 ToolStagedPayload", async () => {
    const inputs = [
      "Hey, I need salmon for tomorrow.",
      "I need 15 pounds of salmon.",
      "OK, $7/lb works.",
      "Great, thanks Bob.",
    ];
    for (const text of inputs) {
      const r = await produceStagedCalls({
        callId: "call_test",
        transcript: [utterance("self", text)],
        currentTopic: null,
        enabledTools: TOOLS,
      });
      for (const staged of r.staged) {
        expect(() => ToolStagedPayload.parse(staged)).not.toThrow();
      }
    }
  });

  it("C-1.2 tool_kind reflects catalog kind (local vs cloud)", async () => {
    const r = await produceStagedCalls({
      callId: "call_test",
      transcript: [utterance("self", "I need 15 pounds of salmon.")],
      currentTopic: null,
      enabledTools: TOOLS,
    });
    const log = r.staged.find((s) => s.tool === "log_purchase_to_sheet");
    expect(log?.tool_kind).toBe("cloud");
    const inv = r.staged.find((s) => s.tool === "check_local_inventory");
    expect(inv?.tool_kind).toBe("local");
  });
});

// ===================================================================
// A-1 — Acceptance: fixture-driven salmon-script replay.
//
// THIS IS THE CRITICAL ACCEPTANCE TEST per workstreams.md §WS-06:
//   "Unit test produceStagedCalls against the salmon transcript fixture;
//    assert staged[0].tool === 'check_local_inventory' at the right turn."
// ===================================================================

describe("WS-06 / R-05 acceptance — salmon.jsonl replay", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const salmonPath = resolve(
    here,
    "../../../../../fixtures/events/salmon.jsonl",
  );
  const lines = readFileSync(salmonPath, "utf8")
    .split("\n")
    .filter((l) => l.trim().length > 0);
  const envelopes = lines.map((l) => EventEnvelope.parse(JSON.parse(l)));
  const utterances: UtterancePayload[] = envelopes
    .filter((e) => e.kind === "utterance")
    .map((e) => e.payload as UtterancePayload);

  it("loads 8 utterance envelopes from the salmon fixture", () => {
    expect(utterances.length).toBe(8);
  });

  it("A-1.3 turn 1 (Alice salmon) -> staged[0].tool === 'check_local_inventory'", async () => {
    const slice = utterances.slice(0, 1);
    const r = await produceStagedCalls({
      callId: "call_salmon_demo",
      transcript: slice,
      currentTopic: null,
      enabledTools: TOOLS,
    });
    expect(r.staged[0]?.tool).toBe("check_local_inventory");
    expect(r.staged[0]?.args).toEqual({ item: "salmon" });
  });

  it("A-1.3 by turn 3 (Alice 15 pounds) -> log_purchase_to_sheet staged with qty:15", async () => {
    const slice = utterances.slice(0, 3);
    const r = await produceStagedCalls({
      callId: "call_salmon_demo",
      transcript: slice,
      currentTopic: null,
      enabledTools: TOOLS,
    });
    const log = r.staged.find((s) => s.tool === "log_purchase_to_sheet");
    expect(log).toBeDefined();
    expect(log!.args.item).toBe("salmon");
    expect(log!.args.qty).toBe(15);
  });

  it("A-1.3 by turn 7 (price agreed) -> log_purchase_to_sheet has unit_price:7", async () => {
    const slice = utterances.slice(0, 7);
    const r = await produceStagedCalls({
      callId: "call_salmon_demo",
      transcript: slice,
      currentTopic: null,
      enabledTools: TOOLS,
    });
    const log = r.staged.find(
      (s) => s.tool === "log_purchase_to_sheet" && s.args.unit_price === 7,
    );
    expect(log).toBeDefined();
    expect(log!.args).toEqual({ item: "salmon", qty: 15, unit_price: 7 });
  });

  it("A-1.3 by turn 8 (closing) -> update_local_todo {status:'done'}", async () => {
    const slice = utterances.slice(0, 8);
    const r = await produceStagedCalls({
      callId: "call_salmon_demo",
      transcript: slice,
      currentTopic: null,
      enabledTools: TOOLS,
    });
    const todo = r.staged.find(
      (s) => s.tool === "update_local_todo" && s.args.status === "done",
    );
    expect(todo).toBeDefined();
    expect(todo!.args).toEqual({ item: "buy salmon", status: "done" });
  });
});
