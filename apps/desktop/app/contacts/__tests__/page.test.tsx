/**
 * WS-15 §U-1 — /contacts page renders and wires navigation.
 *
 * DEC-027 remediation: the page now reads via `useContactsQuery()`, so
 * every `render()` in this file wraps the tree in `QueryClientProvider`.
 * We assert the asynchronous loading -> data transition via
 * `findByTestId` / `waitFor`, which exercises the TanStack Query flow.
 */

import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const pushMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
}));

import ContactsPage from "../page";
import { MOCK_CONTACTS } from "../../../src/lib/fixtures";
import { QueryClientProvider } from "@tanstack/react-query";
import { createTestQueryClient } from "../../../src/lib/query/provider";

function renderWithQuery(ui: JSX.Element) {
  const client = createTestQueryClient();
  return render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

describe("ContactsPage (U-1)", () => {
  it("renders one row per MOCK_CONTACTS entry (after query resolves)", async () => {
    const { container } = renderWithQuery(<ContactsPage />);
    await waitFor(() => {
      const rows = container.querySelectorAll('[data-testid="contact-row"]');
      expect(rows.length).toBe(MOCK_CONTACTS.length);
    });
    for (const c of MOCK_CONTACTS) {
      expect(screen.getByText(c.display_name)).toBeInTheDocument();
    }
  });

  it("navigates to /call/<contactId> when a row is clicked", async () => {
    pushMock.mockClear();
    const { container } = renderWithQuery(<ContactsPage />);
    const row = await waitFor(() => {
      const r = container.querySelector<HTMLElement>(
        `[data-contact-id="${MOCK_CONTACTS[0]!.id}"]`,
      );
      if (!r) throw new Error("row not yet rendered");
      return r;
    });
    fireEvent.click(row);
    expect(pushMock).toHaveBeenCalledTimes(1);
    expect(pushMock).toHaveBeenCalledWith(`/call/${MOCK_CONTACTS[0]!.id}`);
  });

  it("surfaces a loading state before the query resolves", () => {
    const { container } = renderWithQuery(<ContactsPage />);
    // Synchronously, before microtask flush, the query is still
    // pending and we should see the loading sentinel.
    const loading = container.querySelector('[data-testid="contacts-loading"]');
    expect(loading).not.toBeNull();
  });
});
