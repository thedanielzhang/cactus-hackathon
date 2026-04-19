/**
 * WS-10 (R-09) — On-device tool implementations.
 *
 * Two tools, both pure logic against an injected `LocalStore` (WS-09):
 *   - `update_local_todo({item, status})` — RMW on `todos` slice.
 *   - `check_local_inventory({item})`     — read-only on `inventory` slice.
 *
 * Result shape is constrained to `ToolResultPayload` (WS-00 / R-27): the
 * envelope-level `kind: "tool_result"` literal is required so the value
 * round-trips through `ToolResultPayload.parse` cleanly. `result` is the
 * tool-specific JSON; `summary` is human-readable for the in-call panel.
 *
 * Storage layout (a single key under `LocalStore`):
 *   key  = "@cactus/local-tools/state"
 *   blob = { todos: Todo[]; inventory: Record<string, InventoryEntry> }
 * Todos and inventory are independent slices — `update_local_todo` does
 * NOT touch inventory and vice versa. The cross-slice independence is
 * pinned by the integration test "sequential commits share state".
 *
 * Validation pattern: every tool runs args through its own
 * `args_schema.safeParse` (from `./manifest`) at the top of `execute`.
 * On failure, the tool returns a `status: "error"` ToolResultPayload
 * with `result.code` set to a stable string ("invalid_item",
 * "invalid_status", etc.) — it does NOT throw. The integration contract
 * with WS-09's executor is "errors are payloads, not stack traces"
 * (test-plan-design-ws-10.md §Integration §1.4).
 */

import type { ToolResultPayload } from "@cactus/api-types";
import type { ExecCtx, LocalStore } from "@cactus/dispatcher";

import {
  CheckLocalInventoryArgs,
  UpdateLocalTodoArgs,
  localToolsManifest,
  type CheckLocalInventoryArgs as CheckLocalInventoryArgsT,
  type UpdateLocalTodoArgs as UpdateLocalTodoArgsT,
} from "./manifest.js";

// ---------------------------------------------------------------------
// Storage shape & key
// ---------------------------------------------------------------------

export const LOCAL_STATE_KEY = "@cactus/local-tools/state";

export type TodoStatus = "pending" | "done" | "cancelled";

export interface Todo {
  item: string;
  status: TodoStatus;
}

export interface InventoryEntry {
  /** Display-cased item name (preserves the original insertion casing). */
  display_item: string;
  quantity: number;
  unit: string | null;
}

export interface LocalToolsState {
  todos: Todo[];
  inventory: Record<string, InventoryEntry>;
}

const EMPTY_STATE: LocalToolsState = { todos: [], inventory: {} };

/** Read the full local-tools state, defaulting to an empty shape. */
export async function readState(store: LocalStore): Promise<LocalToolsState> {
  const raw = await store.get<LocalToolsState>(LOCAL_STATE_KEY);
  if (!raw) return { todos: [], inventory: {} };
  // Defensive normalization: tolerate older blobs missing one of the slices.
  return {
    todos: Array.isArray(raw.todos) ? raw.todos : [],
    inventory:
      raw.inventory && typeof raw.inventory === "object" ? raw.inventory : {},
  };
}

async function writeState(
  store: LocalStore,
  state: LocalToolsState,
): Promise<void> {
  await store.set(LOCAL_STATE_KEY, state);
}

// ---------------------------------------------------------------------
// Per-store async lock — serializes RMW cycles so two concurrent
// `update_local_todo` calls against the same store don't clobber.
// Implemented via a chained-promise pattern keyed by the LocalStore
// instance (WeakMap so stores GC normally).
//
// Why this is necessary: JS event loop is single-threaded, but `await`
// points yield. Without a lock, two concurrent invocations both await
// `readState` (sees state-A), both compute their next state from
// state-A, both await `writeState`, and the second `set` overwrites
// the first — losing one of the two updates. The lock pins the RMW
// to a single in-flight chain.
// ---------------------------------------------------------------------

const storeLocks = new WeakMap<LocalStore, Promise<unknown>>();

async function withStoreLock<T>(
  store: LocalStore,
  fn: () => Promise<T>,
): Promise<T> {
  const prev = storeLocks.get(store) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  storeLocks.set(
    store,
    prev.then(() => next),
  );
  try {
    await prev;
    return await fn();
  } finally {
    release();
  }
}

// ---------------------------------------------------------------------
// Read helpers (also used by the acceptance test for the simulated-restart
// re-read step — exposed so consumers can assert state without going
// through `check_local_inventory` for the todos slice).
// ---------------------------------------------------------------------

export async function getTodos(store: LocalStore): Promise<Todo[]> {
  const s = await readState(store);
  return s.todos;
}

export async function getInventory(
  store: LocalStore,
): Promise<Record<string, InventoryEntry>> {
  const s = await readState(store);
  return s.inventory;
}

/**
 * Test/seed helper — overwrite the inventory slice. Used by tests and by
 * the salmon-demo seed script (WS-06's prompt-tune harness). NOT a tool;
 * never invoked by the dispatcher.
 */
export async function seedInventory(
  store: LocalStore,
  items: Record<string, { quantity: number; unit?: string | null }>,
): Promise<void> {
  const state = await readState(store);
  const next: Record<string, InventoryEntry> = { ...state.inventory };
  for (const [name, { quantity, unit = null }] of Object.entries(items)) {
    next[name.toLowerCase()] = {
      display_item: name,
      quantity,
      unit,
    };
  }
  await writeState(store, { ...state, inventory: next });
}

// ---------------------------------------------------------------------
// LocalTool interface (re-exported by mobile/desktop for the registry shape)
// ---------------------------------------------------------------------

export interface LocalTool<TArgs = unknown> {
  name: string;
  kind: "local";
  default_description: string;
  args_schema: { safeParse(v: unknown): { success: boolean } };
  execute: (ctx: ExecCtx, args: TArgs) => Promise<ToolResultPayload>;
}

// ---------------------------------------------------------------------
// Helpers — payload constructors
// ---------------------------------------------------------------------

function ok(
  staging_id: string,
  result: Record<string, unknown>,
  summary: string,
): ToolResultPayload {
  return {
    kind: "tool_result",
    staging_id,
    status: "ok",
    result,
    summary,
  };
}

function err(
  staging_id: string,
  code: string,
  summary: string,
  extra: Record<string, unknown> = {},
): ToolResultPayload {
  return {
    kind: "tool_result",
    staging_id,
    status: "error",
    result: { code, ...extra },
    summary,
  };
}

function requireStore(ctx: ExecCtx): LocalStore | null {
  return ctx.store ?? null;
}

// ---------------------------------------------------------------------
// Tool: update_local_todo
// ---------------------------------------------------------------------

async function executeUpdateLocalTodo(
  ctx: ExecCtx,
  rawArgs: unknown,
): Promise<ToolResultPayload> {
  const parsed = UpdateLocalTodoArgs.safeParse(rawArgs);
  if (!parsed.success) {
    // Map the first issue to a stable error code. Specific codes for the
    // two common cases (invalid_item, invalid_status) so consumers can
    // discriminate; "invalid_args" otherwise.
    const issue = parsed.error.issues[0];
    const path = issue?.path?.[0];
    const code =
      path === "item"
        ? "invalid_item"
        : path === "status"
          ? "invalid_status"
          : "invalid_args";
    return err(ctx.stagingId, code, `update_local_todo: ${issue?.message ?? "invalid args"}`);
  }
  const { item, status } = parsed.data as UpdateLocalTodoArgsT;
  // Whitespace-only items are caught by the Zod min(1)? No — z.string().min(1)
  // accepts " " (length 1). Tighten here to match the test plan's
  // "empty or whitespace item" case.
  if (item.trim().length === 0) {
    return err(ctx.stagingId, "invalid_item", "update_local_todo: item is empty/whitespace");
  }
  const store = requireStore(ctx);
  if (!store) {
    return err(ctx.stagingId, "no_store", "update_local_todo: no LocalStore in ExecCtx");
  }

  return withStoreLock(store, async () => {
    const state = await readState(store);
    const todos = state.todos;
    const idx = todos.findIndex((t) => t.item === item);

    let previous_status: TodoStatus | null = null;
    let next_todos: Todo[];
    if (idx >= 0) {
      previous_status = todos[idx].status;
      next_todos = todos.map((t, i) => (i === idx ? { item, status } : t));
    } else {
      next_todos = [...todos, { item, status }];
    }

    await writeState(store, { ...state, todos: next_todos });

    return ok(
      ctx.stagingId,
      { item, status, previous_status },
      `Marked "${item}" as ${status}`,
    );
  });
}

// ---------------------------------------------------------------------
// Tool: check_local_inventory
// ---------------------------------------------------------------------

async function executeCheckLocalInventory(
  ctx: ExecCtx,
  rawArgs: unknown,
): Promise<ToolResultPayload> {
  const parsed = CheckLocalInventoryArgs.safeParse(rawArgs);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path?.[0];
    const code = path === "item" ? "invalid_item" : "invalid_args";
    return err(
      ctx.stagingId,
      code,
      `check_local_inventory: ${issue?.message ?? "invalid args"}`,
    );
  }
  const { item } = parsed.data as CheckLocalInventoryArgsT;
  if (item.trim().length === 0) {
    return err(
      ctx.stagingId,
      "invalid_item",
      "check_local_inventory: item is empty/whitespace",
    );
  }
  const store = requireStore(ctx);
  if (!store) {
    return err(
      ctx.stagingId,
      "no_store",
      "check_local_inventory: no LocalStore in ExecCtx",
    );
  }

  const state = await readState(store);
  // Case-insensitive lookup. Keep the result's `item` field as the
  // queried form (caller-visible), not the stored display form.
  const lookup = state.inventory[item.toLowerCase()];
  if (!lookup) {
    return ok(
      ctx.stagingId,
      { item, quantity: 0, unit: null, in_stock: false },
      `${item}: 0 (not in stock)`,
    );
  }
  return ok(
    ctx.stagingId,
    {
      item,
      quantity: lookup.quantity,
      unit: lookup.unit,
      in_stock: lookup.quantity > 0,
    },
    `${lookup.display_item}: ${lookup.quantity}${lookup.unit ? " " + lookup.unit : ""} in stock`,
  );
}

// ---------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------

export const localTools: Record<string, LocalTool> = {
  update_local_todo: {
    name: "update_local_todo",
    kind: "local",
    default_description: localToolsManifest[0].default_description,
    args_schema: UpdateLocalTodoArgs,
    execute: executeUpdateLocalTodo,
  },
  check_local_inventory: {
    name: "check_local_inventory",
    kind: "local",
    default_description: localToolsManifest[1].default_description,
    args_schema: CheckLocalInventoryArgs,
    execute: executeCheckLocalInventory,
  },
};
