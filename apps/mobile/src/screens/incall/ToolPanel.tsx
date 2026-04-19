/**
 * R-17 In-call screen — staged/committed/discarded panel.
 *
 * Pure component. Correlates `staged`, `committed`, `discarded` arrays
 * by `staging_id` (single source of truth — DEC-001 + R-27 §workstreams):
 * one card per `staging_id`, visual variant tracks the latest event
 * applied to that id.
 *
 *   staged    → muted (opacity 0.55)
 *   committed → lit (opacity 1, green border, result summary inline)
 *   discarded → faded (opacity 0.25)
 *
 * `testID` on each card embeds the `staging_id` so the
 * `test_panel_correlates_by_staging_id` assertion + the I-3 acceptance
 * check (`getByTestId("committed-card-a3f2b1c4d5e6")`) can both target
 * the right card without DOM walking.
 *
 * Visible throughout the call — no auto-dismiss, no flash. The R-17
 * acceptance line "Visible throughout the call, no flash, no
 * auto-dismiss" is the explicit invariant.
 */

import { ScrollView, StyleSheet, Text, View } from "react-native";
import type {
  ToolCommittedPayload,
  ToolDiscardedPayload,
  ToolResultPayload,
  ToolStagedPayload,
} from "@cactus/api-types";

export interface ToolPanelProps {
  staged: readonly ToolStagedPayload[];
  committed: ReadonlyArray<ToolCommittedPayload & { result?: ToolResultPayload }>;
  discarded: readonly ToolDiscardedPayload[];
}

export interface PanelCard {
  staging_id: string;
  tool: string;
  args: Record<string, unknown>;
  variant: "staged" | "committed" | "discarded";
  resultSummary: string | null;
  rationale: string | null;
}

export function correlateCards(props: ToolPanelProps): PanelCard[] {
  const byId = new Map<string, PanelCard>();
  for (const s of props.staged) {
    byId.set(s.staging_id, {
      staging_id: s.staging_id,
      tool: s.tool,
      args: s.args,
      variant: "staged",
      resultSummary: null,
      rationale: s.rationale ?? null,
    });
  }
  for (const c of props.committed) {
    const existing = byId.get(c.staging_id);
    const resultSummary = c.result?.summary ?? null;
    if (existing) {
      existing.variant = "committed";
      existing.resultSummary = resultSummary;
      existing.tool = c.tool;
      existing.args = c.args;
    } else {
      byId.set(c.staging_id, {
        staging_id: c.staging_id,
        tool: c.tool,
        args: c.args,
        variant: "committed",
        resultSummary,
        rationale: null,
      });
    }
  }
  for (const d of props.discarded) {
    const existing = byId.get(d.staging_id);
    if (existing) existing.variant = "discarded";
    // Bare discarded with no staged counterpart is a protocol error
    // (caught by WS-09 contract tests, not rendered here).
  }
  return Array.from(byId.values());
}

export function ToolPanel(props: ToolPanelProps): JSX.Element {
  const cards = correlateCards(props);
  return (
    <ScrollView
      style={styles.panel}
      horizontal
      testID="tool-panel"
      showsHorizontalScrollIndicator={false}
    >
      {cards.length === 0 ? (
        <Text style={styles.panelEmpty} testID="tool-panel-empty">
          No tool activity yet
        </Text>
      ) : (
        cards.map((card) => <Card key={card.staging_id} card={card} />)
      )}
    </ScrollView>
  );
}

interface CardProps {
  card: PanelCard;
}

function Card(props: CardProps): JSX.Element {
  const { card } = props;
  const variantStyle =
    card.variant === "staged"
      ? styles.cardStaged
      : card.variant === "committed"
        ? styles.cardCommitted
        : styles.cardDiscarded;
  return (
    <View
      style={[styles.card, variantStyle]}
      testID={`${card.variant}-card-${card.staging_id}`}
      data-staging-id={card.staging_id}
      data-variant={card.variant}
    >
      <Text style={styles.cardTool}>{card.tool}</Text>
      <Text style={styles.cardArgs} numberOfLines={2}>
        {`${card.tool}(${JSON.stringify(card.args)})`}
      </Text>
      {card.rationale && card.variant === "staged" && (
        <Text style={styles.cardRationale} numberOfLines={3}>
          {card.rationale}
        </Text>
      )}
      {card.resultSummary && (
        <Text style={styles.cardResult} numberOfLines={3} testID={`result-${card.staging_id}`}>
          {card.resultSummary}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    maxHeight: 160,
    backgroundColor: "#1c1c1e",
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: "#333",
  },
  panelEmpty: { color: "#666", padding: 20, fontSize: 13 },
  card: {
    width: 220,
    margin: 10,
    padding: 12,
    borderRadius: 10,
    backgroundColor: "#2c2c2e",
  },
  cardStaged: { opacity: 0.55 },
  cardCommitted: { opacity: 1, borderWidth: 1, borderColor: "#34c759" },
  cardDiscarded: { opacity: 0.25 },
  cardTool: { color: "#fff", fontWeight: "600", fontSize: 14 },
  cardArgs: { color: "#9a9a9e", fontSize: 11, marginTop: 4 },
  cardRationale: { color: "#aaa", fontSize: 11, marginTop: 4, fontStyle: "italic" },
  cardResult: { color: "#34c759", fontSize: 12, marginTop: 6 },
});
