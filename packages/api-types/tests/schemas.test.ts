/**
 * WS-00 TS schema + staging-id tests.
 *
 * Paired with `cloud_server/tests/test_schemas_round_trip.py`. Both
 * files read the same fixtures at `../fixtures/*.json`; together they
 * deliver the WS-00 acceptance signal.
 */

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  CallEndedPayload,
  CallStartedPayload,
  EVENT_KINDS,
  EventEnvelope,
  TopicChangedPayload,
  ToolCommittedPayload,
  ToolDiscardedPayload,
  ToolResultPayload,
  ToolStagedPayload,
  UtterancePayload,
  makeStagingId,
  canonicalArgsJson,
} from "../src/index.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = resolve(HERE, "../fixtures");

const events: unknown[] = JSON.parse(
  readFileSync(resolve(FIXTURES, "events.json"), "utf-8")
);
const stagingFixtures: Array<{
  call_id: string;
  topic_id: string;
  tool: string;
  args: Record<string, unknown>;
  expected: string;
}> = JSON.parse(readFileSync(resolve(FIXTURES, "staging_ids.json"), "utf-8"));

describe("EventEnvelope", () => {
  it("rejects unknown kind", () => {
    const result = EventEnvelope.safeParse({
      event_id: "e1",
      call_id: "c1",
      kind: "bogus",
      subject: "bogus",
      ts: "2026-04-19T10:00:00Z",
      payload: { kind: "bogus" },
    });
    expect(result.success).toBe(false);
  });

  it("rejects when subject does not equal kind", () => {
    const result = EventEnvelope.safeParse({
      event_id: "e1",
      call_id: "c1",
      kind: "utterance",
      subject: "topic_changed",
      ts: "2026-04-19T10:00:00Z",
      payload: {
        kind: "utterance",
        speaker: "self",
        text: "hi",
        confirmed: true,
        ts_started: "2026-04-19T10:00:00Z",
        ts_ended: "2026-04-19T10:00:01Z",
      },
    });
    expect(result.success).toBe(false);
  });

  it("rejects extra fields (strict)", () => {
    const result = EventEnvelope.safeParse({
      event_id: "e1",
      call_id: "c1",
      kind: "utterance",
      subject: "utterance",
      ts: "2026-04-19T10:00:00Z",
      injected: "foo",
      payload: {
        kind: "utterance",
        speaker: "self",
        text: "hi",
        confirmed: true,
        ts_started: "2026-04-19T10:00:00Z",
        ts_ended: "2026-04-19T10:00:01Z",
      },
    });
    expect(result.success).toBe(false);
  });

  it("accepts envelope with null seq (producer-side)", () => {
    const result = EventEnvelope.safeParse({
      event_id: "e1",
      call_id: "c1",
      kind: "call_started",
      subject: "call_started",
      schema_version: "1",
      seq: null,
      ts: "2026-04-19T10:00:00Z",
      correlation_id: null,
      causation_id: null,
      payload: {
        kind: "call_started",
        caller_id: "alice",
        callee_id: "bob",
      },
    });
    expect(result.success).toBe(true);
  });
});

describe("payload enums", () => {
  it("UtterancePayload rejects bad speaker", () => {
    expect(
      UtterancePayload.safeParse({
        kind: "utterance",
        speaker: "bystander",
        text: "hi",
        confirmed: true,
        ts_started: "2026-04-19T10:00:00Z",
        ts_ended: "2026-04-19T10:00:01Z",
      }).success
    ).toBe(false);
  });

  it("UtterancePayload enforces ts ordering", () => {
    expect(
      UtterancePayload.safeParse({
        kind: "utterance",
        speaker: "self",
        text: "hi",
        confirmed: true,
        ts_started: "2026-04-19T10:00:05Z",
        ts_ended: "2026-04-19T10:00:01Z",
      }).success
    ).toBe(false);
  });

  it("ToolStagedPayload rejects bad tool_kind", () => {
    expect(
      ToolStagedPayload.safeParse({
        kind: "tool_staged",
        staging_id: "abcdef012345",
        tool: "check_local_inventory",
        args: { item: "salmon" },
        rationale: "r",
        tool_kind: "network",
      }).success
    ).toBe(false);
  });

  it("ToolResultPayload rejects bad status", () => {
    expect(
      ToolResultPayload.safeParse({
        kind: "tool_result",
        staging_id: "x",
        status: "pending",
        result: null,
        summary: "s",
      }).success
    ).toBe(false);
  });

  it("CallEndedPayload rejects bad reason", () => {
    expect(
      CallEndedPayload.safeParse({ kind: "call_ended", reason: "bored" }).success
    ).toBe(false);
  });
});

describe("fixtures/events.json", () => {
  it("has one example per kind", () => {
    const kinds = new Set((events as Array<{ kind: string }>).map((e) => e.kind));
    for (const k of EVENT_KINDS) {
      expect(kinds.has(k)).toBe(true);
    }
  });

  it.each(
    (events as Array<{ kind: string }>).map((e) => [e.kind, e] as const)
  )("parses %s fixture via EventEnvelope", (_label, fx) => {
    const result = EventEnvelope.safeParse(fx);
    if (!result.success) {
      throw new Error(
        "fixture failed to parse: " + JSON.stringify(result.error.issues, null, 2)
      );
    }
    expect(result.data.kind).toBe((fx as { kind: string }).kind);
    expect(result.data.subject).toBe(result.data.kind);
  });

  it("round-trips each fixture through Zod unchanged", () => {
    for (const fx of events as Array<Record<string, unknown>>) {
      const parsed = EventEnvelope.parse(fx);
      // Re-serialize; then re-parse — must match.
      const json = JSON.stringify(parsed);
      const reparsed = EventEnvelope.parse(JSON.parse(json));
      expect(reparsed).toEqual(parsed);
    }
  });
});

describe("makeStagingId", () => {
  it("produces 12 hex chars", () => {
    const sid = makeStagingId("c1", "t1", "check_local_inventory", { item: "salmon" });
    expect(sid).toMatch(/^[0-9a-f]{12}$/);
  });

  it("is key-order independent", () => {
    const a = makeStagingId("c", "t", "x", { a: 1, b: 2 });
    const b = makeStagingId("c", "t", "x", { b: 2, a: 1 });
    expect(a).toBe(b);
  });

  it("differs when topic_id changes", () => {
    const a = makeStagingId("c", "t1", "x", { k: 1 });
    const b = makeStagingId("c", "t2", "x", { k: 1 });
    expect(a).not.toBe(b);
  });

  it("canonicalizes non-ASCII via ensure_ascii=false", () => {
    // Sanity: the canonical representation of a non-ASCII string must
    // NOT be `\uXXXX`-escaped — must match Python's ensure_ascii=False.
    const got = canonicalArgsJson({ item: "saumon à la japonaise" });
    expect(got).toBe('{"item":"saumon à la japonaise"}');
  });

  it.each(stagingFixtures.map((f) => [`${f.tool}@${f.topic_id}`, f] as const))(
    "matches pinned expected hex for %s",
    (_label, fx) => {
      const got = makeStagingId(fx.call_id, fx.topic_id, fx.tool, fx.args);
      expect(got).toBe(fx.expected);
    }
  );
});
