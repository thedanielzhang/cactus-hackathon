/**
 * WS-06 / R-05 + R-24 — On-device agent pipeline (Phase 1.2 body).
 *
 * Glues together:
 *   - `makeStreamProcessor` (R-24): drains mic PCM into the injected
 *     STT handle; surfaces confirmed deltas.
 *   - `produceStagedCalls` (R-05): heuristic-primary agent tick over
 *     the rolling transcript on each confirmed delta AND on each
 *     `topic_changed` event.
 *   - `eventSink`: tests use an in-memory collector; production wraps
 *     `fetch("POST /calls/:id/events", ...)` (WS-01).
 *
 * The pipeline never imports `cactus-react-native` directly. Both the
 * STT handle (`SttHandle`) and the LM (`LocalAnalysisCapableLM`) are
 * INJECTED via the options bag. Production wiring (WS-14 in-call screen)
 * constructs the real Cactus handles and passes them in. Autonomous
 * tests inject fakes; A-1 acceptance + I-1 integration both run with a
 * fake/null LM and a replay-style STT (per test-plan-design-ws-06.md).
 *
 * Per the WS-00 emit-path contract, this pipeline ONLY emits
 * `speaker:"self"` utterances. Peer utterances arrive on the other
 * client and reach this client through the event-stream subscription
 * (handled by `@cactus/dispatcher`, not here).
 *
 * Shared-Cactus note (WS-08 coordination): this file does not load or
 * own a singleton Cactus runtime. The two on-device Gemmas (R-05
 * staging here + R-26 commit-review in WS-08) are constructed by the
 * caller (the in-call screen, WS-14) and injected into both pipelines.
 * That keeps shared-process coupling explicit and avoids the
 * shared-edit risk flagged in the dispatch brief.
 */

import {
  type EventEnvelope,
  type UtterancePayload,
  type ToolStagedPayload,
  type TopicChangedPayload,
} from "@cactus/api-types";

import {
  makeStreamProcessor,
  type SttHandle,
  type StreamProcessorHandle,
  type ConfirmedDelta,
} from "../lib/streamProcessor.js";

import {
  produceStagedCalls,
  type LocalAnalysisCapableLM,
} from "../lib/staging.js";

/**
 * Minimal tool-catalog metadata shape used by the agent tick to build
 * FunctionGemma's tool list. Pinned here so WS-06 stays compatible
 * with the broader `ToolCatalogEntry` schema in `@cactus/api-types`
 * (WS-13). Either shape is accepted by `produceStagedCalls`.
 */
export interface ToolCatalogEntry {
  name: string;
  kind: "local" | "cloud";
  description: string;
}

/** Options accepted by {@link startAgentPipeline}. */
export interface StartAgentPipelineOptions {
  callId: string;
  speakerLabel: "self" | "peer";
  tools: ToolCatalogEntry[];
  /** Async sink that receives every emitted envelope. */
  eventSink: (env: EventEnvelope) => Promise<void>;
  /**
   * Live STT handle (production: `CactusSTT`; tests: a fake exposing
   * `pushFrame` / `onConfirmed` / `stop`).
   */
  sttRef: SttHandle;
  /**
   * Optional local LM (FunctionGemma). When omitted OR `skipModel:true`
   * is set, the heuristic primary path runs alone — sufficient for the
   * scripted demo per plan.md Phase 2.5.
   */
  cactusLM?: LocalAnalysisCapableLM;
  /** Pass-through for `produceStagedCalls`. */
  skipModel?: boolean;
  /**
   * Subscribe-shape for `topic_changed` events. The pipeline re-runs
   * the agent tick on each topic event. Production wiring subscribes
   * to `WS /calls/:id/events/ws` filtered for `kind === "topic_changed"`;
   * tests inject a manual emitter.
   *
   * Returning the unsubscribe function follows the standard event-sink
   * convention used elsewhere in the codebase.
   */
  topicSubscribe?: (
    listener: (topic: TopicChangedPayload) => void,
  ) => () => void;
  /**
   * Optional event-id factory. Defaults to `crypto.randomUUID()` when
   * present; falls back to a deterministic counter otherwise (so tests
   * can pin envelope shapes without a polyfill).
   */
  newEventId?: () => string;
  /**
   * Optional clock. Defaults to `() => new Date()`. Tests can pass a
   * fake clock to make `ts` / `ts_started` / `ts_ended` deterministic.
   */
  now?: () => Date;
}

export interface AgentPipelineHandle {
  stop(): void;
  /**
   * Fed by external event-stream subscribers (not exposed in the
   * `topicSubscribe` flow). When a `topic_changed` arrives, the
   * pipeline updates its current-topic and re-runs the agent tick.
   * Available on the handle for tests that want to push topics
   * synchronously without going through `topicSubscribe`.
   */
  injectTopic(topic: TopicChangedPayload): Promise<void>;
}

export function startAgentPipeline(
  opts: StartAgentPipelineOptions,
): AgentPipelineHandle {
  const newEventId =
    opts.newEventId ??
    (() => {
      // Stable fallback for environments without `crypto.randomUUID`.
      const c = (globalThis as { crypto?: { randomUUID?: () => string } })
        .crypto;
      if (c?.randomUUID) return c.randomUUID();
      return `evt_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    });
  const now = opts.now ?? (() => new Date());

  // Rolling transcript — every confirmed delta gets appended here, on
  // BOTH sides. The pipeline's own emissions are `speaker:"self"`;
  // peer utterances are pushed in via `injectUtterance` (test-only) or
  // by the caller wiring the event-stream subscription.
  const transcript: UtterancePayload[] = [];
  let currentTopic: TopicChangedPayload | null = null;
  let stopped = false;

  // Single-flight tick guard: if a tick is in flight when a new
  // utterance lands, queue at most one re-tick rather than racing.
  let tickInFlight = false;
  let pendingTick = false;

  // ---------------- STT delta -> envelope + tick ----------------

  const onConfirmedDelta = (delta: ConfirmedDelta): void => {
    if (stopped) return;
    void emitUtterance(delta).then(() => runAgentTick());
  };

  const stream: StreamProcessorHandle = makeStreamProcessor({
    sttRef: opts.sttRef,
    speakerLabel: opts.speakerLabel,
    onConfirmedDelta,
  });

  // ---------------- topic_changed -> tick ----------------

  let topicUnsubscribe: (() => void) | null = null;
  if (opts.topicSubscribe) {
    topicUnsubscribe = opts.topicSubscribe((topic) => {
      currentTopic = topic;
      void runAgentTick();
    });
  }

  // ---------------- helpers ----------------

  async function emitUtterance(delta: ConfirmedDelta): Promise<void> {
    const payload: UtterancePayload = {
      kind: "utterance",
      speaker: delta.speaker,
      text: delta.text,
      confirmed: true,
      ts_started: delta.ts_started.toISOString(),
      ts_ended: delta.ts_ended.toISOString(),
    };
    transcript.push(payload);

    const envelope: EventEnvelope = {
      event_id: newEventId(),
      call_id: opts.callId,
      kind: "utterance",
      subject: "utterance",
      schema_version: "1",
      seq: null,
      ts: now().toISOString(),
      correlation_id: null,
      causation_id: null,
      payload,
    };
    try {
      await opts.eventSink(envelope);
    } catch {
      // Drop — the network sink owns its own retries; a failed send
      // should not abort the pipeline. Future: surface via telemetry.
    }
  }

  async function emitStaged(staged: ToolStagedPayload): Promise<void> {
    const envelope: EventEnvelope = {
      event_id: newEventId(),
      call_id: opts.callId,
      kind: "tool_staged",
      subject: "tool_staged",
      schema_version: "1",
      seq: null,
      ts: now().toISOString(),
      correlation_id: null,
      causation_id: null,
      payload: staged,
    };
    try {
      await opts.eventSink(envelope);
    } catch {
      /* see emitUtterance */
    }
  }

  // Track stage IDs already emitted in this call to avoid spamming
  // duplicates when the agent tick re-runs over an unchanged transcript.
  const emittedStagingIds = new Set<string>();

  async function runAgentTick(): Promise<void> {
    if (stopped) return;
    if (tickInFlight) {
      pendingTick = true;
      return;
    }
    tickInFlight = true;
    try {
      const result = await produceStagedCalls(
        {
          callId: opts.callId,
          transcript,
          currentTopic,
          enabledTools: opts.tools,
        },
        { cactusLM: opts.cactusLM, skipModel: opts.skipModel },
      );
      for (const staged of result.staged) {
        if (emittedStagingIds.has(staged.staging_id)) continue;
        emittedStagingIds.add(staged.staging_id);
        await emitStaged(staged);
      }
    } catch {
      // Heuristic should never throw, but if it does we fail closed —
      // no envelope, no app-level crash.
    } finally {
      tickInFlight = false;
      if (pendingTick) {
        pendingTick = false;
        // Schedule trailing tick; bail if stopped in the meantime.
        if (!stopped) void runAgentTick();
      }
    }
  }

  return {
    stop(): void {
      if (stopped) return;
      stopped = true;
      try {
        stream.stop();
      } catch {
        /* ignore */
      }
      try {
        topicUnsubscribe?.();
      } catch {
        /* ignore */
      }
    },
    async injectTopic(topic: TopicChangedPayload): Promise<void> {
      currentTopic = topic;
      await runAgentTick();
    },
  };
}

// Re-exports for test convenience — keeps the WS-06 surface in one
// place so consumers can do `import { ... } from "../agent/pipeline"`.
export { makeStreamProcessor } from "../lib/streamProcessor.js";
export type {
  SttHandle,
  SttConfirmedSegment,
  ConfirmedDelta,
} from "../lib/streamProcessor.js";
export { produceStagedCalls } from "../lib/staging.js";
export type {
  ProduceStagedCallsInput,
  ProduceStagedCallsOptions,
  ProduceStagedCallsResult,
  LocalAnalysisCapableLM,
} from "../lib/staging.js";
