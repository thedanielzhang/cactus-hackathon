/**
 * WS-10 contract — Registry shape + ToolResultPayload round-trip.
 *
 * Pins:
 *   - `localToolsManifest` and `localTools` agree on tool names.
 *   - Every tool's metadata satisfies the published `LocalToolSchema`
 *     (test-plan-design-ws-10.md §"Contract tests" §1).
 *   - Every tool's `execute(ctx, validArgs)` returns a value that
 *     `ToolResultPayload.parse` accepts (regression hook 1: WS-00 →
 *     WS-10 contract drift).
 *   - Tool names are exact stable identifiers — `update_local_todo`
 *     and `check_local_inventory`. (Renames cascade through WS-06's
 *     prompt and WS-13's catalog; this test is the canary.)
 */

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ToolResultPayload } from "@cactus/api-types";

import { localTools } from "../tools.js";
import { localToolsManifest } from "../manifest.js";
import { InMemoryStore, makeTestCtx } from "../test-utils.js";

const LocalToolSchema = z.object({
  name: z.string().min(1),
  kind: z.literal("local"),
  default_description: z.string().min(10),
  args_schema: z.unknown().refine(
    (v) => v != null && typeof (v as { safeParse?: unknown }).safeParse === "function",
    { message: "args_schema must expose a safeParse() (Zod schema)" },
  ),
  execute: z.unknown().refine((v) => typeof v === "function", {
    message: "execute must be a function",
  }),
});

describe("WS-10 contract — registry shape", () => {
  it("every tool entry satisfies LocalToolSchema", () => {
    for (const t of Object.values(localTools)) {
      expect(() => LocalToolSchema.parse(t)).not.toThrow();
    }
  });

  it("tool name keys equal the embedded name fields", () => {
    for (const [key, t] of Object.entries(localTools)) {
      expect(t.name).toBe(key);
    }
  });

  it("tool names match the MVP set exactly", () => {
    expect(Object.keys(localTools).sort()).toEqual(
      ["check_local_inventory", "update_local_todo"].sort(),
    );
  });

  it("registry names match manifest names (single source of truth)", () => {
    const registryNames = Object.values(localTools).map((t) => t.name).sort();
    const manifestNames = localToolsManifest.map((m) => m.name).sort();
    expect(registryNames).toEqual(manifestNames);
  });
});

describe("WS-10 contract — ToolResultPayload round-trip (regression hook 1: WS-00 → WS-10)", () => {
  const fixtures: Array<{ tool: string; args: unknown }> = [
    { tool: "update_local_todo", args: { item: "buy salmon", status: "done" } },
    { tool: "check_local_inventory", args: { item: "salmon" } },
  ];

  for (const { tool, args } of fixtures) {
    it(`execute(${tool}, validArgs) returns a parseable ToolResultPayload`, async () => {
      const store = new InMemoryStore();
      const ctx = makeTestCtx({ store, stagingId: `staging-${tool}` });
      const result = await localTools[tool].execute(ctx, args);
      const parsed = ToolResultPayload.parse(result);
      expect(parsed).toEqual(result);
    });

    it(`execute(${tool}, INVALID args) returns a parseable error ToolResultPayload (no throw)`, async () => {
      const store = new InMemoryStore();
      const ctx = makeTestCtx({ store, stagingId: `staging-${tool}-err` });
      // Wrong-type args.
      const bad = { wrong: "shape", fields: 42 };
      const result = await localTools[tool].execute(ctx, bad as unknown);
      // Must round-trip — the contract is "errors are payloads, not throws".
      expect(() => ToolResultPayload.parse(result)).not.toThrow();
      expect(result.status).toBe("error");
    });
  }
});
