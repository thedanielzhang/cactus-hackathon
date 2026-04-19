/**
 * MSW request handlers for the WS-04 dashboard REST endpoints —
 * mocks-only phase.
 *
 * Canned fixtures mirror `cloud_server/db/seeds.py`:
 *   - Users: Alice + Bob
 *   - Contacts: alice -> bob ("c1"), bob -> alice ("c2")
 *
 * Consumers (WS-14 iOS jest, WS-15 desktop vitest, WS-16 dashboard
 * storybook) import `restHandlers` and pass them to `setupServer` /
 * `setupWorker`. Every handler returns a payload that is guaranteed
 * to `.parse()` cleanly through the Zod schemas in
 * `packages/api-types/src/rest.ts`.
 *
 * Scaffolding note: `msw` is NOT a dependency of this package — it's
 * a devDependency of each consuming app. The file is valid TS that
 * will resolve `msw` at the consumer's node_modules when they import
 * it, exactly the same pattern used by test libraries that ship
 * typed mocks.
 *
 * When the real WS-04 FastAPI router lands, these handlers will be
 * regenerated from the producer-side contract fixtures emitted by
 * `pytest --emit-fixtures` (see test-plan-design-ws-04.md §"Fixture
 * promotion rule"). Until then, the canned responses below are the
 * canonical mock.
 */

import { http, HttpResponse } from "msw";

import type { CallOut, ContactOut, UserOut, UserToolConfigOut } from "../src/rest.js";

// -----------------------------------------------------------------
// Canned fixtures (kept in this file so the single export surface
// is self-contained — `packages/api-types/fixtures/rest/*.json`
// will replace these once the producer side emits them).
// -----------------------------------------------------------------

const ALICE: UserOut = { id: "alice", display_name: "Alice" };
const BOB: UserOut = { id: "bob", display_name: "Bob" };
const USERS: UserOut[] = [ALICE, BOB];

const ALICE_CONTACTS: ContactOut[] = [
  { id: "c1", owner_id: "alice", peer_id: "bob", display_name: "Bob" },
];
const BOB_CONTACTS: ContactOut[] = [
  { id: "c2", owner_id: "bob", peer_id: "alice", display_name: "Alice" },
];

const CONTACTS_BY_USER: Record<string, ContactOut[]> = {
  alice: ALICE_CONTACTS,
  bob: BOB_CONTACTS,
};

const USERS_BY_ID: Record<string, UserOut> = {
  alice: ALICE,
  bob: BOB,
};

// Empty arrays for the tool-config + calls endpoints — consumers
// can still parse the shape; the real data arrives when WS-13 /
// WS-01 land.
const EMPTY_TOOL_CONFIG: UserToolConfigOut[] = [];
const EMPTY_CALLS: CallOut[] = [];

// -----------------------------------------------------------------
// Handlers
// -----------------------------------------------------------------

export const restHandlers = [
  // List users
  http.get("*/users", () => HttpResponse.json(USERS)),

  // Get single user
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

  // Create a contact (echoes request back with a server-generated id)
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

  // Delete a contact
  http.delete("*/users/:userId/contacts/:contactId", () =>
    new HttpResponse(null, { status: 204 }),
  ),

  // Tool config (empty in mocks-only phase — WS-13 owns the merged view)
  http.get("*/users/:userId/tool-config", () =>
    HttpResponse.json(EMPTY_TOOL_CONFIG),
  ),
  http.put("*/users/:userId/tool-config", async ({ request }) =>
    HttpResponse.json(await request.json()),
  ),

  // Calls list (empty in mocks-only phase — WS-01 projections land later)
  http.get("*/users/:userId/calls", () => HttpResponse.json(EMPTY_CALLS)),
];

export const restFixtures = {
  users: USERS,
  aliceContacts: ALICE_CONTACTS,
  bobContacts: BOB_CONTACTS,
};
