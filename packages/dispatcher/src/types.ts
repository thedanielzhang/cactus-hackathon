/**
 * @cactus/dispatcher — public type surface (WS-09, R-06).
 *
 * Mocks-only pass: these interfaces are the contract dependents type-check
 * against TODAY. The real `Dispatcher` implementation lands in Phase 1.2;
 * the shapes here are frozen by `workstreams.md` §WS-09 and
 * `test-plan-design-ws-09.md` §C1.
 *
 * Field names here MUST match `workstreams.md` §WS-09 verbatim — they are
 * the downstream consumers' (WS-14 iOS, WS-15 desktop, WS-10/11/12 tool
 * executors) compile-time contract. Rename here = break every consumer.
 *
 * All payload types come from `@cactus/api-types` (WS-00). No inline
 * event literals. See `scripts/no-inline-events.sh`.
 */

import type {
  UtterancePayload,
  TopicChangedPayload,
  ToolStagedPayload,
  ToolCommittedPayload,
  ToolDiscardedPayload,
  ToolResultPayload,
} from "@cactus/api-types/events";

/**
 * Canonical dispatcher state. Keyed by call_id at the `useDispatcherState`
 * boundary; inside the dispatcher this is one instance per call.
 *
 * Shape pinned by `workstreams.md` §WS-09:
 *   utterances: UtterancePayload[]
 *   topic: TopicChangedPayload | null
 *   staged: ToolStagedPayload[]
 *   committed: Array<ToolCommittedPayload & { result?: ToolResultPayload }>
 *   discarded: ToolDiscardedPayload[]
 */
export interface DispatcherState {
  utterances: UtterancePayload[];
  topic: TopicChangedPayload | null;
  staged: ToolStagedPayload[];
  committed: Array<ToolCommittedPayload & { result?: ToolResultPayload }>;
  discarded: ToolDiscardedPayload[];
}

/**
 * Execution context passed to every `ToolExecutor.execute` call.
 * Populated by the dispatcher from the active call state.
 *
 * Phase 1.1: kept intentionally minimal — WS-10/11/12 adapters will
 * extend if they need more fields. Additive changes only.
 */
export interface ExecCtx {
  /** The call this tool invocation belongs to. */
  callId: string;
  /** The topic active when the tool was staged (not necessarily "now"). */
  topicId: string | null;
  /** The staging_id that uniquely identifies this invocation. */
  stagingId: string;
  /** Optional local key-value store, if the tool needs platform persistence. */
  store?: LocalStore;
}

/**
 * Tool executor — the seam between the dispatcher and any tool-running
 * backend. WS-10 provides the on-device implementation; WS-11/12 provide
 * the cloud HTTP-backed implementation. The dispatcher never runs a tool
 * directly; it always goes through an injected `ToolExecutor`.
 */
export interface ToolExecutor {
  execute(
    tool: string,
    args: unknown,
    ctx: ExecCtx,
  ): Promise<ToolResultPayload>;
}

/**
 * Local store — abstracts `expo-file-system` on iOS and `idb-keyval` in
 * the browser. WS-10 provides both implementations. Kept async to match
 * both backends.
 */
export interface LocalStore {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T): Promise<void>;
}
