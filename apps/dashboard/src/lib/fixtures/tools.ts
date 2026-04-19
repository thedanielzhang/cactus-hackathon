// Hardcoded 6-tool merged-view fixture (WS-13 shape) for R-19 Tool Config page.
// Phase 1.2: replace with TanStack Query against WS-13 GET /users/:id/tools.

export type ToolCatalogEntry = {
  name: string;
  kind: "local" | "cloud";
  description: string;
  trigger_override: string | null;
  enabled: boolean;
};

export const ALICE_TOOLS: ToolCatalogEntry[] = [
  {
    name: "check_local_inventory",
    kind: "local",
    description: "Check inventory in local SQLite.",
    trigger_override: null,
    enabled: true,
  },
  {
    name: "update_local_todo",
    kind: "local",
    description: "Append to the on-device todo list.",
    trigger_override: "when the user mentions something to remember",
    enabled: true,
  },
  {
    name: "log_purchase_to_sheet",
    kind: "cloud",
    description: "Log a confirmed purchase to a Google Sheet.",
    trigger_override: null,
    enabled: false,
  },
  {
    name: "send_confirmation_email",
    kind: "cloud",
    description: "Send a confirmation email via Gmail.",
    trigger_override: null,
    enabled: true,
  },
  {
    name: "schedule_followup",
    kind: "cloud",
    description: "Create a Google Calendar event for follow-up.",
    trigger_override: null,
    enabled: false,
  },
  {
    name: "debug_oncall_issue",
    kind: "cloud",
    description: "Query PagerDuty/Datadog for on-call context.",
    trigger_override: null,
    enabled: true,
  },
];
