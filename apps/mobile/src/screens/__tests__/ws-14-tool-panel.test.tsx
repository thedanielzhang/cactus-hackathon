/**
 * WS-14 unit tests — R-17 Tool panel slice (staged/committed/discarded).
 *
 * Pinned by `test-plan-design-ws-14.md` §Unit tests → In-call
 * staged/committed/discarded panel. Uses `correlateCards` and the
 * rendered `ToolPanel` directly.
 *
 * Visual variants pinned:
 *   staged     → opacity 0.55 (muted)
 *   committed  → opacity 1, green border (lit), result summary inline
 *   discarded  → opacity 0.25 (faded)
 *
 * Correlation is by `staging_id` across the three arrays (DEC-002 /
 * WS-00 `staging_id` contract).
 */
import React from "react";
import { afterEach, describe, expect, test } from "vitest";
import { cleanup, render } from "@testing-library/react";
import type {
  ToolCommittedPayload,
  ToolDiscardedPayload,
  ToolResultPayload,
  ToolStagedPayload,
} from "@cactus/api-types";
import { ToolPanel, correlateCards } from "../incall/ToolPanel";

afterEach(cleanup);

const staged = (id: string, tool: string, args: object, kind: "local" | "cloud" = "local"): ToolStagedPayload => ({
  kind: "tool_staged",
  staging_id: id,
  tool,
  args: args as Record<string, unknown>,
  rationale: `why ${tool}`,
  tool_kind: kind,
});

const committed = (id: string, tool: string, args: object, resultSummary?: string): ToolCommittedPayload & { result?: ToolResultPayload } => {
  const base: ToolCommittedPayload = {
    kind: "tool_committed",
    staging_id: id,
    tool,
    args: args as Record<string, unknown>,
  };
  if (resultSummary !== undefined) {
    return {
      ...base,
      result: {
        kind: "tool_result",
        staging_id: id,
        status: "ok",
        result: { value: 42 },
        summary: resultSummary,
      },
    };
  }
  return base;
};

const discarded = (id: string, reason: string): ToolDiscardedPayload => ({
  kind: "tool_discarded",
  staging_id: id,
  reason,
});

describe("ToolPanel (R-17)", () => {
  test("empty state renders placeholder", () => {
    const { getByTestId } = render(
      <ToolPanel staged={[]} committed={[]} discarded={[]} />,
    );
    expect(getByTestId("tool-panel-empty")).toBeInTheDocument();
  });

  test("renders a staged card with muted opacity (0.55)", () => {
    const s = staged("a111b222c333", "check_local_inventory", { item: "salmon" });
    const { getByTestId } = render(
      <ToolPanel staged={[s]} committed={[]} discarded={[]} />,
    );
    const card = getByTestId("staged-card-a111b222c333");
    expect(card).toBeInTheDocument();
    // Shim translates RN style to inline CSS; opacity should be 0.55.
    const style = (card as HTMLElement).style;
    expect(style.opacity).toBe("0.55");
  });

  test("renders a committed card lit up with result summary inline", () => {
    const s = staged("b222c333d444", "check_local_inventory", { item: "salmon" });
    const c = committed("b222c333d444", "check_local_inventory", { item: "salmon" }, "25 lbs in stock");
    const { getByTestId } = render(
      <ToolPanel staged={[s]} committed={[c]} discarded={[]} />,
    );
    const card = getByTestId("committed-card-b222c333d444");
    expect(card).toBeInTheDocument();
    const style = (card as HTMLElement).style;
    // committed = opacity 1 (not muted, not faded)
    expect(style.opacity === "" || style.opacity === "1").toBe(true);
    // Result summary rendered inline
    const result = getByTestId("result-b222c333d444");
    expect(result.textContent).toBe("25 lbs in stock");
  });

  test("renders a discarded card faded (opacity 0.25)", () => {
    const s = staged("c333d444e555", "check_local_inventory", { item: "tuna" });
    const d = discarded("c333d444e555", "user corrected: salmon not tuna");
    const { getByTestId } = render(
      <ToolPanel staged={[s]} committed={[]} discarded={[d]} />,
    );
    const card = getByTestId("discarded-card-c333d444e555");
    expect(card).toBeInTheDocument();
    const style = (card as HTMLElement).style;
    expect(style.opacity).toBe("0.25");
  });

  test("correlates by staging_id: 2 staged + 1 commit (for one) + 1 discard (for the other)", () => {
    const s1 = staged("aaa1aaa1aaa1", "update_local_todo", { item: "buy salmon" });
    const s2 = staged("bbb2bbb2bbb2", "check_local_inventory", { item: "tuna" });
    const c1 = committed("aaa1aaa1aaa1", "update_local_todo", { item: "buy salmon" }, "todo marked done");
    const d2 = discarded("bbb2bbb2bbb2", "user meant salmon");

    const cards = correlateCards({ staged: [s1, s2], committed: [c1], discarded: [d2] });
    expect(cards.length).toBe(2);
    const byId = new Map(cards.map((c) => [c.staging_id, c]));
    expect(byId.get("aaa1aaa1aaa1")!.variant).toBe("committed");
    expect(byId.get("aaa1aaa1aaa1")!.resultSummary).toBe("todo marked done");
    expect(byId.get("bbb2bbb2bbb2")!.variant).toBe("discarded");
  });

  test("no auto-dismiss: cards stay after unchanged re-render (R-17 invariant)", () => {
    const s = staged("d444e555f666", "check_local_inventory", { item: "salmon" });
    const { getByTestId, rerender } = render(
      <ToolPanel staged={[s]} committed={[]} discarded={[]} />,
    );
    expect(getByTestId("staged-card-d444e555f666")).toBeInTheDocument();
    // Re-render with identical props; card must still be there.
    rerender(<ToolPanel staged={[s]} committed={[]} discarded={[]} />);
    expect(getByTestId("staged-card-d444e555f666")).toBeInTheDocument();
  });
});
