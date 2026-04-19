// Hardcoded users fixture (WS-16 mocks-only). Mirrors server/fixtures/users.json.
// Phase 1.2: replace with TanStack Query fetch against WS-04 GET /users.

export type UserFixture = {
  id: string;
  display_name: string;
  email: string;
};

export const USERS: UserFixture[] = [
  {
    id: "alice",
    display_name: "Alice",
    email: "alice@example.com",
  },
  {
    id: "bob",
    display_name: "Bob",
    email: "bob@example.com",
  },
];

export const USERS_BY_ID: Record<string, UserFixture> = Object.fromEntries(
  USERS.map((u) => [u.id, u]),
);
