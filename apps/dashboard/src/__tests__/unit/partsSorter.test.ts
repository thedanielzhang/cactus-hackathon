/**
 * WS-16 U-2 — parts[] sorter (R-21). Enforces `(ts, seq)` stable ordering.
 *
 * Load-bearing: this is the sort the call-detail page's DOM uses to
 * establish `data-part-index`. If WS-01's projection ever stops emitting
 * monotonic `seq`, this test is the canary.
 */
import { describe, expect, it } from "vitest";
import { sortParts, type Part } from "../../lib/parts";

function u(ts: string, seq: number, text = "x"): Part {
  return {
    kind: "utterance",
    ts,
    seq,
    payload: { speaker: "self", text, confirmed: true },
  };
}

describe("sortParts", () => {
  it("empty array returns empty", () => {
    expect(sortParts([])).toEqual([]);
  });

  it("single element is unchanged", () => {
    const one = u("2026-04-19T17:00:00Z", 1);
    expect(sortParts([one])).toEqual([one]);
  });

  it("sorts by ts ascending", () => {
    const a = u("2026-04-19T17:00:00.100Z", 1);
    const b = u("2026-04-19T17:00:00.200Z", 1);
    const c = u("2026-04-19T17:00:00.300Z", 1);
    expect(sortParts([c, a, b])).toEqual([a, b, c]);
  });

  it("same-ts events tiebreak by seq ascending", () => {
    const a = u("2026-04-19T17:00:00.100Z", 1);
    const b = u("2026-04-19T17:00:00.100Z", 2);
    const c = u("2026-04-19T17:00:00.100Z", 3);
    expect(sortParts([c, a, b])).toEqual([a, b, c]);
  });

  it("tool_staged before tool_committed when same ts, committed.seq > staged.seq", () => {
    const staged: Part = {
      kind: "tool_staged",
      ts: "2026-04-19T17:00:00.100Z",
      seq: 5,
      staging_id: "abc123def456",
      payload: { tool: "t", args: {}, reason: "r" },
    };
    const committed: Part = {
      kind: "tool_committed",
      ts: "2026-04-19T17:00:00.100Z",
      seq: 6,
      staging_id: "abc123def456",
      payload: { tool: "t", args: {}, result_summary: "s" },
    };
    const got = sortParts([committed, staged]);
    expect(got[0]).toBe(staged);
    expect(got[1]).toBe(committed);
  });

  it("does not mutate the input array", () => {
    const input = [
      u("2026-04-19T17:00:00.300Z", 1),
      u("2026-04-19T17:00:00.100Z", 1),
    ];
    const before = [...input];
    sortParts(input);
    expect(input).toEqual(before);
  });
});
