/**
 * WS-10 (R-09) — `LocalToolExecutor implements ToolExecutor`.
 *
 * The seam between WS-09's `Dispatcher` and WS-10's per-tool execute
 * functions. The executor:
 *   - Looks up the tool by name in the injected registry.
 *   - Returns `status: "error", result.code: "unknown_tool"` for misses.
 *   - Catches throws from tool implementations and converts to
 *     `status: "error", result.code: "execute_threw"` (the "errors are
 *     payloads, not stack traces" contract from
 *     test-plan-design-ws-10.md §Integration §1.5).
 *
 * The `ctx.store` passed in is the platform-specific LocalStore: the
 * iOS `ExpoFileSystemStore`, the desktop `IdbKeyvalStore`, or in tests
 * the `InMemoryStore` from `./test-utils`.
 */

import type { ToolResultPayload } from "@cactus/api-types";
import type { ExecCtx, LocalStore, ToolExecutor } from "@cactus/dispatcher";

import type { LocalTool } from "./tools.js";

export interface LocalToolExecutorOptions {
  /** Default LocalStore to splice onto `ctx.store` if the dispatcher didn't supply one. */
  store?: LocalStore;
}

export class LocalToolExecutor implements ToolExecutor {
  constructor(
    private readonly tools: Record<string, LocalTool>,
    private readonly options: LocalToolExecutorOptions = {},
  ) {}

  async execute(
    tool: string,
    args: unknown,
    ctx: ExecCtx,
  ): Promise<ToolResultPayload> {
    const handler = this.tools[tool];
    if (!handler) {
      return {
        kind: "tool_result",
        staging_id: ctx.stagingId,
        status: "error",
        result: { code: "unknown_tool", tool },
        summary: `unknown local tool: ${tool}`,
      };
    }
    const effectiveCtx: ExecCtx = ctx.store
      ? ctx
      : { ...ctx, store: this.options.store };
    try {
      return await handler.execute(effectiveCtx, args);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      return {
        kind: "tool_result",
        staging_id: ctx.stagingId,
        status: "error",
        result: { code: "execute_threw", tool, message },
        summary: `local tool ${tool} threw: ${message}`,
      };
    }
  }
}
