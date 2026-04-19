"use client";

/**
 * `<ToolPanel>` — renders dispatcher staged / committed / discarded
 * cards (WS-15, R-18). Per DEC-001 the card UI is keyed off
 * `payload.tool_kind` (NOT `kind`, which is the envelope discriminator).
 *
 * Test-plan §U-6 anchors:
 *   - Staged card: `data-state="staged"`, JSON args, rationale.
 *   - Committed card: `data-state="committed"`; same `data-staging-id`
 *     as the staged card (correlation requirement).
 *   - Result inline: `data-testid="tool-result-summary"`.
 *   - Discarded card: `data-state="discarded"` + reason text.
 *   - No duplicate cards on staged->committed transition.
 */

import { useEffect, useState } from "react";
import type { DispatcherState } from "@cactus/dispatcher";
import type {
  ToolCommittedPayload,
  ToolDiscardedPayload,
  ToolResultPayload,
  ToolStagedPayload,
} from "@cactus/api-types";

export interface ToolPanelProps {
  dispatcher: {
    getSnapshot(): DispatcherState;
    subscribe(listener: () => void): () => void;
  };
}

type CardModel =
  | {
      kind: "staged";
      stagingId: string;
      tool: string;
      toolKind: "local" | "cloud";
      args: Record<string, unknown>;
      rationale: string;
    }
  | {
      kind: "committed";
      stagingId: string;
      tool: string;
      args: Record<string, unknown>;
      result?: ToolResultPayload;
    }
  | {
      kind: "discarded";
      stagingId: string;
      reason: string;
    };

/**
 * Merge staged/committed/discarded into a single card list keyed by
 * `staging_id`. Committed wins over staged; discarded wins over both.
 * Guarantees at most one card per `staging_id` so the U-6 "no
 * duplicate cards" assertion holds.
 */
export function buildCards(state: DispatcherState): CardModel[] {
  const byId = new Map<string, CardModel>();
  for (const s of state.staged as ToolStagedPayload[]) {
    byId.set(s.staging_id, {
      kind: "staged",
      stagingId: s.staging_id,
      tool: s.tool,
      toolKind: s.tool_kind,
      args: s.args,
      rationale: s.rationale,
    });
  }
  for (const c of state.committed as Array<
    ToolCommittedPayload & { result?: ToolResultPayload }
  >) {
    byId.set(c.staging_id, {
      kind: "committed",
      stagingId: c.staging_id,
      tool: c.tool,
      args: c.args,
      result: c.result,
    });
  }
  for (const d of state.discarded as ToolDiscardedPayload[]) {
    byId.set(d.staging_id, {
      kind: "discarded",
      stagingId: d.staging_id,
      reason: d.reason,
    });
  }
  return Array.from(byId.values());
}

export function ToolPanel({ dispatcher }: ToolPanelProps): JSX.Element {
  const [, setTick] = useState(0);
  useEffect(() => {
    return dispatcher.subscribe(() => setTick((n) => n + 1));
  }, [dispatcher]);

  const snapshot = dispatcher.getSnapshot();
  const cards = buildCards(snapshot);

  return (
    <aside
      data-testid="tool-panel"
      style={{
        borderTop: "1px solid #eee",
        padding: 16,
        maxHeight: "40%",
        overflow: "auto",
      }}
    >
      <h2 style={{ fontSize: 14, color: "#888", margin: "0 0 8px" }}>Tools</h2>
      {cards.length === 0 ? (
        <p data-testid="tool-panel-empty" style={{ color: "#aaa" }}>
          (no tool activity)
        </p>
      ) : (
        cards.map((c) => <ToolCard key={c.stagingId} card={c} />)
      )}
    </aside>
  );
}

function ToolCard({ card }: { card: CardModel }): JSX.Element {
  return (
    <div
      data-testid="tool-card"
      data-state={card.kind}
      data-staging-id={card.stagingId}
      data-tool={card.kind === "discarded" ? undefined : card.tool}
      data-tool-kind={card.kind === "staged" ? card.toolKind : undefined}
      style={{
        border: "1px solid #ccc",
        borderRadius: 4,
        padding: 8,
        margin: "6px 0",
        fontSize: 13,
      }}
    >
      <div>
        <strong>{card.kind === "discarded" ? "(discarded)" : card.tool}</strong>{" "}
        <span style={{ color: "#888" }}>[{card.kind}]</span>
      </div>
      {card.kind !== "discarded" && card.args !== undefined ? (
        <pre
          data-testid="tool-card-args"
          style={{
            background: "#f6f6f6",
            padding: 4,
            margin: "4px 0",
            fontSize: 12,
          }}
        >
          {JSON.stringify(card.args)}
        </pre>
      ) : null}
      {card.kind === "staged" ? (
        <div data-testid="tool-card-rationale" style={{ color: "#555" }}>
          {card.rationale}
        </div>
      ) : null}
      {card.kind === "committed" && card.result?.summary ? (
        <div data-testid="tool-result-summary" style={{ color: "#2e7d32" }}>
          {card.result.summary}
        </div>
      ) : null}
      {card.kind === "discarded" ? (
        <div style={{ color: "#c62828" }}>discarded: {card.reason}</div>
      ) : null}
    </div>
  );
}

export default ToolPanel;
