/**
 * Pure reducer for the WS-09 dispatcher (R-06). Applied event-by-event
 * to produce the next `DispatcherState` plus a list of side-effect
 * intents the `Dispatcher` shell will turn into real work (executor
 * invocations, transport emits) in `dispatcher.ts`.
 *
 * Splitting the reducer out of the `Dispatcher` class keeps the state
 * transitions easy to unit-test against arbitrary event sequences and
 * makes the salmon-fixture acceptance test (test-plan §"Acceptance
 * test") a one-liner: feed envelopes through `apply` and snapshot the
 * resulting `DispatcherState`.
 *
 * Test-plan responsibilities covered here:
 *   §U1 — staged dedup by `(tool, canonicalArgsJson(args))` (per-topic);
 *         first staged wins, later duplicates dropped silently.
 *   §U2 — commit / discard / result idempotency via `staging_id`.
 *   §U4 — `getStagedForTopic(topicId)` excludes already-committed and
 *         discarded entries.
 *   §U5 — out-of-order arrival is buffered until the gap closes;
 *         duplicate `seq` is a no-op (idempotent).
 *
 * Invariants:
 *   - A staged entry that has been committed or discarded is removed
 *     from `state.staged` and from the topic's `getStagedForTopic`
 *     view. The committed/discarded record carries its own state
 *     forward.
 *   - `tool_result` lands on the matching committed record's `result`
 *     field. Out-of-order result-before-committed is tolerated: the
 *     reducer remembers the result and attaches it on subsequent
 *     `tool_committed` if it arrives later (this is the "result before
 *     committed" defensive path; the salmon flow always commits first
 *     in the canonical fixture, but real wire ordering is not
 *     guaranteed).
 *   - `tool_discarded` after `tool_committed` is a no-op (commit wins).
 *   - `tool_committed` after `tool_discarded` is a no-op (discard wins).
 *   - Late-arriving `tool_committed` for an unknown staging_id is
 *     dropped (no staged entry to promote); a warning is captured in
 *     the side-effect channel for the dispatcher shell to log.
 */

import type {
  EventEnvelope,
  ToolCommittedPayload,
  ToolDiscardedPayload,
  ToolResultPayload,
  ToolStagedPayload,
  TopicChangedPayload,
  UtterancePayload,
} from "@cactus/api-types/events";
import { canonicalArgsHash } from "./canonical.js";
import type { DispatcherState } from "./types.js";

// ---------------------------------------------------------------------
// Public state types
// ---------------------------------------------------------------------

/** Internal book-keeping kept alongside the public `DispatcherState`. */
export interface ReducerState {
  /** Public, externally-visible state. Identity changes on every mutation. */
  public: DispatcherState;
  /**
   * `staging_id -> topic_id` map. Tracks which topic a stage belongs
   * to (so `getStagedForTopic` can scope correctly) and survives the
   * staged → committed/discarded transition (so we can answer "which
   * topic did this committed entry originate in?" if needed).
   *
   * For deferred-from-previous-topic carryover (test-plan §U4 +
   * PRD R-08), the dispatcher shell calls `deferStagedToCurrentTopic`
   * which rewrites the topic_id mapping for that staging — we
   * intentionally do NOT touch the staging_id itself, only its scope.
   */
  stagingTopic: Map<string, string | null>;
  /**
   * Per-topic dedup map. Key is `canonicalArgsHash(tool, args)`; value
   * is the staging_id of the first stage that won the slot. Topic id
   * `null` is its own bucket (pre-topic events).
   */
  topicDedup: Map<string | null, Map<string, string>>;
  /**
   * Out-of-order buffer keyed by `seq`. Drained whenever the next
   * expected seq arrives. `null`-seq envelopes (DEC-005, producer-side
   * append before DB assignment) bypass the gap buffer and apply
   * immediately — there's no ordering invariant to enforce for them.
   */
  pendingBySeq: Map<number, EventEnvelope>;
  /** The highest seq already applied. `null` until the first non-null seq event. */
  lastAppliedSeq: number | null;
  /** Set of seqs already applied (idempotent retransmits). */
  appliedSeqs: Set<number>;
  /**
   * Defensive "result-before-committed" buffer. If a `tool_result`
   * arrives before the matching `tool_committed`, stash it here and
   * attach on commit. Cleared on attach.
   */
  pendingResults: Map<string, ToolResultPayload>;
  /** Set of staging_ids that have been committed (for idempotency). */
  committedIds: Set<string>;
  /** Set of staging_ids that have been discarded (for idempotency). */
  discardedIds: Set<string>;
  /** Set of staging_ids that have already received a `tool_result`. */
  resultedIds: Set<string>;
}

/**
 * Side-effect intent. The reducer does not perform I/O; it returns
 * intents that the `Dispatcher` shell maps to real work.
 *
 * Phase 1.2 emits exactly two kinds:
 *  - `executor.invoke` — fire `ToolExecutor.execute(...)` for a freshly
 *    committed tool, then emit a `tool_result` envelope via transport.
 *  - `warning` — log a non-fatal anomaly (e.g. unknown staging_id on
 *    `tool_committed`).
 */
export type SideEffect =
  | {
      kind: "invoke_executor";
      stagingId: string;
      tool: string;
      args: Record<string, unknown>;
      topicId: string | null;
    }
  | { kind: "warning"; message: string };

export interface ReduceResult {
  next: ReducerState;
  effects: SideEffect[];
}

// ---------------------------------------------------------------------
// Initial state
// ---------------------------------------------------------------------

export function createReducerState(): ReducerState {
  return {
    public: {
      utterances: [],
      topic: null,
      staged: [],
      committed: [],
      discarded: [],
    },
    stagingTopic: new Map(),
    topicDedup: new Map(),
    pendingBySeq: new Map(),
    lastAppliedSeq: null,
    appliedSeqs: new Set(),
    pendingResults: new Map(),
    committedIds: new Set(),
    discardedIds: new Set(),
    resultedIds: new Set(),
  };
}

// ---------------------------------------------------------------------
// Apply
// ---------------------------------------------------------------------

/**
 * Apply one envelope, with U5 seq-gap buffering. Returns the next
 * state plus any side effects that should be triggered.
 *
 * The reducer mutates the `ReducerState` instance in place EXCEPT for
 * `state.public`, which is replaced wholesale on every change so that
 * `useSyncExternalStore` callers see referential inequality — required
 * for React 18 to schedule a re-render.
 */
export function apply(
  state: ReducerState,
  envelope: EventEnvelope,
): ReduceResult {
  // U5: idempotent retransmits — drop a duplicate seq.
  if (envelope.seq != null && state.appliedSeqs.has(envelope.seq)) {
    return { next: state, effects: [] };
  }

  // U5: gap buffering.
  // Once we've seen any non-null seq, subsequent non-null seqs MUST be
  // contiguous (lastAppliedSeq + 1) before we apply them. Anything
  // arriving early is buffered keyed by seq.
  if (envelope.seq != null) {
    const expected =
      state.lastAppliedSeq == null ? envelope.seq : state.lastAppliedSeq + 1;
    if (envelope.seq > expected) {
      // Future event — buffer and wait for the gap to close.
      state.pendingBySeq.set(envelope.seq, envelope);
      return { next: state, effects: [] };
    }
    // envelope.seq === expected (or < expected for the first event)
    // — apply now, then drain any contiguous queued envelopes.
  }

  const effects: SideEffect[] = [];
  applyOne(state, envelope, effects);

  // After applying, attempt to drain the buffer.
  if (envelope.seq != null) {
    while (state.lastAppliedSeq != null) {
      const next = state.lastAppliedSeq + 1;
      const queued = state.pendingBySeq.get(next);
      if (queued == null) break;
      state.pendingBySeq.delete(next);
      applyOne(state, queued, effects);
    }
  }

  return { next: state, effects };
}

/**
 * Apply a single envelope unconditionally (no gap buffering — the
 * caller has already decided this envelope is in-order or seqless).
 * Mutates `state.public` (replacing it) and the bookkeeping maps in
 * place. Pushes any side effects onto `effects`.
 */
function applyOne(
  state: ReducerState,
  envelope: EventEnvelope,
  effects: SideEffect[],
): void {
  // Mark the seq as applied BEFORE invoking handlers so a re-entrant
  // apply (which we don't do today, but might in Phase 1.2 transport
  // tests) doesn't double-fire.
  if (envelope.seq != null) {
    state.appliedSeqs.add(envelope.seq);
    if (
      state.lastAppliedSeq == null ||
      envelope.seq > state.lastAppliedSeq
    ) {
      state.lastAppliedSeq = envelope.seq;
    }
  }

  switch (envelope.payload.kind) {
    case "utterance":
      applyUtterance(state, envelope.payload);
      break;
    case "topic_changed":
      applyTopicChanged(state, envelope.payload);
      break;
    case "tool_staged":
      applyToolStaged(state, envelope.payload);
      break;
    case "tool_committed":
      applyToolCommitted(state, envelope.payload, effects);
      break;
    case "tool_discarded":
      applyToolDiscarded(state, envelope.payload);
      break;
    case "tool_result":
      applyToolResult(state, envelope.payload);
      break;
    case "call_started":
    case "call_ended":
      // Lifecycle events are tracked elsewhere (WS-02). The dispatcher
      // observes them as part of the stream but doesn't currently
      // surface them on `DispatcherState` — UI reads them off the
      // event log directly. Intentional no-op to keep state pristine.
      break;
  }
}

// ---------------------------------------------------------------------
// Per-event-kind handlers
// ---------------------------------------------------------------------

function applyUtterance(state: ReducerState, p: UtterancePayload): void {
  state.public = {
    ...state.public,
    utterances: [...state.public.utterances, p],
  };
}

function applyTopicChanged(
  state: ReducerState,
  p: TopicChangedPayload,
): void {
  state.public = { ...state.public, topic: p };
  // Ensure a dedup bucket exists for this topic (subsequent
  // tool_staged events scoped to this topic key in here).
  if (!state.topicDedup.has(p.topic_id)) {
    state.topicDedup.set(p.topic_id, new Map());
  }
}

function applyToolStaged(
  state: ReducerState,
  p: ToolStagedPayload,
): void {
  // U2: if this staging_id has already been committed or discarded,
  // re-applying tool_staged is a no-op. (Late-arriving stage after
  // commit/discard would otherwise re-add a "ghost" entry to the
  // staged buffer.)
  if (state.committedIds.has(p.staging_id)) return;
  if (state.discardedIds.has(p.staging_id)) return;

  // If we've already seen this exact staging_id in `staged`, it's a
  // duplicate envelope — drop silently (idempotent stage).
  if (state.public.staged.some((s) => s.staging_id === p.staging_id)) {
    return;
  }

  // Determine which topic this stage belongs to.
  const topicId = state.public.topic?.topic_id ?? null;

  // U1: dedup by (tool, canonical_args_hash) within the current topic.
  // First-staged wins; later duplicate is dropped silently. Rationale
  // and staging_id of the first entry are preserved (the dropped one
  // has different staging_id by construction — args differ in
  // canonical form would change the hash, so identical hash means
  // identical args means same makeStagingId would normally produce
  // the same staging_id; but FunctionGemma may regenerate with a
  // different rationale prefix → identical args, identical key, drop).
  let bucket = state.topicDedup.get(topicId);
  if (!bucket) {
    bucket = new Map();
    state.topicDedup.set(topicId, bucket);
  }
  const dedupKey = canonicalArgsHash(p.tool, p.args);
  const existingStagingId = bucket.get(dedupKey);
  if (existingStagingId != null) {
    // Already staged in this topic — drop.
    return;
  }

  bucket.set(dedupKey, p.staging_id);
  state.stagingTopic.set(p.staging_id, topicId);
  state.public = {
    ...state.public,
    staged: [...state.public.staged, p],
  };
}

function applyToolCommitted(
  state: ReducerState,
  p: ToolCommittedPayload,
  effects: SideEffect[],
): void {
  // U2: commit idempotency.
  if (state.committedIds.has(p.staging_id)) return;
  // Discard wins if it arrived first.
  if (state.discardedIds.has(p.staging_id)) return;

  const stagedIdx = state.public.staged.findIndex(
    (s) => s.staging_id === p.staging_id,
  );
  if (stagedIdx === -1) {
    // Late-arriving commit for an unknown staging_id. Don't throw —
    // log a warning and move on (test-plan §U2 last bullet).
    effects.push({
      kind: "warning",
      message: `tool_committed for unknown staging_id ${p.staging_id}; no matching staged entry`,
    });
    return;
  }

  const stagedEntry = state.public.staged[stagedIdx]!;
  const topicId = state.stagingTopic.get(p.staging_id) ?? null;

  state.committedIds.add(p.staging_id);
  // Build the committed record. Attach a buffered result if one was
  // delivered out-of-order.
  const buffered = state.pendingResults.get(p.staging_id);
  const committedRecord: ToolCommittedPayload & { result?: ToolResultPayload } =
    buffered ? { ...p, result: buffered } : { ...p };
  if (buffered) {
    state.pendingResults.delete(p.staging_id);
    state.resultedIds.add(p.staging_id);
  }

  state.public = {
    ...state.public,
    staged: state.public.staged.filter((_, i) => i !== stagedIdx),
    committed: [...state.public.committed, committedRecord],
  };

  // Side effect: invoke the executor (the dispatcher shell will fire
  // tool_result on resolve). If the result was already buffered
  // (out-of-order), skip — we already have the answer.
  if (!buffered) {
    effects.push({
      kind: "invoke_executor",
      stagingId: p.staging_id,
      tool: p.tool,
      args: p.args as Record<string, unknown>,
      topicId,
    });
  }
}

function applyToolDiscarded(
  state: ReducerState,
  p: ToolDiscardedPayload,
): void {
  // U2: discard idempotency.
  if (state.discardedIds.has(p.staging_id)) return;
  // Commit wins if it arrived first.
  if (state.committedIds.has(p.staging_id)) return;

  state.discardedIds.add(p.staging_id);

  const stagedIdx = state.public.staged.findIndex(
    (s) => s.staging_id === p.staging_id,
  );
  // Discard for an unknown staging_id is allowed (the staged event
  // may have been pruned upstream); just record it.
  const nextStaged =
    stagedIdx === -1
      ? state.public.staged
      : state.public.staged.filter((_, i) => i !== stagedIdx);

  state.public = {
    ...state.public,
    staged: nextStaged,
    discarded: [...state.public.discarded, p],
  };
}

function applyToolResult(
  state: ReducerState,
  p: ToolResultPayload,
): void {
  // U2: result idempotency. If we've already attached this result to
  // a committed record, drop the duplicate.
  if (state.resultedIds.has(p.staging_id)) return;

  // If the staging was discarded, ignore (no committed record to
  // attach to).
  if (state.discardedIds.has(p.staging_id)) return;

  // If commit hasn't landed yet, buffer for later attach.
  if (!state.committedIds.has(p.staging_id)) {
    state.pendingResults.set(p.staging_id, p);
    return;
  }

  const idx = state.public.committed.findIndex(
    (c) => c.staging_id === p.staging_id,
  );
  if (idx === -1) {
    // Defensive: committedIds claims it's there but the array doesn't
    // — buffer the result so a future scan can recover. Should be
    // unreachable in practice.
    state.pendingResults.set(p.staging_id, p);
    return;
  }

  const target = state.public.committed[idx]!;
  const next = state.public.committed.slice();
  next[idx] = { ...target, result: p };
  state.public = { ...state.public, committed: next };
  state.resultedIds.add(p.staging_id);
}

// ---------------------------------------------------------------------
// Read helpers (used by Dispatcher.getStagedForTopic)
// ---------------------------------------------------------------------

/**
 * Return staged entries scoped to a topic, excluding any that have
 * been committed or discarded. Per test-plan §U4: insertion order is
 * preserved (we filter the public `state.staged` array, which is
 * append-order on `tool_staged` arrival).
 */
export function getStagedForTopic(
  state: ReducerState,
  topicId: string,
): ToolStagedPayload[] {
  const result: ToolStagedPayload[] = [];
  for (const s of state.public.staged) {
    const stagedTopic = state.stagingTopic.get(s.staging_id) ?? null;
    if (stagedTopic !== topicId) continue;
    // (committed/discarded entries are already removed from
    // state.public.staged in applyToolCommitted / applyToolDiscarded;
    // belt-and-suspenders check below in case the public array is
    // ever desynced.)
    if (state.committedIds.has(s.staging_id)) continue;
    if (state.discardedIds.has(s.staging_id)) continue;
    result.push(s);
  }
  return result;
}

/**
 * Move a staged entry from its original topic into the current topic.
 * Used by the WS-08 commit-loop to implement the R-08 "max 1 topic
 * carry" defer. The entry's staging_id and contents are unchanged;
 * only its topic scoping moves.
 */
export function deferStagedToCurrentTopic(
  state: ReducerState,
  stagingId: string,
): void {
  const targetTopic = state.public.topic?.topic_id ?? null;
  if (!state.stagingTopic.has(stagingId)) return;
  state.stagingTopic.set(stagingId, targetTopic);
}
