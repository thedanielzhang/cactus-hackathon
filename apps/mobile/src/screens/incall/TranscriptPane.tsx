/**
 * R-17 In-call screen — transcript pane.
 *
 * Pure component over `UtterancePayload[]`. Speaker-aligned bubbles
 * (right for `speaker:"self"`, left for `speaker:"peer"`) and a
 * `maintainVisibleContentPosition` FlatList prop so the user's scroll
 * position is preserved as new utterances arrive (the explicit R-17
 * UX note + `test_transcript_maintainVisibleContentPosition`).
 *
 * Sorted by `ts_started` ascending so the unit test
 * `test_transcript_renders_salmon_utterances_in_order` is deterministic
 * even if the dispatcher emits out of order.
 */

import { FlatList, StyleSheet, Text, View } from "react-native";
import type { UtterancePayload } from "@cactus/api-types";

export interface TranscriptPaneProps {
  utterances: readonly UtterancePayload[];
}

export function TranscriptPane(props: TranscriptPaneProps): JSX.Element {
  const sorted = props.utterances
    .slice()
    .sort((a, b) => (a.ts_started < b.ts_started ? -1 : a.ts_started > b.ts_started ? 1 : 0));

  return (
    <View style={styles.transcript} testID="transcript-region">
      <FlatList
        data={sorted}
        keyExtractor={(_u, i) => `u-${i}`}
        maintainVisibleContentPosition={{
          minIndexForVisible: 0,
          autoscrollToTopThreshold: 10,
        }}
        renderItem={({ item }: { item: UtterancePayload }) => (
          <View
            style={[
              styles.utterance,
              item.speaker === "self" ? styles.utteranceSelf : styles.utterancePeer,
            ]}
            testID={`utterance-row-${item.speaker}`}
          >
            <Text style={styles.utteranceText}>{item.text}</Text>
          </View>
        )}
        ListEmptyComponent={
          <Text style={styles.transcriptEmpty} testID="transcript-empty">
            Transcript will appear here...
          </Text>
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  transcript: { flex: 1, padding: 12 },
  transcriptEmpty: { color: "#666", textAlign: "center", marginTop: 40 },
  utterance: {
    padding: 10,
    marginVertical: 4,
    borderRadius: 12,
    maxWidth: "80%",
  },
  utteranceSelf: { alignSelf: "flex-end", backgroundColor: "#007AFF" },
  utterancePeer: { alignSelf: "flex-start", backgroundColor: "#2c2c2e" },
  utteranceText: { color: "#fff", fontSize: 15 },
});
