/**
 * WS-14 CP3 acceptance test.
 *
 * Maps to `workstreams.md` §WS-14 CP3 + `test-plan-design-ws-14.md`
 * §"CP3 acceptance". Renders the in-call screen at end-of-salmon-call
 * state and asserts:
 *
 *   (a) Full transcript renders (8+ utterances).
 *   (b) Panel renders 3 committed cards lit up with result summary
 *       text inline.
 *   (c) 1 discarded card faded (salmon-then-tuna contradiction case).
 *   (d) Every committed/discarded card's `testID` embeds its
 *       `staging_id` so the correlation contract with WS-00 holds.
 *
 * State pinned to three cloud-tool-ish commits + one discard so the
 * demo story "25 lbs in stock / row appended to Sheet / todo marked
 * done" all render.
 */
import React from "react";
import { afterEach, describe, expect, test } from "vitest";
import { cleanup, render } from "@testing-library/react";
import type {
  ToolCommittedPayload,
  ToolDiscardedPayload,
  ToolResultPayload,
  ToolStagedPayload,
  UtterancePayload,
} from "@cactus/api-types";
import { InCallScreen } from "../screens/incall/InCallScreen";
import { createMockDispatcher } from "@cactus/dispatcher/test-utils";

afterEach(cleanup);

// ---- Full salmon fixture (CP3) ----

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

const utterances: UtterancePayload[] = [
  U("self", "Hey Bob, I need salmon for tomorrow.", "2026-04-19T17:00:00Z", "2026-04-19T17:00:02.4Z"),
  U("peer", "How much do you need?", "2026-04-19T17:00:02.8Z", "2026-04-19T17:00:04.1Z"),
  U("self", "I need 15 pounds of salmon.", "2026-04-19T17:00:04.5Z", "2026-04-19T17:00:06.4Z"),
  U("peer", "Let me check inventory. We've got 25 pounds in stock.", "2026-04-19T17:00:06.8Z", "2026-04-19T17:00:09.9Z"),
  U("self", "Great, what's the price?", "2026-04-19T17:00:10.3Z", "2026-04-19T17:00:11.7Z"),
  U("peer", "Seven dollars a pound works for that volume.", "2026-04-19T17:00:12.1Z", "2026-04-19T17:00:14.3Z"),
  U("self", "OK, seven per pound works. Let's do 15 pounds.", "2026-04-19T17:00:14.7Z", "2026-04-19T17:00:17.5Z"),
  U("self", "Thanks Bob, I'll see you tomorrow.", "2026-04-19T17:00:17.9Z", "2026-04-19T17:00:19.9Z"),
];

// 4 staged: inventory(salmon), inventory(tuna) [discarded], log_purchase, update_todo.
const STAGE_INVENTORY = "5f96b73f1c88";
const STAGE_INVENTORY_TUNA = "5f96b73f1c11";
const STAGE_LOG = "a3f2b1c4d5e6";
const STAGE_TODO = "bf7225fd1233";

const staged: ToolStagedPayload[] = [
  {
    kind: "tool_staged",
    staging_id: STAGE_INVENTORY,
    tool: "check_local_inventory",
    args: { item: "salmon" },
    rationale: "user asked about salmon",
    tool_kind: "local",
  },
  {
    kind: "tool_staged",
    staging_id: STAGE_INVENTORY_TUNA,
    tool: "check_local_inventory",
    args: { item: "tuna" },
    rationale: "speech-recognition picked up tuna by mistake",
    tool_kind: "local",
  },
  {
    kind: "tool_staged",
    staging_id: STAGE_LOG,
    tool: "log_purchase_to_sheet",
    args: { item: "salmon", pounds: 15, price_per_lb: 7 },
    rationale: "user committed to 15 lbs at $7/lb",
    tool_kind: "cloud",
  },
  {
    kind: "tool_staged",
    staging_id: STAGE_TODO,
    tool: "update_local_todo",
    args: { item: "buy salmon", status: "done" },
    rationale: "close out the follow-up",
    tool_kind: "local",
  },
];

const result = (
  stagingId: string,
  summary: string,
  value: unknown = {},
): ToolResultPayload => ({
  kind: "tool_result",
  staging_id: stagingId,
  status: "ok",
  result: value,
  summary,
});

const committed: Array<ToolCommittedPayload & { result?: ToolResultPayload }> = [
  {
    kind: "tool_committed",
    staging_id: STAGE_INVENTORY,
    tool: "check_local_inventory",
    args: { item: "salmon" },
    result: result(STAGE_INVENTORY, "25 lbs in stock"),
  },
  {
    kind: "tool_committed",
    staging_id: STAGE_LOG,
    tool: "log_purchase_to_sheet",
    args: { item: "salmon", pounds: 15, price_per_lb: 7 },
    result: result(STAGE_LOG, "row appended to Sheet"),
  },
  {
    kind: "tool_committed",
    staging_id: STAGE_TODO,
    tool: "update_local_todo",
    args: { item: "buy salmon", status: "done" },
    result: result(STAGE_TODO, "todo marked done"),
  },
];

const discarded: ToolDiscardedPayload[] = [
  {
    kind: "tool_discarded",
    staging_id: STAGE_INVENTORY_TUNA,
    reason: "user corrected: salmon not tuna",
  },
];

describe("CP3 acceptance — committed cards lit + discarded faded", () => {
  test("(a) full transcript renders all 8 utterances", () => {
    const dispatcher = createMockDispatcher({ utterances, staged, committed, discarded });
    const { getByText } = render(
      <InCallScreen
        callId="call_salmon_demo"
        peerId="bob"
        peerDisplayName="Bob Salmon"
        dispatcher={dispatcher}
        onHangup={() => {}}
      />,
    );
    for (const u of utterances) {
      expect(getByText(u.text)).toBeInTheDocument();
    }
  });

  test("(b) 3 committed cards lit up with result summary text inline", () => {
    const dispatcher = createMockDispatcher({ utterances, staged, committed, discarded });
    const { getByTestId } = render(
      <InCallScreen
        callId="call_salmon_demo"
        peerId="bob"
        peerDisplayName="Bob Salmon"
        dispatcher={dispatcher}
        onHangup={() => {}}
      />,
    );
    const expectLit = (id: string, summary: string): void => {
      const card = getByTestId(`committed-card-${id}`);
      expect(card).toBeInTheDocument();
      const style = (card as HTMLElement).style;
      // committed is opacity 1 (either unset inline-"" or explicit "1")
      expect(style.opacity === "" || style.opacity === "1").toBe(true);
      const r = getByTestId(`result-${id}`);
      expect(r.textContent).toBe(summary);
    };
    expectLit(STAGE_INVENTORY, "25 lbs in stock");
    expectLit(STAGE_LOG, "row appended to Sheet");
    expectLit(STAGE_TODO, "todo marked done");
  });

  test("(c) 1 discarded card faded (opacity 0.25)", () => {
    const dispatcher = createMockDispatcher({ utterances, staged, committed, discarded });
    const { getByTestId } = render(
      <InCallScreen
        callId="call_salmon_demo"
        peerId="bob"
        peerDisplayName="Bob Salmon"
        dispatcher={dispatcher}
        onHangup={() => {}}
      />,
    );
    const card = getByTestId(`discarded-card-${STAGE_INVENTORY_TUNA}`);
    expect(card).toBeInTheDocument();
    expect((card as HTMLElement).style.opacity).toBe("0.25");
  });

  test("(d) every card's testID embeds its staging_id (correlation contract)", () => {
    const dispatcher = createMockDispatcher({ utterances, staged, committed, discarded });
    const { container } = render(
      <InCallScreen
        callId="call_salmon_demo"
        peerId="bob"
        peerDisplayName="Bob Salmon"
        dispatcher={dispatcher}
        onHangup={() => {}}
      />,
    );
    // Every rendered card node has a data-staging-id that appears in
    // the `data-testid` suffix.
    const cards = container.querySelectorAll(
      "[data-testid^='committed-card-'], [data-testid^='discarded-card-'], [data-testid^='staged-card-']",
    );
    expect(cards.length).toBe(4); // 3 committed + 1 discarded (no pure staged remaining)
    cards.forEach((node) => {
      const testid = node.getAttribute("data-testid") ?? "";
      const sid = node.getAttribute("data-staging-id") ?? "";
      expect(testid.endsWith(sid)).toBe(true);
    });
  });
});
