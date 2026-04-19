/**
 * WS-14 unit tests — R-15 Contacts screen.
 *
 * Aligns with `test-plan-design-ws-14.md` §Unit tests → Contacts screen.
 * The screen today reads from a hardcoded `devContacts` fixture in
 * `src/lib/fixtures.ts` (Phase 1.1 contract; Phase 1.2 swap to real
 * fetch is out of scope for this pass — DEC-009 direct-author).
 *
 * These tests pin the render behaviour that ships today:
 *   - FlatList renders one row per contact, with display_name visible.
 *   - Each row carries `testID="contact-row"`, `role="button"`,
 *     `aria-label="Call <name>"` (R-15 accessibility).
 *   - Tap a row → `startCall` fires, router.push is called with the
 *     `/call/:id?peer=<peerId>` href (per the Phase 1.1 imperative flow).
 *   - "Add contact" button is present, inert (no route change).
 */
import React from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { render, fireEvent, cleanup } from "@testing-library/react";
import ContactsScreen from "../../../app/(tabs)/contacts";
import { devContacts } from "../../lib/fixtures";
import { endCall, useCallStore } from "../useCallStore";
import {
  __getRouterCalls,
  __resetRouter,
} from "../../../test/__shims__/expo-router";

afterEach(() => {
  cleanup();
  __resetRouter();
  endCall();
});

describe("ContactsScreen (R-15)", () => {
  test("renders one row per fixture contact with display_name", () => {
    const { getAllByTestId, getByText } = render(<ContactsScreen />);
    const rows = getAllByTestId("contact-row");
    expect(rows.length).toBe(devContacts.length);
    for (const c of devContacts) {
      expect(getByText(c.display_name)).toBeInTheDocument();
    }
  });

  test("each row has accessibility role+label for screen readers", () => {
    const { getAllByTestId } = render(<ContactsScreen />);
    const rows = getAllByTestId("contact-row");
    rows.forEach((row, i) => {
      expect(row.getAttribute("role")).toBe("button");
      const label = row.getAttribute("aria-label") ?? "";
      // Phase 1.1 label format: "Call <display_name>"
      expect(label).toContain("Call");
      expect(label).toContain(devContacts[i]!.display_name);
    });
  });

  test("Add contact button is present with accessibility label", () => {
    const { getByTestId } = render(<ContactsScreen />);
    const btn = getByTestId("add-contact-button");
    expect(btn).toBeInTheDocument();
    expect(btn.getAttribute("aria-label")).toBe("Add contact");
  });

  test("tapping Add contact button does not navigate (Phase 1.1 no-op)", () => {
    const { getByTestId } = render(<ContactsScreen />);
    fireEvent.click(getByTestId("add-contact-button"));
    expect(__getRouterCalls()).toHaveLength(0);
  });

  test("tapping a row navigates to /call/:id?peer=<peerId> and seeds call store", () => {
    const { getAllByTestId } = render(<ContactsScreen />);
    const firstRow = getAllByTestId("contact-row")[0]!;

    const dateSpy = vi.spyOn(Date, "now").mockReturnValue(1713000000000);
    fireEvent.click(firstRow);
    dateSpy.mockRestore();

    const calls = __getRouterCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe("push");
    const href = calls[0]!.href ?? "";
    const peer = devContacts[0]!.peer_id;
    expect(href.startsWith(`/call/call-${peer}-`)).toBe(true);
    expect(href).toContain(`?peer=${peer}`);
  });

  test("tap on row seeds the call store with peerId + callId", () => {
    const { getAllByTestId } = render(<ContactsScreen />);
    const firstRow = getAllByTestId("contact-row")[0]!;
    fireEvent.click(firstRow);
    // Re-render a tiny probe component to read the hook; simpler to
    // import the module-scoped state directly via the hook — mount +
    // snapshot of `useCallStore`.
    const Probe = (): JSX.Element => {
      const s = useCallStore();
      return <div data-testid="probe">{`${s.callId}|${s.peerId}`}</div>;
    };
    const { getByTestId } = render(<Probe />);
    const text = getByTestId("probe").textContent ?? "";
    const [callId, peerId] = text.split("|");
    expect(peerId).toBe(devContacts[0]!.peer_id);
    expect(callId?.startsWith(`call-${devContacts[0]!.peer_id}-`)).toBe(true);
  });
});
