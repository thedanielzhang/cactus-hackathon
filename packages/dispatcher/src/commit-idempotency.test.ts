/**
 * U2 — Commit idempotency via `staging_id`.
 * test-plan-design-ws-09.md §U2.
 */

import { describe, expect, it, vi } from "vitest";
import type {
  EventEnvelope,
  ToolCommittedPayload,
  ToolDiscardedPayload,
  ToolResultPayload,
  ToolStagedPayload,
} from "@cactus/api-types/events";
import { Dispatcher } from "./dispatcher.js";
import { MockToolExecutor } from "./test-utils.js";

const NOW = "2026-04-19T12:00:00.000Z";

function envelope<P>(
  kind: string,
  seq: number,
  payload: P,
  event_id?: string,
): EventEnvelope {
  return {
    event_id: event_id ?? `${kind}-${seq}`,
    call_id: "call_idem",
    kind: kind as EventEnvelope["kind"],
    subject: kind,
    schema_version: "1",
    seq,
    ts: NOW,
    correlation_id: null,
    causation_id: null,
    payload: payload as EventEnvelope["payload"],
  };
}

const STAGED: ToolStagedPayload = {
  kind: "tool_staged",
  staging_id: "abc123",
  tool: "check_local_inventory",
  args: { item: "salmon" },
  rationale: "buyer asked",
  tool_kind: "local",
};

const COMMITTED: ToolCommittedPayload = {
  kind: "tool_committed",
  staging_id: "abc123",
  tool: "check_local_inventory",
  args: { item: "salmon" },
};

const DISCARDED: ToolDiscardedPayload = {
  kind: "tool_discarded",
  staging_id: "abc123",
  reason: "user changed mind",
};

const RESULT: ToolResultPayload = {
  kind: "tool_result",
  staging_id: "abc123",
  status: "ok",
  result: { qty: 25 },
  summary: "25 lbs in stock",
};

function freshDispatcher(extra: { logger?: { warn: (m: string) => void } } = {}) {
  return new Dispatcher({
    callId: "call_idem",
    executor: new MockToolExecutor({
      // Provide handler so the auto-invoke after commit doesn't blow up.
      check_local_inventory: async () => RESULT,
    }),
    logger: extra.logger,
    now: () => NOW,
    newEventId: () => "synthetic-event-id",
  });
}

describe("U2 commit idempotency", () => {
  it("staged → committed moves the entry; staged becomes empty", () => {
    const d = freshDispatcher();
    d.apply(envelope("tool_staged", 1, STAGED));
    expect(d.getSnapshot().staged).toHaveLength(1);
    d.apply(envelope("tool_committed", 2, COMMITTED));
    const snap = d.getSnapshot();
    expect(snap.staged).toHaveLength(0);
    expect(snap.committed).toHaveLength(1);
    expect(snap.committed[0]!.staging_id).toBe("abc123");
  });

  it("re-applying tool_committed with a fresh seq is a no-op", async () => {
    const d = freshDispatcher();
    d.apply(envelope("tool_staged", 1, STAGED));
    d.apply(envelope("tool_committed", 2, COMMITTED));
    // Wait for the executor microtask so the auto-emitted tool_result
    // lands before the duplicate commit.
    await new Promise((r) => setTimeout(r, 0));
    d.apply(envelope("tool_committed", 99, COMMITTED));
    const snap = d.getSnapshot();
    expect(snap.committed).toHaveLength(1);
    expect(snap.staged).toHaveLength(0);
  });

  it("tool_result attaches to the committed record", async () => {
    const d = new Dispatcher({
      callId: "call_idem",
      // Use a NO-OP executor so the synthetic tool_result is the only one.
      executor: new MockToolExecutor({
        check_local_inventory: () => new Promise(() => {}),
      }),
    });
    d.apply(envelope("tool_staged", 1, STAGED));
    d.apply(envelope("tool_committed", 2, COMMITTED));
    d.apply(envelope("tool_result", 3, RESULT));
    const snap = d.getSnapshot();
    expect(snap.committed[0]!.result).toEqual(RESULT);
  });

  it("re-applying the same tool_result is a no-op", async () => {
    const d = new Dispatcher({
      callId: "call_idem",
      executor: new MockToolExecutor({
        check_local_inventory: () => new Promise(() => {}),
      }),
    });
    d.apply(envelope("tool_staged", 1, STAGED));
    d.apply(envelope("tool_committed", 2, COMMITTED));
    d.apply(envelope("tool_result", 3, RESULT));
    const beforeSnap = d.getSnapshot();
    d.apply(envelope("tool_result", 4, RESULT));
    const afterSnap = d.getSnapshot();
    // committed array identity AND its result identity unchanged.
    expect(afterSnap.committed[0]!.result).toBe(beforeSnap.committed[0]!.result);
  });

  it("discard after commit is a no-op (commit wins)", async () => {
    const d = freshDispatcher();
    d.apply(envelope("tool_staged", 1, STAGED));
    d.apply(envelope("tool_committed", 2, COMMITTED));
    await new Promise((r) => setTimeout(r, 0));
    d.apply(envelope("tool_discarded", 3, DISCARDED));
    const snap = d.getSnapshot();
    expect(snap.committed).toHaveLength(1);
    expect(snap.discarded).toHaveLength(0);
  });

  it("commit after discard is a no-op (discard wins)", () => {
    const d = freshDispatcher();
    d.apply(envelope("tool_staged", 1, STAGED));
    d.apply(envelope("tool_discarded", 2, DISCARDED));
    d.apply(envelope("tool_committed", 3, COMMITTED));
    const snap = d.getSnapshot();
    expect(snap.discarded).toHaveLength(1);
    expect(snap.committed).toHaveLength(0);
    expect(snap.staged).toHaveLength(0);
  });

  it("unknown staging_id on tool_committed warns but doesn't throw", () => {
    const warn = vi.fn();
    const d = freshDispatcher({ logger: { warn } });
    const beforeSnap = d.getSnapshot();
    d.apply(
      envelope("tool_committed", 1, {
        ...COMMITTED,
        staging_id: "unknown999",
      }),
    );
    const afterSnap = d.getSnapshot();
    expect(afterSnap).toBe(beforeSnap); // no state change
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toMatch(/unknown999/);
  });
});
