/**
 * WS-16 U-3 — correlateByStagingId (R-21).
 *
 * The single most demo-critical piece of WS-16 logic per
 * test-plan-design-ws-16.md. Stages → committed / discarded / result
 * via staging_id; orphans surface rather than silently dropping.
 */
import { describe, expect, it } from "vitest";
import {
  correlateByStagingId,
  decisionFor,
  type Part,
  type ToolCommittedPart,
  type ToolDiscardedPart,
  type ToolResultPart,
  type ToolStagedPart,
} from "../../lib/parts";

function staged(staging_id: string, seq: number): ToolStagedPart {
  return {
    kind: "tool_staged",
    ts: "2026-04-19T17:00:00.100Z",
    seq,
    staging_id,
    payload: { tool: "check_local_inventory", args: {}, reason: "r" },
  };
}
function committed(staging_id: string, seq: number): ToolCommittedPart {
  return {
    kind: "tool_committed",
    ts: "2026-04-19T17:00:00.200Z",
    seq,
    staging_id,
    payload: { tool: "check_local_inventory", args: {}, result_summary: "ok" },
  };
}
function discarded(staging_id: string, seq: number): ToolDiscardedPart {
  return {
    kind: "tool_discarded",
    ts: "2026-04-19T17:00:00.300Z",
    seq,
    staging_id,
    payload: { tool: "check_local_inventory", args: {}, reason: "discard" },
  };
}
function result(staging_id: string, seq: number): ToolResultPart {
  return {
    kind: "tool_result",
    ts: "2026-04-19T17:00:00.400Z",
    seq,
    staging_id,
    payload: { status: "ok", summary: "done" },
  };
}

describe("correlateByStagingId", () => {
  it("groups staged with committed and result", () => {
    const parts: Part[] = [
      staged("aaa111aaa111", 1),
      staged("bbb222bbb222", 2),
      staged("ccc333ccc333", 3),
      committed("aaa111aaa111", 4),
      committed("bbb222bbb222", 5),
      discarded("ccc333ccc333", 6),
      result("aaa111aaa111", 7),
    ];
    const { groups, orphans } = correlateByStagingId(parts);
    expect(orphans).toEqual([]);
    expect(groups).toHaveLength(3);

    const byId = Object.fromEntries(groups.map((g) => [g.staging_id, g]));
    expect(byId["aaa111aaa111"].committed).toBeDefined();
    expect(byId["aaa111aaa111"].result).toBeDefined();
    expect(byId["aaa111aaa111"].discarded).toBeUndefined();

    expect(byId["bbb222bbb222"].committed).toBeDefined();
    expect(byId["bbb222bbb222"].result).toBeUndefined();

    expect(byId["ccc333ccc333"].discarded).toBeDefined();
    expect(byId["ccc333ccc333"].committed).toBeUndefined();
  });

  it("surfaces orphan committed with no prior staged in the orphans bucket", () => {
    const parts: Part[] = [committed("orphan0xx000", 1)];
    const { groups, orphans } = correlateByStagingId(parts);
    expect(groups).toEqual([]);
    expect(orphans).toHaveLength(1);
    expect(orphans[0].kind).toBe("tool_committed");
    expect(orphans[0].reason).toMatch(/orphan0xx000/);
  });

  it("dedups duplicate tool_staged with same staging_id (first wins)", () => {
    const first = staged("dup1dup1dup1", 1);
    const second = staged("dup1dup1dup1", 2);
    const parts: Part[] = [first, second];
    const { groups, orphans } = correlateByStagingId(parts);
    expect(orphans).toEqual([]);
    expect(groups).toHaveLength(1);
    expect(groups[0].staged).toBe(first);
    expect(groups[0].staged.seq).toBe(1);
  });

  it("works regardless of input order (result-before-committed)", () => {
    const parts: Part[] = [
      result("xyz999xyz999", 10),
      committed("xyz999xyz999", 9),
      staged("xyz999xyz999", 5),
    ];
    const { groups, orphans } = correlateByStagingId(parts);
    expect(orphans).toEqual([]);
    expect(groups).toHaveLength(1);
    expect(groups[0].committed).toBeDefined();
    expect(groups[0].result).toBeDefined();
  });
});

describe("decisionFor", () => {
  it("returns committed when committed present", () => {
    expect(
      decisionFor({
        staging_id: "a",
        staged: staged("a", 1),
        committed: committed("a", 2),
      }),
    ).toBe("committed");
  });
  it("returns discarded when discarded present and no committed", () => {
    expect(
      decisionFor({
        staging_id: "a",
        staged: staged("a", 1),
        discarded: discarded("a", 2),
      }),
    ).toBe("discarded");
  });
  it("returns staged when only staged present", () => {
    expect(
      decisionFor({
        staging_id: "a",
        staged: staged("a", 1),
      }),
    ).toBe("staged");
  });
});
