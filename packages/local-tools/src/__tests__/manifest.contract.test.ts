/**
 * WS-10 contract — manifest shape (regression hook 2 producer side).
 *
 * Pins the shape that WS-13 (`GET /users/:id/tools`) and WS-14/15 (Tools
 * screen render) consume. If WS-10 changes a field name or drops a
 * required field, this test fails AND WS-13's consumer test (in its
 * own package) fails — exactly the cross-WS regression hook described
 * in test-plan-design-ws-10.md §"Regression hooks" §Hook 2.
 *
 * The manifest is import-safe BEFORE `execute` is wired (WS-13's day-1
 * use case). We assert that here by constructing the manifest entries
 * without touching `localTools` (and thus without exercising any
 * execute body).
 */

import { describe, expect, it } from "vitest";
import { z } from "zod";

import { localToolsManifest } from "../manifest.js";

const ManifestEntrySchema = z.object({
  name: z.string().min(1),
  kind: z.literal("local"),
  default_description: z.string().min(10),
  args_schema: z.unknown().refine(
    (v) => v != null && typeof (v as { safeParse?: unknown }).safeParse === "function",
    { message: "args_schema must be a Zod schema" },
  ),
});

describe("WS-10 contract — manifest", () => {
  it("every entry parses ManifestEntrySchema", () => {
    for (const entry of localToolsManifest) {
      expect(() => ManifestEntrySchema.parse(entry)).not.toThrow();
    }
  });

  it("does NOT carry execute (manifest is metadata-only, day-1 publishable)", () => {
    for (const entry of localToolsManifest) {
      expect(
        (entry as unknown as Record<string, unknown>).execute,
      ).toBeUndefined();
    }
  });

  it("kind literal is 'local' — bucketing flag for WS-13 catalog merge", () => {
    for (const entry of localToolsManifest) {
      expect(entry.kind).toBe("local");
    }
  });

  it("tool names are stable identifiers", () => {
    expect(localToolsManifest.map((e) => e.name).sort()).toEqual([
      "check_local_inventory",
      "update_local_todo",
    ]);
  });
});
