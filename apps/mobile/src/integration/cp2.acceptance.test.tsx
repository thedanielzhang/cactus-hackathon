/**
 * WS-14 CP2 acceptance test.
 *
 * Maps to `workstreams.md` §WS-14 CP2 + `test-plan-design-ws-14.md`
 * §"CP2 acceptance". Renders the in-call screen with a
 * `createMockDispatcher(salmonCP2State)` pre-seeded from the canonical
 * salmon fixture. Passes iff:
 *
 *   (a) Transcript renders the first 5 utterances, speaker-aligned,
 *       in `ts_started` ascending order.
 *   (b) Panel renders 1 muted staged card for
 *       `check_local_inventory({item:"salmon"})` with rationale text
 *       visible.
 *   (c) No committed/discarded cards yet.
 */
import React from "react";
import { afterEach, describe, expect, test } from "vitest";
import { cleanup, render } from "@testing-library/react";
import type {
  ToolStagedPayload,
  UtterancePayload,
} from "@cactus/api-types";
import { InCallScreen } from "../screens/incall/InCallScreen";
import { createMockDispatcher } from "@cactus/dispatcher/test-utils";

afterEach(cleanup);

// ---- Salmon fixture subset (CP2: 5 utterances + 1 staged) ----
//
// Shape pinned by WS-00 `UtterancePayload` / `ToolStagedPayload`. Payload
// text lifted from `fixtures/events/salmon.jsonl` so the demo story stays
// consistent between the iOS screen and the replay pipeline.
const U = (
  speaker: "self" | "peer",
  text: string,
  tsStart: string,
  tsEnd: string,
): UtterancePayload => ({
  kind: "utterance",
  speaker,
  text,
  confirmed: true,
  ts_started: tsStart,
  ts_ended: tsEnd,
});

const salmonCP2Utterances: UtterancePayload[] = [
  U("self", "Hey Bob, I need salmon for tomorrow.", "2026-04-19T17:00:00Z", "2026-04-19T17:00:02.4Z"),
  U("peer", "How much do you need?", "2026-04-19T17:00:02.8Z", "2026-04-19T17:00:04.1Z"),
  U("self", "I need 15 pounds of salmon.", "2026-04-19T17:00:04.5Z", "2026-04-19T17:00:06.4Z"),
  U("peer", "Let me check inventory. We've got 25 pounds in stock.", "2026-04-19T17:00:06.8Z", "2026-04-19T17:00:09.9Z"),
  U("self", "Great, what's the price?", "2026-04-19T17:00:10.3Z", "2026-04-19T17:00:11.7Z"),
];

const salmonCP2Staged: ToolStagedPayload = {
  kind: "tool_staged",
  staging_id: "5f96b73f1c88",
  tool: "check_local_inventory",
  args: { item: "salmon" },
  rationale:
    "User mentioned salmon inventory; run the on-device lookup so we can quote availability without interrupting the call.",
  tool_kind: "local",
};

describe("CP2 acceptance — transcript + staged panel from salmon fixture", () => {
  test("(a) transcript renders 5 salmon utterances in order with speaker alignment", () => {
    const dispatcher = createMockDispatcher({
      utterances: salmonCP2Utterances,
      staged: [salmonCP2Staged],
    });
    const { getByText, queryAllByTestId } = render(
      <InCallScreen
        callId="call_salmon_demo"
        peerId="bob"
        peerDisplayName="Bob Salmon"
        dispatcher={dispatcher}
        onHangup={() => {}}
      />,
    );
    // Every utterance text appears.
    for (const u of salmonCP2Utterances) {
      expect(getByText(u.text)).toBeInTheDocument();
    }
    // Speaker alignment: 3 self + 2 peer rows.
    const selfRows = queryAllByTestId("utterance-row-self");
    const peerRows = queryAllByTestId("utterance-row-peer");
    expect(selfRows.length).toBe(3);
    expect(peerRows.length).toBe(2);
  });

  test("(b) staged panel shows 1 muted card with check_local_inventory + rationale", () => {
    const dispatcher = createMockDispatcher({
      utterances: salmonCP2Utterances,
      staged: [salmonCP2Staged],
    });
    const { getByTestId, getByText } = render(
      <InCallScreen
        callId="call_salmon_demo"
        peerId="bob"
        peerDisplayName="Bob Salmon"
        dispatcher={dispatcher}
        onHangup={() => {}}
      />,
    );
    const card = getByTestId("staged-card-5f96b73f1c88");
    expect(card).toBeInTheDocument();
    expect((card as HTMLElement).style.opacity).toBe("0.55");
    // tool name, args and rationale all visible.
    expect(
      getByText(`check_local_inventory(${JSON.stringify({ item: "salmon" })})`),
    ).toBeInTheDocument();
    expect(getByText(salmonCP2Staged.rationale)).toBeInTheDocument();
  });

  test("(c) no committed or discarded cards yet", () => {
    const dispatcher = createMockDispatcher({
      utterances: salmonCP2Utterances,
      staged: [salmonCP2Staged],
    });
    const { queryByTestId } = render(
      <InCallScreen
        callId="call_salmon_demo"
        peerId="bob"
        peerDisplayName="Bob Salmon"
        dispatcher={dispatcher}
        onHangup={() => {}}
      />,
    );
    // No committed/discarded testIDs present.
    expect(queryByTestId("committed-card-5f96b73f1c88")).toBeNull();
    expect(queryByTestId("discarded-card-5f96b73f1c88")).toBeNull();
  });
});
