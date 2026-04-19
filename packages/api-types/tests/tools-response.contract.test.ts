/**
 * WS-13 consumer-side contract tests C6 / C7.
 *
 * Spec: test-plan-design-ws-13.md §Contract tests (consumer side).
 *
 * - C6: parses the Python-emitted golden fixture
 *   `packages/api-types/fixtures/tools_response_alice_default.json`
 *   through `ToolsListResponseSchema`. If the Python wire shape drifts
 *   from the Zod schema, this fails.
 *
 * - C7: compile-time assertion that `z.infer<typeof
 *   ToolCatalogEntrySchema>` is structurally compatible with the
 *   hand-authored `Expected` type. Removing a field from the Zod
 *   schema breaks the TS build of this file.
 */

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { z } from "zod";

import {
  ToolCatalogEntrySchema,
  ToolsListResponseSchema,
} from "../src/tools.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE_PATH = resolve(
  HERE,
  "../fixtures/tools_response_alice_default.json"
);

describe("WS-13 tools-response contract", () => {
  it("C6: golden fixture parses through ToolsListResponseSchema", () => {
    const raw = readFileSync(FIXTURE_PATH, "utf-8");
    const parsed = JSON.parse(raw);
    const result = ToolsListResponseSchema.safeParse(parsed);
    if (!result.success) {
      // Print errors for debug clarity if the assertion below fails.
      console.error(result.error.format());
    }
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.tools).toHaveLength(6);
    }
  });

  it("C6.1: every entry has the canonical six tool names", () => {
    const parsed = JSON.parse(readFileSync(FIXTURE_PATH, "utf-8"));
    const data = ToolsListResponseSchema.parse(parsed);
    const names = new Set(data.tools.map((t) => t.name));
    expect(names).toEqual(
      new Set([
        "check_local_inventory",
        "update_local_todo",
        "log_purchase_to_sheet",
        "add_to_google_tasks",
        "create_google_calendar_event",
        "debug_oncall_issue",
      ])
    );
  });

  it("C6.2: kind distribution is 2 local + 4 cloud", () => {
    const parsed = JSON.parse(readFileSync(FIXTURE_PATH, "utf-8"));
    const data = ToolsListResponseSchema.parse(parsed);
    const local = data.tools.filter((t) => t.kind === "local").length;
    const cloud = data.tools.filter((t) => t.kind === "cloud").length;
    expect(local).toBe(2);
    expect(cloud).toBe(4);
  });

  it("C6.3: every entry is enabled in the default fixture", () => {
    const parsed = JSON.parse(readFileSync(FIXTURE_PATH, "utf-8"));
    const data = ToolsListResponseSchema.parse(parsed);
    expect(data.tools.every((t) => t.enabled === true)).toBe(true);
  });
});

// --------------------------------------------------------------------
// C7 — compile-time structural-equivalence check.
//
// If `ToolCatalogEntrySchema` loses a field (or a field's type
// changes), the assignment below fails to typecheck. The vitest
// runtime here is incidental; `tsc` is the actual gatekeeper.
// --------------------------------------------------------------------

type Expected = {
  name: string;
  kind: "local" | "cloud";
  description: string;
  args_schema: Record<string, unknown>;
  enabled: boolean;
};

const _structuralCheck: Expected = {} as z.infer<
  typeof ToolCatalogEntrySchema
>;
// Reference `_structuralCheck` so the TS compiler doesn't drop it.
void _structuralCheck;
