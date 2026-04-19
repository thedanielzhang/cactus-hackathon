/**
 * WS-15 mocks-only fixtures — contacts + tools.
 *
 * Kept deliberately inline (not imported from server fixtures) so the
 * desktop app compiles and renders with zero server dependency during
 * mocks-only phase. Phase 1.2 replaces these with TanStack Query hooks
 * against WS-04 `/users/:id/contacts` and WS-13 `/users/:id/tools`.
 *
 * Types reference `@cactus/api-types` to catch drift at compile time.
 */

import type { ContactOut } from "@cactus/api-types";

/**
 * Contacts for the default `alice` user. Mirrors the salmon-script
 * fixture cast (Alice → Bob).
 */
export const MOCK_CONTACTS: ContactOut[] = [
  {
    id: "c-bob",
    owner_id: "alice",
    peer_id: "bob",
    display_name: "Bob",
  },
  {
    id: "c-carol",
    owner_id: "alice",
    peer_id: "carol",
    display_name: "Carol",
  },
];

/**
 * Local shape for the tools list. We intentionally do NOT import a
 * schema from `@cactus/api-types` for tools here — WS-13's
 * `/users/:id/tools` schema lands in Phase 1.2 and this file will be
 * replaced with a fetch-backed hook at that time.
 *
 * TODO (Phase 1.2): replace with `ToolMergedOut` (or whatever WS-13
 * names the merged catalog row) from `@cactus/api-types`.
 */
export interface MockTool {
  name: string;
  kind: "local" | "cloud";
  enabled: boolean;
  description: string;
}

/**
 * Six-tool demo catalog (R-09 local + R-10 cloud) — matches the PRD
 * §5 R-09/R-10 enumeration. Mix of enabled/disabled exercises the
 * disabled-styling test from test-plan U-2.
 */
export const MOCK_TOOLS: MockTool[] = [
  {
    name: "update_local_todo",
    kind: "local",
    enabled: true,
    description: "Append a todo item to the local device store.",
  },
  {
    name: "check_local_inventory",
    kind: "local",
    enabled: true,
    description: "Query an in-browser inventory fixture for an item.",
  },
  {
    name: "log_purchase_to_sheet",
    kind: "cloud",
    enabled: true,
    description: "Append a purchase row to the shared Google Sheet.",
  },
  {
    name: "email_summary",
    kind: "cloud",
    enabled: false,
    description: "Send an email summary to the peer.",
  },
  {
    name: "create_calendar_event",
    kind: "cloud",
    enabled: true,
    description: "Create a calendar event for an agreed pickup.",
  },
  {
    name: "slack_ping",
    kind: "cloud",
    enabled: false,
    description: "Ping a Slack channel with the committed action.",
  },
];
