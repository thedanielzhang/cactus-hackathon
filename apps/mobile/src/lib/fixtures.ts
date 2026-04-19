/**
 * WS-14 mocks-only: hardcoded fixtures for the three-screen scaffolding.
 *
 * These fixtures stand in for:
 *   - WS-04 `GET /users/:id/contacts` (Contacts screen)
 *   - WS-13 `GET /users/:id/tools` (Tools screen)
 *   - `UserOut` lookup for the in-call header peer name
 *
 * TODO(Phase 1.2): replace with real fetch against msw-stubbed handlers
 * (WS-04 `@cactus/api-types/msw/*`, WS-13 catalog endpoint) and eventually
 * live `/users/:id/...` REST in integration.
 */

import type { ContactOut, UserOut } from "@cactus/api-types";

/** Dummy contacts for the Contacts screen FlatList (R-15). */
export const devContacts: ContactOut[] = [
  {
    id: "contact-1",
    owner_id: "alice",
    peer_id: "bob",
    display_name: "Bob Salmon",
  },
  {
    id: "contact-2",
    owner_id: "alice",
    peer_id: "carol",
    display_name: "Carol Tuna",
  },
  {
    id: "contact-3",
    owner_id: "alice",
    peer_id: "dave",
    display_name: "Dave Kelp",
  },
  {
    id: "contact-4",
    owner_id: "alice",
    peer_id: "erin",
    display_name: "Erin Urchin",
  },
  {
    id: "contact-5",
    owner_id: "alice",
    peer_id: "frank",
    display_name: "Frank Flounder",
  },
];

/**
 * Tool catalog entry shape. WS-13 is expected to publish
 * `ToolCatalogEntry` in `@cactus/api-types` (merged view of on-device
 * manifest + user config). Until that lands, we mirror the minimal shape
 * the Tools screen needs to render.
 *
 * TODO(Phase 1.2): replace this local type with
 * `import { ToolCatalogEntry } from "@cactus/api-types"` once WS-13 ships.
 */
export interface ToolCatalogEntryLike {
  name: string;
  kind: "local" | "cloud";
  description: string;
  enabled: boolean;
}

/** Six-tool fixture — two local + four cloud, matching PRD day-1 defaults. */
export const devToolCatalog: ToolCatalogEntryLike[] = [
  {
    name: "update_local_todo",
    kind: "local",
    description:
      "Call when the user commits to doing a task during the call — updates the device's local todo list.",
    enabled: true,
  },
  {
    name: "check_local_inventory",
    kind: "local",
    description:
      "Call when the user or peer asks whether something is in stock — reads the device's local inventory.",
    enabled: true,
  },
  {
    name: "web_search",
    kind: "cloud",
    description:
      "Call for general factual lookups grounded in the public web.",
    enabled: true,
  },
  {
    name: "lookup_recipe",
    kind: "cloud",
    description:
      "Call when the user or peer asks for a recipe — returns a structured recipe with ingredients and steps.",
    enabled: true,
  },
  {
    name: "send_sms",
    kind: "cloud",
    description:
      "Call when the user asks to text someone — sends an SMS via the cloud provider.",
    enabled: false,
  },
  {
    name: "create_calendar_event",
    kind: "cloud",
    description:
      "Call when the user commits to an event at a specific time — creates a calendar entry.",
    enabled: true,
  },
];

/** Look up a peer's display_name by peer_id for the in-call header. */
export function devPeerUser(peerId: string): UserOut {
  const c = devContacts.find((x) => x.peer_id === peerId);
  return {
    id: peerId,
    display_name: c?.display_name ?? peerId,
  };
}
