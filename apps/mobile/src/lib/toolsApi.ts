/**
 * WS-13 tool catalog REST client (R-16).
 *
 * Calls `GET /users/:userId/tools` and parses the response through
 * `ToolsListResponseSchema` (`@cactus/api-types/tools` — see WS-13's
 * pinned shape). The response shape is:
 *
 *   { "tools": [ { "name", "kind", "description", "args_schema",
 *                  "enabled" }, ... ] }
 *
 * **Compat shim:** the WS-04 mocks-only msw handler at
 * `/users/:userId/tools` (matched via a wildcard prefix) ships an older
 * `UserToolConfigOut[]` shape
 * (rows of `{user_id, tool_name, enabled, trigger_override}`) that
 * predates the WS-13 contract. We tolerate either shape: if the
 * response is the older array-of-rows we synthesize a minimal
 * `ToolCatalogEntry` per row using a hardcoded local-tool description
 * map. Tests that want the real WS-13 shape stub their own msw handler
 * and the `tools[]` parse path is taken directly.
 */

import { z } from "zod";
import { ToolsListResponseSchema, type ToolCatalogEntry } from "@cactus/api-types/tools";
import { UserToolConfigOutSchema, type UserToolConfigOut } from "@cactus/api-types";

function apiBase(): string {
  const env = (globalThis as { process?: { env?: { EXPO_PUBLIC_API_BASE?: string } } }).process
    ?.env?.EXPO_PUBLIC_API_BASE;
  return env ?? "";
}

// Description fallback used when the older config-row shape is returned.
// The strings come from the prd.md §"Tool catalog" defaults so the
// Tools screen reads sensibly even against the legacy mock.
const FALLBACK_DESCRIPTIONS: Record<string, { kind: "local" | "cloud"; description: string }> = {
  update_local_todo: {
    kind: "local",
    description:
      "Call when the user commits to doing a task during the call — updates the device's local todo list.",
  },
  check_local_inventory: {
    kind: "local",
    description:
      "Call when the user or peer asks whether something is in stock — reads the device's local inventory.",
  },
  debug_oncall_issue: {
    kind: "cloud",
    description:
      "Call when the user describes an on-call incident — drafts an RCA via the cloud LLM-reasoning workflow.",
  },
  add_to_google_tasks: {
    kind: "cloud",
    description:
      "Call when the user agrees to a follow-up task — creates a Google Tasks entry.",
  },
  create_google_calendar_event: {
    kind: "cloud",
    description:
      "Call when the user commits to a meeting at a specific time — creates a Google Calendar event.",
  },
  log_purchase_to_sheet: {
    kind: "cloud",
    description:
      "Call when the user confirms a purchase commitment — appends a row to the demo Sheet.",
  },
};

function configRowsToCatalog(rows: UserToolConfigOut[]): ToolCatalogEntry[] {
  return rows.map((r): ToolCatalogEntry => {
    const fallback =
      FALLBACK_DESCRIPTIONS[r.tool_name] ??
      ({ kind: "cloud", description: r.tool_name } as const);
    return {
      name: r.tool_name,
      kind: fallback.kind,
      description: fallback.description,
      args_schema: {},
      enabled: r.enabled,
    };
  });
}

export async function fetchTools(userId: string): Promise<ToolCatalogEntry[]> {
  const res = await fetch(`${apiBase()}/users/${encodeURIComponent(userId)}/tools`);
  if (!res.ok) {
    throw new Error(`fetchTools(${userId}) failed: ${res.status}`);
  }
  const body = await res.json();

  // Try the WS-13 spec shape first.
  const ws13 = ToolsListResponseSchema.safeParse(body);
  if (ws13.success) return ws13.data.tools;

  // Fall back to the legacy WS-04 mocks-only shape (UserToolConfigOut[]).
  const legacy = z.array(UserToolConfigOutSchema).safeParse(body);
  if (legacy.success) return configRowsToCatalog(legacy.data);

  throw new Error(
    `fetchTools(${userId}): response shape matched neither WS-13 ToolsListResponse nor UserToolConfigOut[]`,
  );
}
