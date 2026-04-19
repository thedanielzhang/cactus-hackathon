// Hardcoded contacts fixture for R-20. Phase 1.2: wire to WS-04 /users/:id/contacts.

export type ContactFixture = {
  id: string;
  owner_id: string;
  peer_id: string;
  display_name: string;
};

export const ALICE_CONTACTS: ContactFixture[] = [
  {
    id: "contact_alice_bob",
    owner_id: "alice",
    peer_id: "bob",
    display_name: "Bob",
  },
];
