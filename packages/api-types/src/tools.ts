/**
 * Tool-catalog response schema — WS-13 (mocks-only phase).
 *
 * Twin of `cloud_server/catalog/merged_view.py` (FastAPI JSON).
 * Every downstream consumer of `GET /users/:id/tools` — WS-06
 * (agent-prompt builder), WS-14 (iOS Tools screen), WS-15 (desktop
 * Tools screen), WS-16 (dashboard tool-config page) — parses the
 * response through `ToolsListResponseSchema` and imports the
 * `ToolsListResponse` type for typed fetch results.
 *
 * Response shape (pinned by workstreams.md §WS-13, duplicated here
 * in Zod for TS compile-time safety):
 *
 *     {
 *       "tools": [
 *         {
 *           "name":        string,
 *           "kind":        "local" | "cloud",
 *           "description": string,
 *           "args_schema": { ...JSON-Schema-ish dict... },
 *           "enabled":     boolean
 *         },
 *         ...
 *       ]
 *     }
 *
 * DEC-001 note:
 *   The `kind` field here is the tool-catalog's static local/cloud
 *   discriminator (tool-metadata level). It is NOT the same as the
 *   envelope-level `tool_kind` field on `ToolStagedPayload`, which
 *   DEC-001 renamed to avoid shadowing the discriminator `kind` on
 *   the event envelope. Tool-catalog responses never cross the
 *   event-envelope boundary, so keeping `kind` here matches the PRD
 *   §R-11 bullet verbatim.
 *
 * All object schemas are `.strict()` — extra fields reject. This
 * matches the producer-side pydantic pattern from `rest.ts`.
 */

import { z } from "zod";

// -----------------------------------------------------------------
// Tool-kind discriminator (catalog-level)
// -----------------------------------------------------------------

export const TOOL_KINDS = ["local", "cloud"] as const;
export const ToolKindSchema = z.enum(TOOL_KINDS);
export type ToolKind = z.infer<typeof ToolKindSchema>;

// -----------------------------------------------------------------
// args_schema
//
// Carried verbatim from the registry. Type-wise it's just a dict of
// unknowns; runtime-wise we pin it as an object at the top level so
// consumers can cheaply detect "this is a JSON-Schema object" and
// render it. Deeper JSON-Schema shape validation is intentionally NOT
// done here — the catalog is a pass-through of the server-side
// registry, and over-constraining would force this file to chase
// every JSON-Schema feature WS-10/11/12 might introduce.
// -----------------------------------------------------------------

export const ToolArgsSchemaSchema = z.record(z.string(), z.unknown());
export type ToolArgsSchema = z.infer<typeof ToolArgsSchemaSchema>;

// -----------------------------------------------------------------
// Single catalog entry
// -----------------------------------------------------------------

export const ToolCatalogEntrySchema = z
  .object({
    name: z.string().min(1),
    kind: ToolKindSchema,
    description: z.string(),
    args_schema: ToolArgsSchemaSchema,
    enabled: z.boolean(),
  })
  .strict();
export type ToolCatalogEntry = z.infer<typeof ToolCatalogEntrySchema>;

// -----------------------------------------------------------------
// List response
// -----------------------------------------------------------------

export const ToolsListResponseSchema = z
  .object({
    tools: z.array(ToolCatalogEntrySchema),
  })
  .strict();
export type ToolsListResponse = z.infer<typeof ToolsListResponseSchema>;
