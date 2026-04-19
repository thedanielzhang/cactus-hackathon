/**
 * WS-15 §U-5 — TranscriptPane.
 */
import { act, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { createMockDispatcher } from "@cactus/dispatcher/test-utils";
import type { UtterancePayload } from "@cactus/api-types";
import { TranscriptPane } from "../../src/components/transcript-pane";

function makeUtterance(
  partial: Partial<UtterancePayload> & { ts_started: string },
): UtterancePayload {
  return {
    kind: "utterance",
    speaker: "self",
    text: "",
    confirmed: true,
    ts_started: partial.ts_started,
    ts_ended: partial.ts_ended ?? partial.ts_started,
    ...partial,
  } as UtterancePayload;
}

describe("TranscriptPane (U-5)", () => {
  it("renders empty placeholder when no utterances", () => {
    const mock = createMockDispatcher({});
    render(<TranscriptPane dispatcher={mock} />);
    expect(screen.getByTestId("transcript-empty")).toHaveTextContent(
      "(waiting for speech)",
    );
  });

  it("aligns self right and peer left, with speaker attribute", () => {
    const utterances: UtterancePayload[] = [
      makeUtterance({
        speaker: "self",
        text: "Hi Bob",
        ts_started: "2026-04-19T17:00:00Z",
        ts_ended: "2026-04-19T17:00:01Z",
      }),
      makeUtterance({
        speaker: "peer",
        text: "Hi Alice",
        ts_started: "2026-04-19T17:00:02Z",
        ts_ended: "2026-04-19T17:00:03Z",
      }),
    ];
    const mock = createMockDispatcher({ utterances });
    const { container } = render(<TranscriptPane dispatcher={mock} />);
    const rows = container.querySelectorAll<HTMLDivElement>(
      '[data-testid="transcript-row"]',
    );
    expect(rows.length).toBe(2);
    expect(rows[0].getAttribute("data-speaker")).toBe("self");
    expect(rows[0].getAttribute("data-align")).toBe("right");
    expect(rows[1].getAttribute("data-speaker")).toBe("peer");
    expect(rows[1].getAttribute("data-align")).toBe("left");
  });

  it("renders unconfirmed utterances with data-confirmed='false' and faded opacity", () => {
    const mock = createMockDispatcher({
      utterances: [
        makeUtterance({
          confirmed: false,
          text: "I need 15 pounds of",
          ts_started: "2026-04-19T17:00:00Z",
        }),
      ],
    });
    const { container } = render(<TranscriptPane dispatcher={mock} />);
    const row = container.querySelector<HTMLDivElement>(
      '[data-testid="transcript-row"]',
    );
    expect(row).not.toBeNull();
    expect(row!.getAttribute("data-confirmed")).toBe("false");
    expect(row!.style.opacity).toBe("0.5");
  });

  it("sorts utterances by ts_started even when fed reversed", () => {
    const utterances: UtterancePayload[] = [
      makeUtterance({ text: "C", ts_started: "2026-04-19T17:00:30Z" }),
      makeUtterance({ text: "B", ts_started: "2026-04-19T17:00:20Z" }),
      makeUtterance({ text: "A", ts_started: "2026-04-19T17:00:10Z" }),
    ];
    const mock = createMockDispatcher({ utterances });
    const { container } = render(<TranscriptPane dispatcher={mock} />);
    const rows = container.querySelectorAll<HTMLDivElement>(
      '[data-testid="transcript-row"]',
    );
    expect([...rows].map((r) => r.textContent)).toEqual([
      "self: A",
      "self: B",
      "self: C",
    ]);
  });

  it("re-renders when dispatcher publishes new utterances", () => {
    const mock = createMockDispatcher({});
    render(<TranscriptPane dispatcher={mock} />);
    expect(screen.getByTestId("transcript-empty")).toBeInTheDocument();
    act(() => {
      mock.__setState({
        utterances: [
          makeUtterance({
            text: "appended",
            ts_started: "2026-04-19T17:00:00Z",
          }),
        ],
      });
    });
    const row = screen.getByTestId("transcript-row");
    expect(within(row).getByText(/appended/)).toBeInTheDocument();
  });
});
