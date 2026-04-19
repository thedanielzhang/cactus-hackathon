/**
 * Tab navigator shell (WS-14 mocks-only).
 *
 * Two tabs: Contacts (R-15) + Tools (R-16). The in-call screen
 * lives outside the tab group as a full-screen modal.
 */

import { Tabs } from "expo-router";

export default function TabsLayout(): JSX.Element {
  return (
    <Tabs>
      <Tabs.Screen name="contacts" options={{ title: "Contacts" }} />
      <Tabs.Screen name="tools" options={{ title: "Tools" }} />
    </Tabs>
  );
}
