/**
 * `@cactus/dispatcher/test-utils` — published mock contract for WS-09.
 *
 * Pinned by `workstreams.md` §WS-09:
 *   > Mock contract for dependents: `@cactus/dispatcher/test-utils` with
 *   > `createMockDispatcher(initialState)` — WS-14/WS-15 render without
 *   > any wiring.
 *
 * And by `test-plan-design-ws-09.md` §"Mock contract":
 *   - `createMockDispatcher(initialState?: Partial<DispatcherState>)`
 *   - `emptyDispatcherState`
 *   - `MockToolExecutor` class
 *   - `MemoryLocalStore` class
 *
 * Phase 1.2 update: `MockDispatcher.__apply` is now backed by the real
 * reducer (`./reducer.ts`) — consumer tests can drive state by feeding
 * envelopes through the same code path as the production `Dispatcher`.
 * `__setState` is preserved as a fast-path escape hatch for snapshot
 * tests that want to skip the reducer entirely (e.g. WS-14/WS-15
 * UI snapshot tests that just want a pre-baked state).
 */

import type {
  EventEnvelope,
  ToolResultPayload,
  ToolStagedPayload,
} from "@cactus/api-types/events";
import {
  apply as applyEnvelope,
  createReducerState,
  getStagedForTopic,
  type ReducerState,
} from "./reducer.js";
import type {
  DispatcherState,
  ExecCtx,
  LocalStore,
  ToolExecutor,
} from "./types.js";

/**
 * Empty `DispatcherState` — the default starting point for the mock.
 * Exported separately so consumer tests can use it directly for "empty
 * UI" snapshot tests (e.g., the CP1 state before any events arrive).
 */
export const emptyDispatcherState: DispatcherState = {
  utterances: [],
  topic: null,
  staged: [],
  committed: [],
  discarded: [],
};

/**
 * Public surface of a mock dispatcher. Matches the real `Dispatcher`
 * public API (`getSnapshot`, `subscribe`, `getStagedForTopic`) plus two
 * test-only escape hatches (`__setState`, `__apply`) for advancing
 * state in tests without reaching for the real reducer.
 */
export interface MockDispatcher {
  /** Return the current state snapshot. Referentially stable until mutation. */
  getSnapshot(): DispatcherState;
  /** Subscribe to state changes. Returns an unsubscribe function. */
  subscribe(listener: () => void): () => void;
  /**
   * Return staged calls scoped to a topic. Phase 1.2 implements the
   * real topic scoping when state was advanced via `__apply`; for
   * `__setState`-seeded states (no topic_changed events applied),
   * returns all staged entries (the seeded state's natural surface).
   */
  getStagedForTopic(topicId: string): ToolStagedPayload[];
  /**
   * Test-only: overwrite state wholesale. Bypasses the reducer —
   * `getStagedForTopic` will then return all seeded staged entries
   * (no topic scoping is reconstructable from a fresh snapshot).
   */
  __setState(next: Partial<DispatcherState>): void;
  /**
   * Test-only: feed an envelope through the real reducer. State,
   * subscribers, and `getStagedForTopic` topic scoping all behave
   * exactly like the production `Dispatcher`. Consumer integration
   * tests should prefer this over `__setState` so they exercise the
   * real transitions.
   */
  __apply(envelope: EventEnvelope): void;
}

/**
 * Merge a `Partial<DispatcherState>` over `emptyDispatcherState`,
 * preserving the default values for unset fields.
 */
function mergeState(partial: Partial<DispatcherState>): DispatcherState {
  return {
    utterances: partial.utterances ?? [],
    topic: partial.topic ?? null,
    staged: partial.staged ?? [],
    committed: partial.committed ?? [],
    discarded: partial.discarded ?? [],
  };
}

/**
 * Build a usable mock dispatcher pre-populated with `initialState`.
 * WS-14 and WS-15 tests construct this and render their in-call
 * screens against the returned object with no real wiring.
 *
 * Example:
 * ```ts
 * import { createMockDispatcher } from "@cactus/dispatcher/test-utils";
 * const mock = createMockDispatcher({ staged: [salmonStagedCall] });
 * render(<InCallScreen dispatcher={mock} />);
 * ```
 *
 * Tests that want to exercise the apply path can construct an empty
 * mock and feed envelopes via `__apply`:
 * ```ts
 * const mock = createMockDispatcher();
 * mock.__apply(topicChangedEnvelope);
 * mock.__apply(toolStagedEnvelope);
 * ```
 */
export function createMockDispatcher(
  initialState: Partial<DispatcherState> = {},
): MockDispatcher {
  // Internal reducer state — drives `__apply`'s topic scoping and
  // dedup. When a consumer calls `__setState` we *replace* the
  // public state but keep the reducer state's bookkeeping — anything
  // applied via `__apply` after the setState still threads through
  // the real reducer cleanly. Mixing the two paths in a single test
  // is supported but not encouraged.
  const reducer: ReducerState = createReducerState();
  reducer.public = mergeState(initialState);

  const listeners = new Set<() => void>();

  function notify(): void {
    for (const l of listeners) l();
  }

  return {
    getSnapshot() {
      return reducer.public;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getStagedForTopic(topicId: string) {
      // If state was seeded via __setState (no apply path used), the
      // reducer's stagingTopic map is empty for those staged_ids and
      // they would all be filtered out. To keep the mock useful for
      // pre-baked UI tests, fall back to returning all staged when
      // the topic-scoping map is empty.
      if (reducer.stagingTopic.size === 0) {
        return reducer.public.staged;
      }
      return getStagedForTopic(reducer, topicId);
    },
    __setState(next) {
      reducer.public = mergeState({ ...reducer.public, ...next });
      notify();
    },
    __apply(envelope: EventEnvelope) {
      const before = reducer.public;
      applyEnvelope(reducer, envelope);
      if (reducer.public !== before) notify();
    },
  };
}

/**
 * `MockToolExecutor` — in-memory `ToolExecutor` backed by a map of
 * `tool name → handler`. WS-09 integration + acceptance tests use this
 * to replay the salmon fixture without invoking any real tool.
 *
 * Throws (rather than returning an error payload) for unknown tools —
 * this makes missing-handler bugs fail loudly in test output instead
 * of being silently swallowed.
 */
export class MockToolExecutor implements ToolExecutor {
  constructor(
    private handlers: Record<
      string,
      (args: unknown, ctx: ExecCtx) => Promise<ToolResultPayload>
    >,
  ) {}

  async execute(
    tool: string,
    args: unknown,
    ctx: ExecCtx,
  ): Promise<ToolResultPayload> {
    const handler = this.handlers[tool];
    if (!handler) {
      throw new Error(`MockToolExecutor: no handler registered for tool "${tool}"`);
    }
    return handler(args, ctx);
  }
}

/**
 * `MemoryLocalStore` — in-memory `LocalStore`. Swaps in for the iOS
 * `expo-file-system` store and the desktop `idb-keyval` store.
 * Deterministic across test runs, no side effects.
 */
export class MemoryLocalStore implements LocalStore {
  private map = new Map<string, unknown>();

  async get<T>(key: string): Promise<T | undefined> {
    return this.map.get(key) as T | undefined;
  }

  async set<T>(key: string, value: T): Promise<void> {
    this.map.set(key, value);
  }
}
