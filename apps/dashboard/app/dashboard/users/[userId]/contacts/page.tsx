"use client";

// R-20 Contacts page — mocks-only scaffold.
// Phase 1.2 TODO: TanStack Query + shadcn <DataTable> + <Dialog> for add/edit,
// optimistic updates against WS-04 /users/:id/contacts.

import { use } from "react";
import { ALICE_CONTACTS } from "../../../../../src/lib/fixtures/contacts";
import { USERS_BY_ID } from "../../../../../src/lib/fixtures/users";

type Props = {
  // Next.js 15 wraps route params in a Promise. React's `use()` unwraps
  // it synchronously inside a client component.
  params: Promise<{ userId: string }>;
};

export default function ContactsPage({ params }: Props) {
  const { userId } = use(params);
  return <ContactsPageBody userId={userId} />;
}

/**
 * Sync-rendered body. Exported for Storybook (React 18 doesn't have
 * real `use()` in the storybook-bundled React) and for any non-Next
 * consumer. Next.js route still uses the default export above.
 */
export function ContactsPageBody({ userId }: { userId: string }) {
  const user = USERS_BY_ID[userId] ?? USERS_BY_ID.alice;
  const contacts = ALICE_CONTACTS;

  const noop = (action: string, contactId?: string) => {
    // Phase 1.2: wire to TanStack Query mutations.
    console.info("[mock] contacts", action, contactId);
  };

  return (
    <main data-page="contacts" data-user-id={userId} style={{ padding: 24 }}>
      <h1>Contacts — {user.display_name}</h1>

      <div style={{ marginTop: 12 }}>
        <button
          type="button"
          data-testid="contacts-add"
          onClick={() => noop("add")}
          style={{ padding: "6px 12px" }}
        >
          Add contact (no-op)
        </button>
      </div>

      <table
        data-testid="contacts-table"
        style={{
          borderCollapse: "collapse",
          marginTop: 16,
          width: "100%",
        }}
      >
        <thead>
          <tr>
            <th style={th}>Name</th>
            <th style={th}>Peer user id</th>
            <th style={th}>Actions</th>
          </tr>
        </thead>
        <tbody>
          {contacts.map((c) => (
            <tr key={c.id} data-contact-id={c.id}>
              <td style={td}>{c.display_name}</td>
              <td style={td}>
                <code>{c.peer_id}</code>
              </td>
              <td style={td}>
                <button
                  type="button"
                  onClick={() => noop("edit", c.id)}
                  style={{ marginRight: 8 }}
                >
                  Edit
                </button>
                <button type="button" onClick={() => noop("delete", c.id)}>
                  Delete
                </button>
              </td>
            </tr>
          ))}
          {contacts.length === 0 && (
            <tr>
              <td colSpan={3} style={{ ...td, color: "#888" }}>
                No contacts yet.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </main>
  );
}

const th: React.CSSProperties = {
  textAlign: "left",
  borderBottom: "1px solid #ddd",
  padding: "8px 12px",
  fontWeight: 600,
};
const td: React.CSSProperties = {
  borderBottom: "1px solid #eee",
  padding: "8px 12px",
  verticalAlign: "top",
};
