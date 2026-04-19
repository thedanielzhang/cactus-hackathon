/**
 * WS-06 integration test — `startAgentPipeline` (R-24 + R-05 wired).
 *
 * Replays the salmon-fixture STT segments through the pipeline with
 * an in-memory event sink (test-plan-design-ws-06.md §I-1, §I-4
 * heuristic-only path; §A-1 acceptance derived from same flow).
 *
 * No real Cactus runtime; the STT handle is a fake that mirrors the
 * `replay segments` strategy from §I-1.2 (we don't run STT — we
 * replay known confirmed segments timed to the call), and the LM is
 * skipped (`skipModel: true`).
 */
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import {
  EventEnvelope,
  type ToolStagedPayload,
  type UtterancePayload,
} from "@cactus/api-types";
import { startAgentPipeline } from "../pipeline.js";
import type {
  SttHandle,
  SttConfirmedSegment,
} from "../../lib/streamProcessor.js";

const here = dirname(fileURLToPath(import.meta.url));
const salmonPath = resolve(
  here,
  "../../../../../fixtures/events/salmon.jsonl",
);
const salmonEnvelopes: EventEnvelope[] = readFileSync(salmonPath, "utf8")
  .split("\n")
  .filter((l) => l.trim().length > 0)
  .map((l) => EventEnvelope.parse(JSON.parse(l)));

const aliceUtterances: UtterancePayload[] = salmonEnvelopes
  .filter((e) => e.kind === "utterance")
  .map((e) => e.payload as UtterancePayload)
  .filter((p) => p.speaker === "self");

function makeReplayStt(): SttHandle & {
  emit(seg: SttConfirmedSegment): void;
} {
  let listener: ((seg: SttConfirmedSegment) => void) | null = null;
  return {
    pushFrame: vi.fn(async () => {}),
    onConfirmed(l) {
      listener = l;
      return () => {
        listener = null;
      };
    },
    stop: vi.fn(),
    emit(seg) {
      listener?.(seg);
    },
  };
}

const TOOLS = [
  {
    name: "check_local_inventory",
    kind: "local" as const,
    description: "Check local inventory.",
  },
  {
    name: "log_purchase_to_sheet",
    kind: "cloud" as const,
    description: "Log a purchase.",
  },
  {
    name: "update_local_todo",
    kind: "local" as const,
    description: "Update todo.",
  },
];

describe("WS-06 startAgentPipeline integration (heuristic-only / I-4)", () => {
  it("I-1.5(a)+(b)+(c): emits 4 utterance envelopes and a check_local_inventory tool_staged", async () => {
    const stt = makeReplayStt();
    const sink = vi.fn(async (_env: EventEnvelope) => {});
    const collected: EventEnvelope[] = [];
    sink.mockImplementation(async (env) => {
      collected.push(env);
    });

    const handle = startAgentPipeline({
      callId: "call_salmon_demo",
      speakerLabel: "self",
      tools: TOOLS,
      eventSink: sink,
      sttRef: stt,
      skipModel: true,
      newEventId: (() => {
        let i = 0;
        return () => `evt_${++i}`;
      })(),
      now: () => new Date("2026-04-19T17:00:00Z"),
    });

    // Replay each Alice utterance as a confirmed STT segment, awaiting
    // the pipeline's emit cycle between turns.
    for (const u of aliceUtterances) {
      stt.emit({
        text: u.text,
        ts_started: new Date(u.ts_started),
        ts_ended: new Date(u.ts_ended),
      });
      // Drain microtasks so the async emit + agent-tick chain settles.
      for (let i = 0; i < 6; i++) await Promise.resolve();
    }
    handle.stop();

    // (a) Exactly 5 utterance envelopes, all speaker:"self"
    // (Alice says 5 lines in salmon.jsonl: turns 1, 3, 5, 7, 8.)
    const utteranceEnvs = collected.filter((e) => e.kind === "utterance");
    expect(utteranceEnvs.length).toBe(5);
    for (const env of utteranceEnvs) {
      expect((env.payload as UtterancePayload).speaker).toBe("self");
      expect((env.payload as UtterancePayload).confirmed).toBe(true);
    }

    // (b) At least one tool_staged check_local_inventory.
    const stagedEnvs = collected.filter((e) => e.kind === "tool_staged");
    const stagedPayloads = stagedEnvs.map((e) => e.payload as ToolStagedPayload);
    const checkInv = stagedPayloads.find((p) => p.tool === "check_local_inventory");
    expect(checkInv).toBeDefined();
    expect(checkInv!.args).toEqual({ item: "salmon" });

    // (c) Every emitted envelope parses as EventEnvelope (round-trip).
    for (const env of collected) {
      expect(() => EventEnvelope.parse(JSON.parse(JSON.stringify(env)))).not.toThrow();
    }

    // (d) staging_id values are unique across emitted stages.
    const ids = stagedPayloads.map((p) => p.staging_id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("I-2 topic_changed re-runs the agent tick (injectTopic emits a new tool_staged)", async () => {
    const stt = makeReplayStt();
    const collected: EventEnvelope[] = [];
    const sink = async (env: EventEnvelope) => {
      collected.push(env);
    };
    const handle = startAgentPipeline({
      callId: "call_salmon_demo",
      speakerLabel: "self",
      tools: TOOLS,
      eventSink: sink,
      sttRef: stt,
      skipModel: true,
    });

    // Push a quantity utterance; tick should stage a purchase row.
    stt.emit({
      text: "I need 15 pounds of salmon.",
      ts_started: new Date(),
      ts_ended: new Date(),
    });
    for (let i = 0; i < 6; i++) await Promise.resolve();

    const stagedBefore = collected.filter((e) => e.kind === "tool_staged").length;

    // Inject a topic_changed; the pipeline re-runs the tick. The new
    // staged_id matches the existing one (same args + topic), so dedup
    // should suppress duplicates — but the call did run.
    await handle.injectTopic({
      kind: "topic_changed",
      topic_id: "topic_salmon_qty",
      label: "negotiating qty",
      prev_topic_id: null,
      confidence: 0.9,
    });
    for (let i = 0; i < 6; i++) await Promise.resolve();

    // Now push a follow-up utterance with a price; tick under the new
    // topic_id will produce a NEW staging_id (different topic key).
    stt.emit({
      text: "OK, $7/lb works.",
      ts_started: new Date(),
      ts_ended: new Date(),
    });
    for (let i = 0; i < 6; i++) await Promise.resolve();
    handle.stop();

    const stagedAfter = collected.filter((e) => e.kind === "tool_staged").length;
    expect(stagedAfter).toBeGreaterThan(stagedBefore);
  });

  it("I-3 enabled-tool filter respects catalog (purchase tool disabled)", async () => {
    const stt = makeReplayStt();
    const collected: EventEnvelope[] = [];
    const sink = async (env: EventEnvelope) => {
      collected.push(env);
    };
    const handle = startAgentPipeline({
      callId: "call_salmon_demo",
      speakerLabel: "self",
      tools: TOOLS.filter((t) => t.name !== "log_purchase_to_sheet"),
      eventSink: sink,
      sttRef: stt,
      skipModel: true,
    });

    stt.emit({
      text: "I need 15 pounds of salmon.",
      ts_started: new Date(),
      ts_ended: new Date(),
    });
    for (let i = 0; i < 6; i++) await Promise.resolve();
    handle.stop();

    const stagedPayloads = collected
      .filter((e) => e.kind === "tool_staged")
      .map((e) => e.payload as ToolStagedPayload);
    expect(stagedPayloads.find((p) => p.tool === "log_purchase_to_sheet")).toBeUndefined();
    expect(stagedPayloads.find((p) => p.tool === "check_local_inventory")).toBeDefined();
  });
});
