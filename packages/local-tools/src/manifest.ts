/**
 * WS-10 (R-09) — On-device tool metadata manifest. Single source of
 * truth for both iOS (`apps/mobile`) and desktop (`apps/desktop`).
 *
 * Day-1 contract pinned by `test-plan-design-ws-10.md` §"Mock contract":
 *   - `name`, `kind: "local"`, `default_description`, `args_schema`
 *   - `as const` array so literal types flow through to consumers
 *
 * The registry-level `kind: "local"` literal is NOT the envelope
 * discriminator — it's the per-tool flag used by WS-13's catalog merge
 * to bucket on-device vs cloud tools. DEC-001 only renamed the
 * `ToolStagedPayload.kind` to `tool_kind` to avoid envelope shadowing;
 * the registry shape is untouched.
 *
 * WS-13 reads (`name`, `kind`, `default_description`, `args_schema`) for
 * the merged-view endpoint. WS-14/15 render `name` + `default_description`
 * on the Tools screen. Append-only until CP3 — adding a field requires
 * coordinating with `@cactus/api-types`' `ToolMetadataEntrySchema`.
 */

import { z } from "zod";

export const UpdateLocalTodoArgs = z.object({
  item: z.string().min(1),
  status: z.enum(["pending", "done", "cancelled"]),
});
export type UpdateLocalTodoArgs = z.infer<typeof UpdateLocalTodoArgs>;

export const CheckLocalInventoryArgs = z.object({
  item: z.string().min(1),
});
export type CheckLocalInventoryArgs = z.infer<typeof CheckLocalInventoryArgs>;

export const localToolsManifest = [
  {
    name: "update_local_todo",
    kind: "local" as const,
    default_description:
      "Call this when the user commits to doing a task during the call — updates the device's local todo list. Args: item (short phrase), status (pending|done|cancelled).",
    args_schema: UpdateLocalTodoArgs,
  },
  {
    name: "check_local_inventory",
    kind: "local" as const,
    default_description:
      "Call this when the user or peer asks whether something is in stock — reads the device's local inventory JSON. Args: item (singular noun).",
    args_schema: CheckLocalInventoryArgs,
  },
] as const;

export type LocalToolManifestEntry = (typeof localToolsManifest)[number];
