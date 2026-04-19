/**
 * R-17 In-call screen — WS-14 mocks-only scaffolding.
 *
 * Three stacked regions:
 *   1. Header: peer display_name + live call duration + hang-up button.
 *   2. Transcript pane: FlatList of `UtterancePayload`s, speaker-aligned,
 *      with `maintainVisibleContentPosition` to preserve scroll position
 *      as new utterances arrive (per R-17 UX note).
 *   3. Staged/committed/discarded panel: ScrollView of cards correlated
 *      by `staging_id` — staged = muted, committed = lit with result,
 *      discarded = faded.
 *
 * Data source: `@cactus/dispatcher/test-utils` `createMockDispatcher`
 * (WS-09 published mock — ON DISK). We build a dispatcher instance
 * pre-seeded with an empty state and poll via `useSyncExternalStore`
 * so that tests can later call `dispatcher.__setState(...)` and see the
 * UI update. Phase 1.2 swaps this for `useDispatcherState(callId)`.
 *
 * `useKeepAwake()` keeps the screen on throughout the call (R-17).
 *
 * TODO(Phase 1.2):
 *   - Swap `createMockDispatcher` seed for `useDispatcherState(callId)`
 *     once WS-09's per-callId registry is wired.
 *   - Swap `devPeerUser` for `fetch("/users/:peerId")` (WS-04).
 *   - Wire `createPeer(...)` from `@cactus/rtc` (WS-03) in Phase 1.2's
 *     call-controller — this screen stays a pure render of state.
 *   - `expo-keep-awake` needs to be added to package.json; the import
 *     is stubbed below with a TODO until lockfile is refreshed.
 */

import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { createMockDispatcher } from "@cactus/dispatcher/test-utils";
import type {
  DispatcherState,
  MockDispatcher,
} from "@cactus/dispatcher/test-utils";
import type {
  ToolCommittedPayload,
  ToolDiscardedPayload,
  ToolResultPayload,
  ToolStagedPayload,
  UtterancePayload,
} from "@cactus/api-types";
import { devPeerUser } from "../../src/lib/fixtures";
import { endCall } from "../../src/screens/useCallStore";

// TODO(Phase 1.2): replace the shim below with the real import once
// `expo-keep-awake` is added to apps/mobile/package.json + lockfile:
//   import { useKeepAwake } from "expo-keep-awake";
function useKeepAwake(): void {
  /* no-op stub until the dep lands */
}

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
}

/**
 * Subscribe to a `MockDispatcher` via `useSyncExternalStore`. This is the
 * mocks-only stand-in for Phase 1.2's `useDispatcherState(callId)`.
 */
function useMockDispatcherState(dispatcher: MockDispatcher): DispatcherState {
  return useSyncExternalStore(
    (listener) => dispatcher.subscribe(listener),
    () => dispatcher.getSnapshot(),
    () => dispatcher.getSnapshot(),
  );
}

export default function InCallScreen(): JSX.Element {
  useKeepAwake();
  const router = useRouter();
  const { id, peer } = useLocalSearchParams<{ id: string; peer?: string }>();
  const peerId = typeof peer === "string" ? peer : "unknown";
  const peerUser = devPeerUser(peerId);

  // One dispatcher per mounted in-call screen. Empty on mount; tests +
  // Phase 1.2 integration will push fixture state through `__setState`.
  const dispatcher = useMemo(() => createMockDispatcher({}), []);
  const state = useMockDispatcherState(dispatcher);

  // Duration ticker.
  const [now, setNow] = useState(() => Date.now());
  const [startedAt] = useState(() => Date.now());
  useEffect(() => {
    const h = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(h);
  }, []);
  const durationSec = Math.max(0, Math.floor((now - startedAt) / 1000));

  const onHangup = (): void => {
    endCall();
    // TODO(Phase 1.2): send `call_ended` envelope via WS-06 pipeline
    // before navigating away; teardown createPeer (WS-03).
    router.back();
  };

  // Correlate committed/discarded back to their staged entries by staging_id
  // so the panel can render a single card per invocation with the right
  // visual state.
  const cards = useMemo(
    () => correlateCards(state),
    [state.staged, state.committed, state.discarded],
  );

  return (
    <View style={styles.container}>
      {/* Region 1: Header */}
      <View style={styles.header} testID="call-header">
        <View style={{ flex: 1 }}>
          <Text style={styles.peerName}>{peerUser.display_name}</Text>
          <Text style={styles.callMeta}>
            {formatDuration(durationSec)} · {id}
          </Text>
        </View>
        <Pressable
          style={styles.hangupBtn}
          accessibilityRole="button"
          accessibilityLabel="Hang up"
          testID="hangup-button"
          onPress={onHangup}
        >
          <Text style={styles.hangupBtnText}>End</Text>
        </Pressable>
      </View>

      {/* Region 2: Transcript */}
      <View style={styles.transcript} testID="transcript-region">
        <FlatList
          data={state.utterances}
          keyExtractor={(_u, i) => `u-${i}`}
          maintainVisibleContentPosition={{
            minIndexForVisible: 0,
            autoscrollToTopThreshold: 10,
          }}
          renderItem={({ item }: { item: UtterancePayload }) => (
            <View
              style={[
                styles.utterance,
                item.speaker === "self"
                  ? styles.utteranceSelf
                  : styles.utterancePeer,
              ]}
              testID={`utterance-row-${item.speaker}`}
            >
              <Text style={styles.utteranceText}>{item.text}</Text>
            </View>
          )}
          ListEmptyComponent={
            <Text style={styles.transcriptEmpty}>
              Transcript will appear here...
            </Text>
          }
        />
      </View>

      {/* Region 3: Staged / committed / discarded panel */}
      <ScrollView
        style={styles.panel}
        horizontal
        testID="tool-panel"
        showsHorizontalScrollIndicator={false}
      >
        {cards.length === 0 ? (
          <Text style={styles.panelEmpty}>No tool activity yet</Text>
        ) : (
          cards.map((card) => (
            <View
              key={card.staging_id}
              style={[
                styles.card,
                card.variant === "staged" && styles.cardStaged,
                card.variant === "committed" && styles.cardCommitted,
                card.variant === "discarded" && styles.cardDiscarded,
              ]}
              testID={`${card.variant}-card`}
            >
              <Text style={styles.cardTool}>{card.tool}</Text>
              <Text style={styles.cardArgs} numberOfLines={2}>
                {JSON.stringify(card.args)}
              </Text>
              {card.resultSummary && (
                <Text style={styles.cardResult} numberOfLines={3}>
                  {card.resultSummary}
                </Text>
              )}
            </View>
          ))
        )}
      </ScrollView>
    </View>
  );
}

interface PanelCard {
  staging_id: string;
  tool: string;
  args: Record<string, unknown>;
  variant: "staged" | "committed" | "discarded";
  resultSummary: string | null;
}

function correlateCards(state: DispatcherState): PanelCard[] {
  const byId = new Map<string, PanelCard>();
  for (const s of state.staged as ToolStagedPayload[]) {
    byId.set(s.staging_id, {
      staging_id: s.staging_id,
      tool: s.tool,
      args: s.args,
      variant: "staged",
      resultSummary: null,
    });
  }
  for (const c of state.committed as Array<
    ToolCommittedPayload & { result?: ToolResultPayload }
  >) {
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
      });
    }
  }
  for (const d of state.discarded as ToolDiscardedPayload[]) {
    const existing = byId.get(d.staging_id);
    if (existing) existing.variant = "discarded";
    // If no matching staged entry exists we simply skip — a bare
    // tool_discarded with no staged counterpart is a protocol error
    // (caught by WS-09 contract tests, not rendered here).
  }
  return Array.from(byId.values());
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#111" },
  header: {
    flexDirection: "row",
    alignItems: "center",
    padding: 16,
    paddingTop: 60,
    backgroundColor: "#1c1c1e",
  },
  peerName: { color: "#fff", fontSize: 20, fontWeight: "600" },
  callMeta: { color: "#9a9a9e", fontSize: 13, marginTop: 2 },
  hangupBtn: {
    backgroundColor: "#ff3b30",
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 22,
  },
  hangupBtnText: { color: "#fff", fontWeight: "700", fontSize: 15 },
  transcript: { flex: 1, padding: 12 },
  transcriptEmpty: { color: "#666", textAlign: "center", marginTop: 40 },
  utterance: {
    padding: 10,
    marginVertical: 4,
    borderRadius: 12,
    maxWidth: "80%",
  },
  utteranceSelf: {
    alignSelf: "flex-end",
    backgroundColor: "#007AFF",
  },
  utterancePeer: {
    alignSelf: "flex-start",
    backgroundColor: "#2c2c2e",
  },
  utteranceText: { color: "#fff", fontSize: 15 },
  panel: {
    maxHeight: 140,
    backgroundColor: "#1c1c1e",
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: "#333",
  },
  panelEmpty: { color: "#666", padding: 20, fontSize: 13 },
  card: {
    width: 200,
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
  cardResult: { color: "#34c759", fontSize: 12, marginTop: 6 },
});
