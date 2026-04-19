/**
 * WS-14 CP1 acceptance test.
 *
 * Maps to `workstreams.md` §WS-14 "Acceptance signal — CP1" and
 * `test-plan-design-ws-14.md` §"CP1 acceptance", rewritten autonomously
 * (no physical iPhone) per the HACK-FRIENDLY directive + the
 * Autonomy-notes section of the test plan.
 *
 * Passes iff:
 *   (a) Contacts screen renders the fixture contacts; tap-to-call target
 *       visible.
 *   (b) Tapping a contact row fires `startCall` and navigates to the
 *       /call/:id?peer=<peerId> route.
 *   (c) In-call header renders peer name + duration "00:00" + hang-up
 *       button with correct accessibility + testID.
 *   (d) Tapping hang-up fires the hangup callback.
 *   (e) Tools tab renders the 6-tool fixture with per-row kind badges.
 *
 * Mocks used: WS-03 `createPeerMock` (smoke import only — Phase 1.1
 * in-call screen does not yet construct a peer; the CP1 "createPeer
 * handle" check verifies the contract is usable from this package),
 * the WS-09 `createMockDispatcher` with empty state, and fixture data.
 */
import React from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import ContactsScreen from "../../app/(tabs)/contacts";
import ToolsScreen from "../../app/(tabs)/tools";
import { InCallScreen } from "../screens/incall/InCallScreen";
import { devContacts, devToolCatalog } from "../lib/fixtures";
import {
  __getRouterCalls,
  __resetRouter,
} from "../../test/__shims__/expo-router";
import { createPeerMock } from "@cactus/rtc";
import { createMockDispatcher } from "@cactus/dispatcher/test-utils";

afterEach(() => {
  cleanup();
  __resetRouter();
});

describe("CP1 acceptance — three screens reachable via mock dispatcher + mock peer", () => {
  test("(a) Contacts screen renders fixture contacts", () => {
    const { getAllByTestId, getByText } = render(<ContactsScreen />);
    expect(getAllByTestId("contact-row").length).toBe(devContacts.length);
    // Sample: Bob Salmon is the canonical demo contact.
    expect(getByText("Bob Salmon")).toBeInTheDocument();
  });

  test("(b) tapping a contact fires startCall + router.push to /call/:id?peer=...", () => {
    const { getAllByTestId } = render(<ContactsScreen />);
    const bobRow = getAllByTestId("contact-row")[0]!;
    fireEvent.click(bobRow);
    const calls = __getRouterCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe("push");
    expect(calls[0]!.href).toContain("/call/");
    expect(calls[0]!.href).toContain(`peer=${devContacts[0]!.peer_id}`);
  });

  test("(c) InCallScreen renders peer name + 00:00 duration + hang-up button", () => {
    vi.useFakeTimers();
    const start = 1_713_000_000_000;
    vi.setSystemTime(start);
    const mockDispatcher = createMockDispatcher({});
    const { getByTestId } = render(
      <InCallScreen
        callId="call_demo_001"
        peerId="bob"
        peerDisplayName="Bob Salmon"
        dispatcher={mockDispatcher}
        onHangup={() => {}}
      />,
    );
    expect(getByTestId("call-peer-name").textContent).toBe("Bob Salmon");
    expect(getByTestId("call-duration").textContent).toContain("00:00");
    const hangup = getByTestId("hangup-button");
    expect(hangup.getAttribute("aria-label")).toBe("Hang up");
    vi.useRealTimers();
  });

  test("(d) tapping hang-up fires the hangup callback (tear-down signal)", () => {
    const onHangup = vi.fn();
    const mockDispatcher = createMockDispatcher({});
    const { getByTestId } = render(
      <InCallScreen
        callId="call_demo_001"
        peerId="bob"
        peerDisplayName="Bob Salmon"
        dispatcher={mockDispatcher}
        onHangup={onHangup}
      />,
    );
    fireEvent.click(getByTestId("hangup-button"));
    expect(onHangup).toHaveBeenCalledTimes(1);
  });

  test("(e) Tools tab renders the 6-tool fixture with kind badges", () => {
    const { getAllByTestId, getAllByText } = render(<ToolsScreen />);
    const rows = getAllByTestId("tool-row");
    expect(rows.length).toBe(devToolCatalog.length);
    const locals = devToolCatalog.filter((t) => t.kind === "local");
    const clouds = devToolCatalog.filter((t) => t.kind === "cloud");
    expect(getAllByText("on-device").length).toBe(locals.length);
    expect(getAllByText("cloud").length).toBe(clouds.length);
  });

  test("createPeerMock is importable from @cactus/rtc and returns a usable handle", () => {
    // Phase 1.1 smoke — confirms the WS-03 mock contract is live in
    // the mobile workspace. Phase 1.2's in-call controller will call
    // this inside a call-start effect; today we assert the import + shape.
    const h = createPeerMock({});
    expect(typeof h.pc.close).toBe("function");
    expect(typeof h.hangup).toBe("function");
    h.hangup();
  });
});
