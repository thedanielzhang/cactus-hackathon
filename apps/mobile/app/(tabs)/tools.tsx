/**
 * R-16 Tools screen — WS-14 mocks-only scaffolding.
 *
 * Read-only FlatList of the six-tool fixture. Each row shows:
 * name, kind badge ("on-device" | "cloud"), and trigger description.
 * A "Manage in dashboard" footer note clarifies toggling happens on
 * the web (per R-16 spec).
 *
 * TODO(Phase 1.2):
 *   - Replace `devToolCatalog` with `fetch("/users/:id/tools")` against
 *     WS-13's merged-view endpoint.
 *   - Import `ToolCatalogEntry` from `@cactus/api-types` once WS-13
 *     publishes it (currently a local `ToolCatalogEntryLike` type).
 */

import { FlatList, StyleSheet, Text, View } from "react-native";
import {
  devToolCatalog,
  type ToolCatalogEntryLike,
} from "../../src/lib/fixtures";

export default function ToolsScreen(): JSX.Element {
  const renderItem = ({
    item,
  }: {
    item: ToolCatalogEntryLike;
  }): JSX.Element => (
    <View style={styles.row} testID="tool-row">
      <View style={styles.rowHeader}>
        <Text style={styles.name}>{item.name}</Text>
        <Text
          style={[
            styles.kindBadge,
            item.kind === "local" ? styles.kindLocal : styles.kindCloud,
          ]}
        >
          {item.kind === "local" ? "on-device" : "cloud"}
        </Text>
      </View>
      <Text style={styles.description}>{item.description}</Text>
      {!item.enabled && <Text style={styles.disabled}>disabled</Text>}
    </View>
  );

  return (
    <View style={styles.container}>
      <FlatList
        data={devToolCatalog}
        keyExtractor={(t) => t.name}
        renderItem={renderItem}
        ListEmptyComponent={
          <Text style={styles.empty}>No tools enabled</Text>
        }
        ListFooterComponent={
          <Text style={styles.footer}>Manage in dashboard</Text>
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#fff" },
  row: {
    paddingVertical: 14,
    paddingHorizontal: 20,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#ddd",
  },
  rowHeader: { flexDirection: "row", alignItems: "center", marginBottom: 4 },
  name: { fontSize: 16, fontWeight: "600", color: "#111", flex: 1 },
  kindBadge: {
    fontSize: 11,
    fontWeight: "600",
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 10,
    overflow: "hidden",
  },
  kindLocal: { backgroundColor: "#E3F2FD", color: "#0D47A1" },
  kindCloud: { backgroundColor: "#F3E5F5", color: "#4A148C" },
  description: { fontSize: 13, color: "#444", lineHeight: 18 },
  disabled: { fontSize: 11, color: "#999", marginTop: 4, fontStyle: "italic" },
  empty: { textAlign: "center", marginTop: 40, color: "#888" },
  footer: {
    textAlign: "center",
    color: "#888",
    fontSize: 12,
    padding: 20,
    fontStyle: "italic",
  },
});
