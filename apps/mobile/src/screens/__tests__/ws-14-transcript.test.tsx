/**
 * WS-14 unit tests — R-17 Transcript pane slice.
 *
 * Pinned by `test-plan-design-ws-14.md` §Unit tests → transcript pane.
 * Exercise:
 *   - Empty state renders placeholder.
 *   - Utterances render in `ts_started` ascending order regardless of
 *     input order.
 *   - `speaker:"self"` rows carry `testID="utterance-row-self"`;
 *     `speaker:"peer"` rows carry `testID="utterance-row-peer"`.
 *   - `maintainVisibleContentPosition` prop is set on the FlatList
 *     (the shim surfaces it as `data-maintain-visible-content-position`).
 */
import React from "react";
import { afterEach, describe, expect, test } from "vitest";
import { cleanup, render } from "@testing-library/react";
import type { UtterancePayload } from "@cactus/api-types";
import { TranscriptPane } from "../incall/TranscriptPane";

afterEach(cleanup);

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

describe("TranscriptPane (R-17)", () => {
  test("empty state renders the placeholder", () => {
    const { getByTestId } = render(<TranscriptPane utterances={[]} />);
    expect(getByTestId("transcript-empty")).toBeInTheDocument();
  });

  test("renders every utterance text", () => {
    const u = [
      U("self", "Hey Bob, I need salmon", "2026-04-19T17:00:00Z", "2026-04-19T17:00:02Z"),
      U("peer", "How much?", "2026-04-19T17:00:03Z", "2026-04-19T17:00:04Z"),
      U("self", "15 pounds", "2026-04-19T17:00:05Z", "2026-04-19T17:00:06Z"),
    ];
    const { getByText } = render(<TranscriptPane utterances={u} />);
    for (const utt of u) {
      expect(getByText(utt.text)).toBeInTheDocument();
    }
  });

  test("renders self vs peer testIDs per row", () => {
    const u = [
      U("self", "A", "2026-04-19T17:00:00Z", "2026-04-19T17:00:01Z"),
      U("peer", "B", "2026-04-19T17:00:02Z", "2026-04-19T17:00:03Z"),
    ];
    const { queryAllByTestId } = render(<TranscriptPane utterances={u} />);
    expect(queryAllByTestId("utterance-row-self").length).toBe(1);
    expect(queryAllByTestId("utterance-row-peer").length).toBe(1);
  });

  test("sorts by ts_started ascending even when input is shuffled", () => {
    const u = [
      U("peer", "LATER", "2026-04-19T17:00:10Z", "2026-04-19T17:00:11Z"),
      U("self", "EARLIER", "2026-04-19T17:00:00Z", "2026-04-19T17:00:01Z"),
      U("peer", "MIDDLE", "2026-04-19T17:00:05Z", "2026-04-19T17:00:06Z"),
    ];
    const { container } = render(<TranscriptPane utterances={u} />);
    // Grab text nodes in DOM order and check order reflects ts_started
    const texts = Array.from(container.querySelectorAll("span"))
      .map((n) => n.textContent ?? "")
      .filter((t) => ["EARLIER", "MIDDLE", "LATER"].includes(t));
    expect(texts).toEqual(["EARLIER", "MIDDLE", "LATER"]);
  });

  test("FlatList has maintainVisibleContentPosition prop set", () => {
    const u = [U("self", "A", "2026-04-19T17:00:00Z", "2026-04-19T17:00:01Z")];
    const { getByTestId } = render(<TranscriptPane utterances={u} />);
    const region = getByTestId("transcript-region");
    const list = region.querySelector("[data-maintain-visible-content-position]");
    expect(list).toBeTruthy();
  });
});
