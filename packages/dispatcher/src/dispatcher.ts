/**
 * @cactus/dispatcher — `Dispatcher` public surface (WS-09, R-06).
 *
 * Phase 1.2 real implementation. The class wraps the pure reducer in
 * `./reducer.ts` with the live event-stream surface, the injected
 * `ToolExecutor` for committed-tool invocation, and the optional
 * `transport` hook for emitting `tool_result` envelopes back into
 * the event log.
 *
 * Surface (per `workstreams.md` §WS-09 + `test-plan-design-ws-09.md` §C1):
 *   - constructor({ callId, executor, store?, transport? })
 *   - getSnapshot(): DispatcherState
 *   - subscribe(listener: () => void): () => void
 *   - getStagedForTopic(topicId: string): ToolStagedPayload[]
 *   - apply(envelope: EventEnvelope): void           [Phase 1.2 add]
 *   - deferStagedToCurrentTopic(stagingId): void     [Phase 1.2 add — R-08]
 *
 * The framework-free constraint is preserved: this file imports zero
 * React / RN / Next code. The React hook lives in `useDispatcherState.ts`.
 */

import type {
  EventEnvelope,
  ToolResultPayload,
  ToolStagedPayload,
} from "@cactus/api-types/events";
import {
  apply as applyEnvelope,
  createReducerState,
  deferStagedToCurrentTopic,
  getStagedForTopic,
  type ReducerState,
  type SideEffect,
} from "./reducer.js";
import {
  makeErrorResultPayload,
  makeToolResultEnvelope,
} from "./envelope-factory.js";
import type {
  DispatcherState,
  ExecCtx,
  LocalStore,
  ToolExecutor,
} from "./types.js";

/**
 * Construction options for `Dispatcher`.
 *
 * Additive-only across Phase 1.1 → 1.2: every field added here must be
 * optional or come with a default so existing downstream construction
 * sites keep compiling.
 */
export interface DispatcherOptions {
  /** The call this dispatcher owns state for. */
  callId: string;
  /** Injected executor for running committed tools. WS-10/11/12 supply. */
  executor: ToolExecutor;
  /** Optional platform-local KV store (iOS expo-file-system, desktop idb-keyval). */
  store?: LocalStore;
  /**
   * Optional transport hook — where to append events emitted by the
   * dispatcher (`tool_result` envelopes after executor returns). When
   * absent, the dispatcher still invokes the executor and applies the
   * resulting `tool_result` to local state, but no envelope is sent
   * upstream. This matches the salmon-replay acceptance test which
   * runs offline.
   */
  transport?: {
    appendEvent(envelope: EventEnvelope): Promise<void>;
  };
  /**
   * Optional clock — used to populate `ts` on locally-emitted
   * envelopes (`tool_result` after executor returns). Defaults to
   * `() => new Date().toISOString()`. Override for deterministic
   * tests.
   */
  now?: () => string;
  /**
   * Optional logger for non-fatal warnings (e.g. unknown staging_id
   * on `tool_committed`). Defaults to `console.warn`.
   */
  logger?: { warn(message: string): void };
  /**
   * Optional event_id generator for envelopes the dispatcher emits.
   * Defaults to a UUIDv4-shaped random string. Override for
   * deterministic tests.
   */
  newEventId?: () => string;
}

/**
 * Shared dispatcher. Framework-free pure TS (no React, no RN, no Next).
 *
 * Lifecycle:
 *   1. Construct with `{ callId, executor, transport?, store? }`.
 *   2. Feed envelopes via `apply(envelope)` as they arrive from the
 *      event-stream WS (`/calls/:id/events/ws?from_seq=0`, WS-01).
 *   3. UI consumers subscribe + read snapshots via `useDispatcherState`.
 *   4. WS-08 commit-loop reads candidate stages via `getStagedForTopic`.
 */
export class Dispatcher {
  readonly callId: string;
  private readonly executor: ToolExecutor;
  private readonly store?: LocalStore;
  private readonly transport?: DispatcherOptions["transport"];
  private readonly now: () => string;
  private readonly logger: { warn(message: string): void };
  private readonly newEventId: () => string;

  private state: ReducerState;
  private readonly listeners = new Set<() => void>();

  constructor(options: DispatcherOptions) {
    this.callId = options.callId;
    this.executor = options.executor;
    this.store = options.store;
    this.transport = options.transport;
    this.now = options.now ?? (() => new Date().toISOString());
    this.logger =
      options.logger ?? {
        warn: (m) => {
          // eslint-disable-next-line no-console
          console.warn(m);
        },
      };
    this.newEventId = options.newEventId ?? defaultNewEventId;
    this.state = createReducerState();
  }

  /**
   * Return a referentially-stable snapshot of the current state.
   * `useSyncExternalStore`-compatible: identity changes ONLY when an
   * envelope mutates state.
   */
  getSnapshot(): DispatcherState {
    return this.state.public;
  }

  /**
   * Subscribe to state-change notifications. Returns an unsubscribe fn.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Return the still-eligible-for-commit-review staged calls for a
   * given topic id. Excludes already-committed and already-discarded
   * entries (WS-08 consumes this; the dispatcher owns the filtering).
   * Per `test-plan-design-ws-09.md` §U4.
   */
  getStagedForTopic(topicId: string): ToolStagedPayload[] {
    return getStagedForTopic(this.state, topicId);
  }

  /**
   * Apply one envelope from the event stream. Drives all state
   * transitions through the pure reducer in `./reducer.ts`. Notifies
   * subscribers if state identity changed and fires any side effects
   * (executor invocations) the reducer requested.
   */
  apply(envelope: EventEnvelope): void {
    const before = this.state.public;
    const { effects } = applyEnvelope(this.state, envelope);
    if (this.state.public !== before) {
      this.notify();
    }
    for (const effect of effects) {
      this.handleEffect(effect);
    }
  }

  /**
   * R-08 "max 1 topic carry": move a staged entry from its original
   * topic into the current topic so the next commit-review pass sees
   * it. Called by the WS-08 commit-loop when its decision is `defer`.
   */
  deferStagedToCurrentTopic(stagingId: string): void {
    deferStagedToCurrentTopic(this.state, stagingId);
    // No state.public change; topic scoping is internal. Don't
    // notify — UI state is unaffected.
  }

  // -----------------------------------------------------------------
  // Internals
  // -----------------------------------------------------------------

  private notify(): void {
    for (const l of this.listeners) l();
  }

  private handleEffect(effect: SideEffect): void {
    if (effect.kind === "warning") {
      this.logger.warn(effect.message);
      return;
    }
    if (effect.kind === "invoke_executor") {
      void this.invokeExecutor(effect);
    }
  }

  private async invokeExecutor(effect: {
    stagingId: string;
    tool: string;
    args: Record<string, unknown>;
    topicId: string | null;
  }): Promise<void> {
    const ctx: ExecCtx = {
      callId: this.callId,
      topicId: effect.topicId,
      stagingId: effect.stagingId,
      store: this.store,
    };

    let result: ToolResultPayload;
    try {
      result = await this.executor.execute(effect.tool, effect.args, ctx);
    } catch (err) {
      // Per test-plan §I4: failure path produces a tool_result with
      // status:"error". The committed entry stays committed; UI
      // distinguishes via `result.status`.
      const message = err instanceof Error ? err.message : String(err);
      result = makeErrorResultPayload({
        stagingId: effect.stagingId,
        message,
      });
    }

    // Locally apply the result so subscribers see it without waiting
    // for the WS round-trip.
    const envelope: EventEnvelope = makeToolResultEnvelope({
      callId: this.callId,
      payload: result,
      eventId: this.newEventId(),
      ts: this.now(),
    });
    this.apply(envelope);

    // Best-effort emit upstream so other subscribers (dashboard,
    // peer-side commit-review) see the same result. Failures don't
    // break local state — log and continue.
    if (this.transport) {
      try {
        await this.transport.appendEvent(envelope);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          `transport.appendEvent for tool_result ${effect.stagingId} failed: ${message}`,
        );
      }
    }
  }
}

// ---------------------------------------------------------------------
// Default `event_id` generator. Not crypto-strong; just unique enough
// for in-process correlation. The cloud_server side replaces with its
// own uuid4 on append; this is only used for envelopes the dispatcher
// emits locally (tool_result after executor returns).
// ---------------------------------------------------------------------

function defaultNewEventId(): string {
  // RFC4122-ish random uuid (no dependency on node:crypto so the
  // browser bundle stays clean). Math.random is fine — uniqueness in
  // an in-process correlation context, not security.
  const hex = (n: number) =>
    Math.floor(Math.random() * 0x10 ** n)
      .toString(16)
      .padStart(n, "0");
  return `${hex(8)}-${hex(4)}-${hex(4)}-${hex(4)}-${hex(12)}`;
}
