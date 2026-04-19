/**
 * U5 — Event ordering / sequence gaps.
 * test-plan-design-ws-09.md §U5.
 */

import { describe, expect, it } from "vitest";
import type { EventEnvelope, UtterancePayload } from "@cactus/api-types/events";
import { Dispatcher } from "./dispatcher.js";
import { MockToolExecutor } from "./test-utils.js";

const NOW = "2026-04-19T12:00:00.000Z";

function utterance(seq: number | null, text: string): EventEnvelope {
  const payload: UtterancePayload = {
    kind: "utterance",
    speaker: "self",
    text,
    confirmed: true,
    ts_started: NOW,
    ts_ended: NOW,
  };
  return {
    event_id: `u-${seq ?? "x"}-${text}`,
    call_id: "call_ordering",
    kind: "utterance",
    subject: "utterance",
    schema_version: "1",
    seq,
    ts: NOW,
    correlation_id: null,
    causation_id: null,
    payload,
  };
}

function freshDispatcher() {
  return new Dispatcher({
    callId: "call_ordering",
    executor: new MockToolExecutor({}),
  });
}

describe("U5 ordering", () => {
  it("contiguous in-order seqs apply directly", () => {
    const d = freshDispatcher();
    d.apply(utterance(1, "a"));
    d.apply(utterance(2, "b"));
    d.apply(utterance(3, "c"));
    expect(d.getSnapshot().utterances.map((u) => u.text)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  it("out-of-order arrival buffers the early future event until the gap closes", () => {
    const d = freshDispatcher();
    d.apply(utterance(1, "a"));
    // seq 3 arrives before seq 2 — must buffer.
    d.apply(utterance(3, "c"));
    expect(d.getSnapshot().utterances.map((u) => u.text)).toEqual(["a"]);
    // seq 2 arrives — both 2 and the buffered 3 should drain.
    d.apply(utterance(2, "b"));
    expect(d.getSnapshot().utterances.map((u) => u.text)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  it("multiple-gap buffers drain in order", () => {
    const d = freshDispatcher();
    d.apply(utterance(1, "a"));
    d.apply(utterance(5, "e"));
    d.apply(utterance(4, "d"));
    d.apply(utterance(3, "c"));
    expect(d.getSnapshot().utterances.map((u) => u.text)).toEqual(["a"]);
    d.apply(utterance(2, "b"));
    expect(d.getSnapshot().utterances.map((u) => u.text)).toEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
    ]);
  });

  it("duplicate seq is idempotent — applied once", () => {
    const d = freshDispatcher();
    d.apply(utterance(1, "a"));
    d.apply(utterance(1, "a-again"));
    expect(d.getSnapshot().utterances.map((u) => u.text)).toEqual(["a"]);
  });

  it("null-seq envelopes apply immediately and don't break ordering", () => {
    // DEC-005: client-side append before DB assignment carries seq=null.
    const d = freshDispatcher();
    d.apply(utterance(1, "a"));
    d.apply(utterance(null, "client-emitted"));
    d.apply(utterance(2, "b"));
    expect(d.getSnapshot().utterances.map((u) => u.text)).toEqual([
      "a",
      "client-emitted",
      "b",
    ]);
  });
});
