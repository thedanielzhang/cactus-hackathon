/**
 * Expo Router root layout (WS-14 mocks-only scaffolding).
 *
 * Mounts the (tabs) group and the `/call/[id]` full-screen modal.
 * The modal declares `gestureEnabled: false` per R-17 acceptance —
 * users must hang up explicitly, can't swipe the in-call screen away.
 *
 * TODO(Phase 1.2): wrap with audio-session + InCallManager providers
 * once WS-03 lands its hook; add React Query / dispatcher registry
 * provider once WS-09 exposes the per-callId registry.
 */

import { Stack } from "expo-router";

export default function RootLayout(): JSX.Element {
  return (
    <Stack>
      <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      <Stack.Screen
        name="call/[id]"
        options={{
          presentation: "fullScreenModal",
          headerShown: false,
          // R-17: no swipe-back during a call.
          gestureEnabled: false,
        }}
      />
    </Stack>
  );
}
