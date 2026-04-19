"use client";

/**
 * WS-15 /contacts page — TanStack-Query-backed contact list.
 *
 * DEC-027 remediation: replaces the direct `MOCK_CONTACTS` import with
 * `useContactsQuery()`. The query's `queryFn` still returns the fixture
 * today (WS-04 REST not yet wired end-to-end from this page), but the
 * hook edge is now TanStack-Query-shaped so swapping in a real `fetch`
 * + Zod parse is a one-line change.
 *
 * Loading / error states surface per test-plan §U-1.
 */

import { useRouter } from "next/navigation";
import { useContactsQuery } from "../../src/lib/query/hooks";

export default function ContactsPage(): JSX.Element {
  const router = useRouter();
  const { data, isLoading, isError } = useContactsQuery("alice");

  return (
    <main style={{ padding: 24, maxWidth: 640, margin: "0 auto" }}>
      <h1>Contacts</h1>
      <p style={{ color: "#666" }}>
        Backed by `useContactsQuery()` — swaps to real
        `GET /users/:id/contacts` (WS-04) once the fetch layer lands.
      </p>
      {isLoading ? (
        <div data-testid="contacts-loading" style={{ color: "#888" }}>
          Loading…
        </div>
      ) : isError ? (
        <div data-testid="contacts-error" style={{ color: "#c62828" }}>
          Could not load contacts.
        </div>
      ) : (
        <ul
          data-testid="contacts-list"
          style={{ listStyle: "none", padding: 0 }}
        >
          {(data ?? []).map((c) => (
            <li
              key={c.id}
              data-testid="contact-row"
              data-contact-id={c.id}
              style={{
                padding: "12px 16px",
                borderBottom: "1px solid #eee",
                cursor: "pointer",
              }}
              onClick={() => {
                // TODO (WS-04 wiring): POST /calls before navigating,
                // rather than reusing the contact id as the call id.
                router.push(`/call/${c.id}`);
              }}
            >
              <strong>{c.display_name}</strong>
              <span style={{ color: "#888", marginLeft: 8 }}>
                ({c.peer_id})
              </span>
            </li>
          ))}
        </ul>
      )}
      <nav style={{ marginTop: 24 }}>
        <a href="/tools">Tools</a>
      </nav>
    </main>
  );
}
