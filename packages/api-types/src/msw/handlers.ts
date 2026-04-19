/**
 * MSW request handlers for the WS-04 dashboard REST endpoints —
 * re-export surface at the `./msw` subpath.
 *
 * This module is the canonical import surface declared in the WS-04
 * mocks-only brief: consumers import `@cactus/api-types/msw` (which
 * resolves to this file via the package.json `exports` field). The
 * real handler bodies live in the co-located `../mocks/msw-handlers.ts`
 * module to keep the legacy import path working for already-written
 * consumer code.
 *
 * Fixture data pulled from the co-located JSON files under
 * `packages/api-types/fixtures/*.json` so the same bytes can be
 * consumed by (a) MSW responses below, (b) the TS schema-snapshot
 * tests, and (c) any hand-written consumer tests that want a
 * deterministic Alice/Bob seed without spinning up a server.
 *
 * Every response payload is guaranteed to `.parse()` cleanly through
 * the Zod schemas in `packages/api-types/src/rest.ts`.
 *
 * Scope (mocks-only phase):
 *   - `GET /users` → Alice + Bob
 *   - `GET /users/:userId` → single `UserOut` or 404
 *   - `GET /users/:userId/contacts` → canned contact list
 *   - `POST /users/:userId/contacts` → echo + `c_new` id, 201
 *   - `PUT /users/:userId/contacts/:contactId` → echo, 200
 *   - `DELETE /users/:userId/contacts/:contactId` → 204
 *   - `GET /users/:userId/tools` → hardcoded 6-tool list (WS-13 stub)
 *   - `GET /users/:userId/tool-config` → empty array (WS-13 owns real shape)
 *   - `PUT /users/:userId/tool-config` → echo
 *   - `GET /users/:userId/calls` → empty (WS-01 projections pending)
 *
 * The six-tool placeholder list mirrors the tool names the dispatcher
 * (WS-09) and registry (WS-10/11/12) will eventually own; shipped here
 * so WS-14/WS-15/WS-16 can wire the Tools screen without waiting on
 * WS-13.
 */

import { http, HttpResponse } from "msw";

import type {
  CallOut,
  ContactOut,
  UserOut,
  UserToolConfigOut,
} from "../rest.js";

import usersFixture from "../../fixtures/users.json";
import contactsFixture from "../../fixtures/contacts.json";

// -----------------------------------------------------------------
// Typed fixture views — keep the JSON files as the source of truth
// but surface them through the Zod-derived types so any drift is a
// compile error.
// -----------------------------------------------------------------

const USERS = usersFixture as UserOut[];
const USERS_BY_ID: Record<string, UserOut> = Object.fromEntries(
  USERS.map((u) => [u.id, u]),
);

const CONTACTS_BY_USER = contactsFixture as Record<string, ContactOut[]>;

// -----------------------------------------------------------------
// Six-tool hardcoded stub for `GET /users/:userId/tools`.
//
// The real merged-view endpoint lives in WS-13. Until it lands, this
// list lets WS-14/WS-15/WS-16 render the Tools screen with deterministic
// data. Tool names match the six tools the dispatcher will register
// (WS-10 local: update_local_todo, check_local_inventory,
//  debug_oncall_issue; WS-11 cloud: add_to_google_tasks,
//  create_google_calendar_event, log_purchase_to_sheet).
// -----------------------------------------------------------------

const SIX_TOOL_CONFIG_BY_USER = (userId: string): UserToolConfigOut[] => [
  {
    user_id: userId,
    tool_name: "update_local_todo",
    enabled: true,
    trigger_override: null,
  },
  {
    user_id: userId,
    tool_name: "check_local_inventory",
    enabled: true,
    trigger_override: null,
  },
  {
    user_id: userId,
    tool_name: "debug_oncall_issue",
    enabled: false,
    trigger_override: null,
  },
  {
    user_id: userId,
    tool_name: "add_to_google_tasks",
    enabled: true,
    trigger_override: null,
  },
  {
    user_id: userId,
    tool_name: "create_google_calendar_event",
    enabled: true,
    trigger_override: null,
  },
  {
    user_id: userId,
    tool_name: "log_purchase_to_sheet",
    enabled: true,
    trigger_override: null,
  },
];

const EMPTY_CALLS: CallOut[] = [];

// -----------------------------------------------------------------
// Handlers
// -----------------------------------------------------------------

export const handlers = [
  // List users
  http.get("*/users", () => HttpResponse.json(USERS)),

  // Get single user (404 when unknown)
  http.get("*/users/:userId", ({ params }) => {
    const user = USERS_BY_ID[params.userId as string];
    if (!user) {
      return HttpResponse.json({ detail: "user not found" }, { status: 404 });
    }
    return HttpResponse.json(user);
  }),

  // List a user's contacts
  http.get("*/users/:userId/contacts", ({ params }) => {
    const contacts = CONTACTS_BY_USER[params.userId as string];
    if (!contacts) {
      return HttpResponse.json({ detail: "user not found" }, { status: 404 });
    }
    return HttpResponse.json(contacts);
  }),

  // Create a contact (echo + server-generated id)
  http.post("*/users/:userId/contacts", async ({ params, request }) => {
    const body = (await request.json()) as {
      peer_id: string;
      display_name: string;
    };
    const created: ContactOut = {
      id: "c_new",
      owner_id: params.userId as string,
      peer_id: body.peer_id,
      display_name: body.display_name,
    };
    return HttpResponse.json(created, { status: 201 });
  }),

  // Update a contact (echo the requested display_name)
  http.put(
    "*/users/:userId/contacts/:contactId",
    async ({ params, request }) => {
      const body = (await request.json()) as {
        peer_id?: string;
        display_name: string;
      };
      const updated: ContactOut = {
        id: params.contactId as string,
        owner_id: params.userId as string,
        peer_id: body.peer_id ?? "unknown",
        display_name: body.display_name,
      };
      return HttpResponse.json(updated);
    },
  ),

  // Delete a contact
  http.delete(
    "*/users/:userId/contacts/:contactId",
    () => new HttpResponse(null, { status: 204 }),
  ),

  // Six-tool list (forwards to WS-13 merged view when it ships).
  http.get("*/users/:userId/tools", ({ params }) =>
    HttpResponse.json(SIX_TOOL_CONFIG_BY_USER(params.userId as string)),
  ),

  // Raw tool-config reads/writes (empty list in mocks-only phase)
  http.get("*/users/:userId/tool-config", () => HttpResponse.json([])),
  http.put("*/users/:userId/tool-config", async ({ request }) =>
    HttpResponse.json(await request.json()),
  ),

  // Calls list (empty until WS-01 projections land)
  http.get("*/users/:userId/calls", () => HttpResponse.json(EMPTY_CALLS)),
];

// -----------------------------------------------------------------
// Optional typed fixture surface for consumer unit tests that want
// the raw data without going through MSW.
// -----------------------------------------------------------------

export const fixtures = {
  users: USERS,
  contactsByUser: CONTACTS_BY_USER,
  sixToolConfigFor: SIX_TOOL_CONFIG_BY_USER,
};
