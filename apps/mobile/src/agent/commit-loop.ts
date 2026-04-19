/**
 * WS-08 / R-08 — Commit-loop (Phase 1.2 implementation).
 *
 * Topic-boundary commit-review driver. Wires `reviewStagedCall`
 * (commitReview.ts) to a WS-09 dispatcher and emits `tool_committed` /
 * `tool_discarded` envelopes via an injected `EventSink`.
 *
 * Two activation paths:
 *
 *   1. **Subscription path** — `runCommitLoop` calls
 *      `dispatcher.subscribe(listener)` and inspects `getSnapshot()`
 *      on every notification to detect a `topic` transition. When the
 *      topic id changes from `prev` (non-null) to `next` (any), the
 *      loop reviews the staged buffer for `prev`. This is the path the
 *      real dispatcher's event-stream apply will trigger when WS-09
 *      lands its real reducer in Phase 1.2.
 *
 *   2. **Direct invocation path** — the returned handle exposes
 *      `handleTopicChange(prevTopic, nextTopic?)` so integration tests
 *      can trigger reviews deterministically without seeding state
 *      transitions through the mock dispatcher's `__setState` hook.
 *      Tests use this; production code does not.
 *
 * Behavior contract (test-plan-design-ws-08.md):
 *   - U-7: per-staged-call review; one commit/discard emit per staging.
 *   - U-8: idempotency — replayed `topic_changed` does not double-emit.
 *          Dedup is keyed by `staging_id` in a per-loop set.
 *   - I-2: empty staged buffer → no LM invocations, no emits.
 *   - I-3: LM failure → tagged `tool_discarded` with reason prefix
 *          `critic_error:`; loop continues. (`reviewStagedCall` itself
 *          tags `critic_lm_error:`; the commit-loop wraps this in the
 *          `critic_error:` envelope-side prefix for downstream parsing.)
 */

import type {
  EventEnvelope,
  EventKind,
  ToolCommittedPayload,
  ToolDiscardedPayload,
  ToolStagedPayload,
  TopicChangedPayload,
  UtterancePayload,
} from "@cactus/api-types";
import {
  reviewStagedCall,
  type CommitReviewResult,
  type LMComplete,
} from "../lib/commitReview.js";

// -----------------------------------------------------------------
// Public types
// -----------------------------------------------------------------

/**
 * Minimum dispatcher surface the commit-loop needs. Compatible with both
 * the real `Dispatcher` (WS-09, Phase 1.2) and `createMockDispatcher`
 * from `@cactus/dispatcher/test-utils`.
 *
 * `getSnapshot` is consulted on each subscription tick to detect topic
 * transitions and to get the active transcript slice. `getStagedForTopic`
 * is the WS-09-published consumer hook for R-08 (test-plan §C-4).
 *
 * Optional `emitCommit`/`emitDiscard` paths: if WS-09 chooses to publish
 * named emit methods (test-plan §C-5), commit-loop will prefer them over
 * the `eventSink` callback. Until WS-09 lands them, `eventSink` is the
 * single emit path.
 */
export interface CommitLoopDispatcher {
  getSnapshot(): {
    topic: TopicChangedPayload | null;
    utterances: UtterancePayload[];
    staged: ToolStagedPayload[];
  };
  subscribe(listener: () => void): () => void;
  getStagedForTopic(topicId: string): ToolStagedPayload[];
  emitCommit?(envelope: EventEnvelope): Promise<void>;
  emitDiscard?(envelope: EventEnvelope): Promise<void>;
}

/**
 * Event sink used by the commit-loop to append its emitted envelopes
 * (typically to the cloud event log via `POST /calls/:id/events`,
 * or — under tests — to an in-memory capture list). Kept framework-free
 * so both iOS and desktop can inject their own platform adapter.
 */
export type EventSink = (env: EventEnvelope) => Promise<void>;

/**
 * Handle returned by {@link runCommitLoop}. `stop()` unsubscribes from
 * topic events and abandons any in-flight review without emitting.
 *
 * `handleTopicChange` is the direct-invocation path — used by
 * integration tests (I-1..I-4) to deterministically drive a topic
 * transition without seeding the dispatcher's internal state machine.
 * Production code does not call this; the subscription path drives it.
 */
export interface CommitLoopHandle {
  stop(): void;
  handleTopicChange(
    prevTopic: TopicChangedPayload,
    nextTopic?: TopicChangedPayload | null,
  ): Promise<void>;
}

export interface RunCommitLoopOptions {
  /** WS-09 dispatcher (or test mock) the loop reads staged buffers from. */
  dispatcher: CommitLoopDispatcher;
  /**
   * Where emitted `tool_committed` / `tool_discarded` envelopes land.
   * In production: appends to `POST /calls/:id/events`. In tests: a
   * capture list.
   */
  eventSink: EventSink;
  /**
   * `CactusLM.complete`-shaped callable for the second on-device Gemma.
   * Required — this module never reaches into Cactus runtime init.
   */
  lm: LMComplete;
  /** call_id stamped on emitted envelopes. */
  callId: string;
  /**
   * Optional id factory for `event_id` / `ts` on emitted envelopes.
   * Defaults to `crypto.randomUUID()` + `new Date().toISOString()`.
   * Tests that need deterministic ids inject a fake.
   */
  now?: () => string;
  newEventId?: () => string;
}

// -----------------------------------------------------------------
// Envelope builders (kind/subject/payload.kind invariants per WS-00)
// -----------------------------------------------------------------

const KIND_TOOL_COMMITTED = "tool_committed" satisfies EventKind;
const KIND_TOOL_DISCARDED = "tool_discarded" satisfies EventKind;

/**
 * Default `event_id` factory. Uses `crypto.randomUUID()` when available
 * (Node 19+, modern browsers, RN ≥ 0.73 with hermes), else falls back
 * to a millisecond+random hybrid. Sufficient for the demo; production
 * code that needs UUIDv4 guarantees should inject `newEventId`.
 */
function defaultNewEventId(): string {
  const g = globalThis as { crypto?: { randomUUID?: () => string } };
  if (g.crypto?.randomUUID) return g.crypto.randomUUID();
  return `evt_${Date.now()}_${Math.floor(Math.random() * 1e9).toString(36)}`;
}

function buildCommittedEnvelope(opts: {
  callId: string;
  staged: ToolStagedPayload;
  ts: string;
  eventId: string;
}): EventEnvelope {
  const payload: ToolCommittedPayload = {
    kind: "tool_committed",
    staging_id: opts.staged.staging_id,
    tool: opts.staged.tool,
    args: opts.staged.args,
  };
  return {
    event_id: opts.eventId,
    call_id: opts.callId,
    kind: KIND_TOOL_COMMITTED,
    subject: KIND_TOOL_COMMITTED,
    schema_version: "1",
    seq: null,
    ts: opts.ts,
    correlation_id: null,
    causation_id: null,
    payload,
  };
}

function buildDiscardedEnvelope(opts: {
  callId: string;
  staged: ToolStagedPayload;
  reason: string;
  ts: string;
  eventId: string;
}): EventEnvelope {
  const payload: ToolDiscardedPayload = {
    kind: "tool_discarded",
    staging_id: opts.staged.staging_id,
    reason: opts.reason,
  };
  return {
    event_id: opts.eventId,
    call_id: opts.callId,
    kind: KIND_TOOL_DISCARDED,
    subject: KIND_TOOL_DISCARDED,
    schema_version: "1",
    seq: null,
    ts: opts.ts,
    correlation_id: null,
    causation_id: null,
    payload,
  };
}

// -----------------------------------------------------------------
// Loop implementation
// -----------------------------------------------------------------

/**
 * Start the topic-boundary commit-loop.
 *
 * Returns a handle whose `stop()` unsubscribes from the dispatcher and
 * whose `handleTopicChange()` exposes the direct-invocation path.
 */
export function runCommitLoop(opts: RunCommitLoopOptions): CommitLoopHandle {
  const { dispatcher, eventSink, lm, callId } = opts;
  const now = opts.now ?? (() => new Date().toISOString());
  const newEventId = opts.newEventId ?? defaultNewEventId;

  // Track which staging_ids have already been emitted (commit OR
  // discard) so a replayed `topic_changed` does not double-fire (U-8).
  const emittedStagingIds = new Set<string>();

  let stopped = false;
  let lastSeenTopicId: string | null = dispatcher.getSnapshot().topic?.topic_id ?? null;
  let lastSeenTopic: TopicChangedPayload | null = dispatcher.getSnapshot().topic;

  async function emit(env: EventEnvelope): Promise<void> {
    // Prefer WS-09's named emit paths if present (test-plan §C-5).
    if (env.kind === "tool_committed" && dispatcher.emitCommit) {
      await dispatcher.emitCommit(env);
      return;
    }
    if (env.kind === "tool_discarded" && dispatcher.emitDiscard) {
      await dispatcher.emitDiscard(env);
      return;
    }
    await eventSink(env);
  }

  async function reviewOne(
    staged: ToolStagedPayload,
    resolvedTopic: TopicChangedPayload,
    transcriptSlice: UtterancePayload[],
  ): Promise<void> {
    if (emittedStagingIds.has(staged.staging_id)) return;

    let result: CommitReviewResult;
    let criticErrored = false;
    try {
      result = await reviewStagedCall(staged, resolvedTopic, transcriptSlice, lm);
    } catch (err) {
      // Defense-in-depth: `reviewStagedCall` already catches LM errors
      // and returns a fallback. This catch covers any synchronous
      // throw from the prompt builder or extractor.
      criticErrored = true;
      result = {
        decision: "discard",
        confidence: 0,
        reason: `critic_error: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    // Per I-3: tag commit-loop-side critic_error envelopes so downstream
    // can distinguish them from in-band model-decided discards. The
    // `reviewStagedCall` LM-error path produces `critic_lm_error:`;
    // upgrade that to the canonical `critic_error:` envelope prefix.
    let reason = result.reason;
    if (
      result.decision === "discard" &&
      reason.startsWith("critic_lm_error:")
    ) {
      reason = `critic_error: ${reason.slice("critic_lm_error:".length).trim()}`;
      criticErrored = true;
    }
    void criticErrored;

    const ts = now();
    const eventId = newEventId();
    if (result.decision === "commit") {
      emittedStagingIds.add(staged.staging_id);
      await emit(
        buildCommittedEnvelope({
          callId,
          staged,
          ts,
          eventId,
        }),
      );
    } else {
      emittedStagingIds.add(staged.staging_id);
      await emit(
        buildDiscardedEnvelope({
          callId,
          staged,
          reason,
          ts,
          eventId,
        }),
      );
    }
  }

  async function handleTopicChange(
    prevTopic: TopicChangedPayload,
    _nextTopic?: TopicChangedPayload | null,
  ): Promise<void> {
    if (stopped) return;

    const stagedForPrev = dispatcher.getStagedForTopic(prevTopic.topic_id);
    if (stagedForPrev.length === 0) return; // I-2

    const transcript = dispatcher.getSnapshot().utterances;

    // Process serially so each emit is observably distinct in the sink
    // (matches the deterministic single-Gemma time-slice fallback for
    // R-26 — running serially is correct for both dual-resident and
    // time-slice configurations).
    for (const staged of stagedForPrev) {
      if (stopped) return;
      await reviewOne(staged, prevTopic, transcript);
    }
  }

  // Subscription path: detect topic transitions from dispatcher state.
  const unsubscribe = dispatcher.subscribe(() => {
    if (stopped) return;
    const snapshot = dispatcher.getSnapshot();
    const newTopic = snapshot.topic;
    const newTopicId = newTopic?.topic_id ?? null;

    // Detect a topic change: previous topic was non-null and topic id
    // changed (or topic was set then cleared then re-set under a new id).
    if (
      lastSeenTopic !== null &&
      lastSeenTopicId !== null &&
      newTopicId !== lastSeenTopicId
    ) {
      const prevTopic = lastSeenTopic;
      // Fire-and-forget; the loop handles its own errors. Surfacing the
      // promise here would couple subscription notification timing to
      // LM latency (a multi-second async call), which is wrong.
      void handleTopicChange(prevTopic, newTopic).catch(() => {
        /* swallow; per-staged errors already convert to discard envelopes */
      });
    }

    lastSeenTopicId = newTopicId;
    lastSeenTopic = newTopic;
  });

  return {
    stop() {
      stopped = true;
      unsubscribe();
    },
    handleTopicChange,
  };
}
