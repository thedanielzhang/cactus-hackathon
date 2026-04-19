/**
 * R-15 Contacts screen — WS-14 mocks-only scaffolding.
 *
 * Renders a FlatList from a hardcoded fixture array (WS-14
 * `src/lib/fixtures.ts`). Tap a row → start the call via
 * `useCallStore` + navigate to the in-call modal. The "Add contact"
 * button is present but inert in this pass.
 *
 * TODO(Phase 1.2):
 *   - Replace `devContacts` with `fetch("/users/:id/contacts")` against
 *     msw handlers (WS-04 `@cactus/api-types/msw/*`) then real REST.
 *   - Wire "Add contact" to a modal that POSTs `ContactCreate` to WS-04.
 *   - Pull current user id from auth context rather than hardcoded "alice".
 */

import { useRouter } from "expo-router";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import type { ContactOut } from "@cactus/api-types";
import { devContacts } from "../../src/lib/fixtures";
import { startCall } from "../../src/screens/useCallStore";

export default function ContactsScreen(): JSX.Element {
  const router = useRouter();

  const onPressContact = (contact: ContactOut): void => {
    // TODO(Phase 1.2): call id should come from POST /calls (WS-04) before
    // starting the pipeline. Phase 1.1 fabricates a placeholder id.
    const callId = `call-${contact.peer_id}-${Date.now()}`;
    startCall({ callId, peerId: contact.peer_id });
    router.push(`/call/${callId}?peer=${contact.peer_id}`);
  };

  const onPressAdd = (): void => {
    // TODO(Phase 1.2): open add-contact modal (see R-15 acceptance).
  };

  const renderItem = ({ item }: { item: ContactOut }): JSX.Element => (
    <Pressable
      style={styles.row}
      accessibilityRole="button"
      accessibilityLabel={`Call ${item.display_name}`}
      testID="contact-row"
      onPress={() => onPressContact(item)}
    >
      <Text style={styles.rowName}>{item.display_name}</Text>
      <Text style={styles.rowPeerId}>{item.peer_id}</Text>
    </Pressable>
  );

  return (
    <View style={styles.container}>
      <FlatList
        data={devContacts}
        keyExtractor={(c) => c.id}
        renderItem={renderItem}
        ListEmptyComponent={<Text style={styles.empty}>No contacts yet</Text>}
      />
      <Pressable
        style={styles.addBtn}
        accessibilityRole="button"
        accessibilityLabel="Add contact"
        testID="add-contact-button"
        onPress={onPressAdd}
      >
        <Text style={styles.addBtnText}>+ Add contact</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#fff" },
  row: {
    paddingVertical: 16,
    paddingHorizontal: 20,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#ddd",
  },
  rowName: { fontSize: 17, fontWeight: "500", color: "#111" },
  rowPeerId: { fontSize: 13, color: "#777", marginTop: 2 },
  empty: { textAlign: "center", marginTop: 40, color: "#888" },
  addBtn: {
    padding: 16,
    margin: 16,
    borderRadius: 10,
    backgroundColor: "#007AFF",
    alignItems: "center",
  },
  addBtnText: { color: "#fff", fontSize: 16, fontWeight: "600" },
});
