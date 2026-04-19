/**
 * R-21 call-history detail helpers — pure TS, no React, no network.
 *
 * Exposes the two load-bearing functions WS-16 tests assert against:
 *
 *   - `sortParts(parts)` — stable sort by `(ts, seq)`.
 *   - `correlateByStagingId(parts)` — group `tool_staged` with their
 *     matching `tool_committed` / `tool_discarded` / `tool_result` by
 *     `staging_id` (DEC-002 formula). Orphan committed/discarded/result
 *     parts surface in the `orphans` bucket — never silently dropped.
 *
 * These are the helpers the renderer and acceptance tests share. The
 * `data-staging-id` DOM attribute that the page renders comes from
 * `CorrelatedToolGroup.staging_id`, so any correlation regression
 * here is visible in the DOM and caught by the integration test.
 */

export type UtterancePart = {
  kind: "utterance";
  ts: string;
  seq: number;
  payload: {
    speaker: "self" | "peer";
    text: string;
    confirmed: boolean;
  };
};

export type TopicChangedPart = {
  kind: "topic_changed";
  ts: string;
  seq: number;
  payload: {
    topic_id: string;
    label: string;
  };
};

export type ToolStagedPart = {
  kind: "tool_staged";
  ts: string;
  seq: number;
  staging_id: string;
  payload: {
    tool: string;
    args: Record<string, unknown>;
    reason: string;
  };
};

export type ToolCommittedPart = {
  kind: "tool_committed";
  ts: string;
  seq: number;
  staging_id: string;
  payload: {
    tool: string;
    args: Record<string, unknown>;
    result_summary: string;
  };
};

export type ToolDiscardedPart = {
  kind: "tool_discarded";
  ts: string;
  seq: number;
  staging_id: string;
  payload: {
    tool: string;
    args: Record<string, unknown>;
    reason: string;
  };
};

export type ToolResultPart = {
  kind: "tool_result";
  ts: string;
  seq: number;
  staging_id: string;
  payload: {
    status: "ok" | "error";
    summary: string;
    result?: unknown;
  };
};

export type Part =
  | UtterancePart
  | TopicChangedPart
  | ToolStagedPart
  | ToolCommittedPart
  | ToolDiscardedPart
  | ToolResultPart;

// -----------------------------------------------------------------
// sortParts — stable `(ts, seq)` ordering. Stable in the sense that
// Array.prototype.sort is stable on V8 since 2018, AND we use seq as
// the explicit tie-breaker so timestamps colliding to the millisecond
// still resolve deterministically.
// -----------------------------------------------------------------

export function sortParts(parts: Part[]): Part[] {
  return [...parts].sort((a, b) => {
    if (a.ts === b.ts) return a.seq - b.seq;
    return a.ts < b.ts ? -1 : 1;
  });
}

// -----------------------------------------------------------------
// correlateByStagingId
// -----------------------------------------------------------------

export type CorrelatedToolGroup = {
  staging_id: string;
  staged: ToolStagedPart;
  committed?: ToolCommittedPart;
  discarded?: ToolDiscardedPart;
  result?: ToolResultPart;
};

export type Orphan =
  | { kind: "tool_committed"; part: ToolCommittedPart; reason: string }
  | { kind: "tool_discarded"; part: ToolDiscardedPart; reason: string }
  | { kind: "tool_result"; part: ToolResultPart; reason: string };

export type CorrelationResult = {
  groups: CorrelatedToolGroup[]; // ordered by first appearance of staged
  orphans: Orphan[];
};

/**
 * Groups tool_* parts by staging_id. Operates on the array as-given,
 * order independent (caller can sort first or not). For each
 * staging_id:
 *   - require exactly one `tool_staged` (dedup duplicates to the first)
 *   - attach matching `tool_committed`, `tool_discarded`, `tool_result`
 * Any committed/discarded/result without a matching staged part is
 * surfaced in `orphans` rather than silently dropped — that is the
 * canary if WS-09 dispatcher loses a staging_id.
 */
export function correlateByStagingId(parts: Part[]): CorrelationResult {
  const groups = new Map<string, CorrelatedToolGroup>();
  const orphans: Orphan[] = [];

  // First pass: collect staged parts (dedup duplicates, first wins).
  for (const p of parts) {
    if (p.kind !== "tool_staged") continue;
    if (groups.has(p.staging_id)) continue; // dedup
    groups.set(p.staging_id, { staging_id: p.staging_id, staged: p });
  }

  // Second pass: attach committed/discarded/result; emit orphans where
  // there is no matching staged.
  for (const p of parts) {
    if (
      p.kind !== "tool_committed" &&
      p.kind !== "tool_discarded" &&
      p.kind !== "tool_result"
    ) {
      continue;
    }
    const g = groups.get(p.staging_id);
    if (!g) {
      orphans.push({
        kind: p.kind,
        // Type narrowing is correct here — we filtered to exactly
        // these three kinds above.
        part: p as ToolCommittedPart & ToolDiscardedPart & ToolResultPart,
        reason: `no tool_staged with staging_id=${p.staging_id}`,
      });
      continue;
    }
    if (p.kind === "tool_committed") g.committed = p;
    else if (p.kind === "tool_discarded") g.discarded = p;
    else if (p.kind === "tool_result") g.result = p;
  }

  return { groups: Array.from(groups.values()), orphans };
}

// -----------------------------------------------------------------
// Decision label for `data-decision` DOM attribute.
// -----------------------------------------------------------------

export type Decision = "staged" | "committed" | "discarded";

export function decisionFor(group: CorrelatedToolGroup): Decision {
  if (group.committed) return "committed";
  if (group.discarded) return "discarded";
  return "staged";
}
