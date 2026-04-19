/**
 * R-17 In-call screen — header region.
 *
 * Pure component: peer display name + live `mm:ss` duration + hang-up
 * button. No data fetching, no router interaction — `peerDisplayName`
 * and `onHangup` come in as props so the unit tests pin every input
 * with literal values.
 *
 * The duration ticker is internal so the unit test for "01:05 after
 * 65s" can fake-timer-advance and re-render without rebuilding the
 * whole call screen.
 */

import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

export interface CallHeaderProps {
  peerDisplayName: string;
  /** Wall-clock ms when the call started. Defaults to `Date.now()` at mount. */
  callStartedAt?: number;
  onHangup: () => void;
  /** Optional secondary line (e.g., the call id, debug only). */
  subtitle?: string;
}

export function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
}

export function CallHeader(props: CallHeaderProps): JSX.Element {
  const { peerDisplayName, callStartedAt, onHangup, subtitle } = props;
  const [now, setNow] = useState(() => Date.now());
  const [startedAt] = useState(() => callStartedAt ?? Date.now());

  useEffect(() => {
    const h = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(h);
  }, []);

  const durationSec = Math.max(0, Math.floor((now - startedAt) / 1000));

  return (
    <View style={styles.header} testID="call-header">
      <View style={{ flex: 1 }}>
        <Text style={styles.peerName} testID="call-peer-name">
          {peerDisplayName}
        </Text>
        <Text style={styles.callMeta} testID="call-duration">
          {formatDuration(durationSec)}
          {subtitle ? ` · ${subtitle}` : ""}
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
  );
}

const styles = StyleSheet.create({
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
});
