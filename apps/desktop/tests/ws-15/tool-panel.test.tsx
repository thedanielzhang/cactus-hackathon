/**
 * WS-15 §U-6 — ToolPanel.
 */
import { act, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { createMockDispatcher } from "@cactus/dispatcher/test-utils";
import type {
  ToolCommittedPayload,
  ToolDiscardedPayload,
  ToolResultPayload,
  ToolStagedPayload,
} from "@cactus/api-types";
import { ToolPanel, buildCards } from "../../src/components/tool-panel";

const STAGED_SALMON: ToolStagedPayload = {
  kind: "tool_staged",
  staging_id: "abc123def456",
  tool: "check_local_inventory",
  args: { item: "salmon" },
  rationale: "user asked about inventory",
  tool_kind: "local",
};

const COMMITTED_SALMON: ToolCommittedPayload = {
  kind: "tool_committed",
  staging_id: "abc123def456",
  tool: "check_local_inventory",
  args: { item: "salmon" },
};

const RESULT_SALMON: ToolResultPayload = {
  kind: "tool_result",
  staging_id: "abc123def456",
  status: "ok",
  result: { count: 25 },
  summary: "25 lbs in stock",
};

const DISCARDED_SALMON: ToolDiscardedPayload = {
  kind: "tool_discarded",
  staging_id: "abc123def456",
  reason: "contradicted later in turn 4",
};

describe("ToolPanel (U-6)", () => {
  it("renders empty state when no tool activity", () => {
    const mock = createMockDispatcher({});
    render(<ToolPanel dispatcher={mock} />);
    expect(screen.getByTestId("tool-panel-empty")).toBeInTheDocument();
  });

  it("renders a staged card with tool, args JSON, rationale, data-state", () => {
    const mock = createMockDispatcher({ staged: [STAGED_SALMON] });
    const { container } = render(<ToolPanel dispatcher={mock} />);
    const card = container.querySelector<HTMLElement>(
      '[data-testid="tool-card"]',
    );
    expect(card).not.toBeNull();
    expect(card!.getAttribute("data-state")).toBe("staged");
    expect(card!.getAttribute("data-staging-id")).toBe("abc123def456");
    expect(card!.getAttribute("data-tool")).toBe("check_local_inventory");
    expect(card!.getAttribute("data-tool-kind")).toBe("local");
    expect(card!.querySelector('[data-testid="tool-card-args"]')!.textContent).toBe(
      JSON.stringify({ item: "salmon" }),
    );
    expect(card!.querySelector('[data-testid="tool-card-rationale"]')!.textContent).toBe(
      "user asked about inventory",
    );
  });

  it("flips staged -> committed without duplicating cards (correlation)", () => {
    const mock = createMockDispatcher({ staged: [STAGED_SALMON] });
    const { container } = render(<ToolPanel dispatcher={mock} />);
    expect(
      container.querySelectorAll('[data-testid="tool-card"]').length,
    ).toBe(1);

    act(() => {
      mock.__setState({
        staged: [],
        committed: [{ ...COMMITTED_SALMON, result: RESULT_SALMON }],
      });
    });
    const cards = container.querySelectorAll<HTMLElement>(
      '[data-testid="tool-card"]',
    );
    expect(cards.length).toBe(1);
    expect(cards[0].getAttribute("data-state")).toBe("committed");
    expect(cards[0].getAttribute("data-staging-id")).toBe("abc123def456");
    expect(
      cards[0].querySelector('[data-testid="tool-result-summary"]')!.textContent,
    ).toBe("25 lbs in stock");
  });

  it("renders a discarded card with reason", () => {
    const mock = createMockDispatcher({ discarded: [DISCARDED_SALMON] });
    const { container } = render(<ToolPanel dispatcher={mock} />);
    const card = container.querySelector<HTMLElement>(
      '[data-testid="tool-card"]',
    );
    expect(card!.getAttribute("data-state")).toBe("discarded");
    expect(card!.textContent).toContain("contradicted later in turn 4");
  });

  it("buildCards de-dupes by staging_id with discarded > committed > staged", () => {
    const cards = buildCards({
      utterances: [],
      topic: null,
      staged: [STAGED_SALMON],
      committed: [{ ...COMMITTED_SALMON, result: RESULT_SALMON }],
      discarded: [DISCARDED_SALMON],
    });
    expect(cards.length).toBe(1);
    expect(cards[0].kind).toBe("discarded");
  });
});
