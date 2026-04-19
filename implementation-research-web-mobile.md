# Implementation research — Web / RN mobile

## Summary

This covers R-15 (Contacts), R-16 (Tools), R-17 (In-Call) for the iOS RN
client. Net recommendations:

- **Navigation:** Expo Router with a tab layout (`(tabs)/contacts`,
  `(tabs)/tools`) and a modal `presentation: 'modal'` Stack route for
  `in-call` and `add-contact`. Expo officially recommends Expo Router for
  new apps; it is a superset of React Navigation so we do not lose
  anything, and file-based routing removes setup boilerplate (~minutes not
  hours) for a 3-screen demo. See
  https://docs.expo.dev/router/introduction/ and
  https://docs.expo.dev/router/basics/common-navigation-patterns/.
- **State:** Zustand for transcript/staged-tools. ~30 events/min is
  trivially inside Zustand's selector+shallow comfort zone and is much
  simpler than Redux Toolkit. Jotai's atom-per-utterance model is overkill
  here and harder to serialize to the cloud event store. See
  https://github.com/pmndrs/zustand and
  https://awesomedevin.github.io/zustand-vue/en/docs/advanced/transiend-updates.
- **Keep-awake:** `expo-keep-awake` — one-line `useKeepAwake()` hook in
  the In-Call screen, works on iOS in managed Expo without ejecting. See
  https://docs.expo.dev/versions/latest/sdk/keep-awake/.
- **Audio session:** Configure `RTCAudioSessionConfiguration` in
  `AppDelegate` with `AVAudioSessionCategoryOptionDefaultToSpeaker |
  AllowBluetooth`, and additionally call `InCallManager.start({media:
  'video'})` on the JS side to force the speaker loud during the call
  (`media: 'video'` routes to speaker; `media: 'audio'` routes to
  earpiece). See
  https://react-native-webrtc.discourse.group/t/way-to-set-loud-speaker-for-webrtc/391
  and https://github.com/react-native-webrtc/react-native-incall-manager.
- **UI reference:** No great small-scope open-source RN VOIP reference.
  Jitsi's `@jitsi/react-native-sdk` hides the in-call UI inside a native
  `JitsiMeeting` component, so it is not a useful pattern source for our
  transcript+tools panel. Best direct reference is
  `react-native-incall-manager`'s own example plus building a custom
  layout with Flex.

## Per-requirement analysis

### R-15: Contacts screen

**Approach:**
- Use Expo Router file layout:
  - `app/(tabs)/_layout.tsx` — bottom tabs "Contacts" and "Tools".
  - `app/(tabs)/contacts.tsx` — the list screen.
  - `app/add-contact.tsx` as a sibling modal route, declared in the root
    Stack with `options={{ presentation: 'modal' }}`.
  - `app/call/[callId].tsx` also as a modal (or `fullScreenModal`)
    presentation so in-call slides up over Contacts and Contacts remains
    on the stack underneath (natural "back to contacts on hang up").
- Use `FlatList` with `keyExtractor={c => c.userId}`. Row displays only
  display name per R-15. Tap handler calls
  `router.push({ pathname: '/call/[callId]', params: { peerId,
  displayName } })` after requesting a new call from signaling.
- Add-contact form: a single modal screen with two `TextInput`s (name,
  peer user_id), submit posts to R-14's `/users/{id}/contacts` endpoint.
  Modal anchoring via `unstable_settings = { anchor: '(tabs)' }` to keep
  the tabs visible underneath per the Expo Router modals doc.
- State: a single Zustand store `useUserStore` holds the current user_id
  picked at launch; a `useContactsStore` or (better) TanStack Query
  wrapping the REST call keeps the contacts list fresh without manual
  reducer plumbing.

**External references:**
- Expo Router tabs docs — https://docs.expo.dev/router/advanced/tabs/
- Expo Router modals + `unstable_settings.anchor` —
  https://docs.expo.dev/router/advanced/modals/
- Common navigation patterns (stacks inside tabs) —
  https://docs.expo.dev/router/basics/common-navigation-patterns/
- Expo tutorial on navigation —
  https://docs.expo.dev/tutorial/add-navigation/
- Migration notes (shows every RN Nav concept has a 1:1 mapping) —
  https://docs.expo.dev/router/migrate/from-react-navigation/

**Gotchas:**
- In the existing `voice-agents-hack/sample/sample-app` the navigation
  may already be classic React Navigation. Expo Router is a *superset* of
  React Navigation so we can mix, but picking one and sticking to it is
  cleaner. If the sample is already using React Navigation, don't bother
  migrating — cost/benefit at hackathon scale is poor, and the core
  Tabs + Stack API is nearly identical.
- Add-contact modal on iOS: the sheet-style presentation leaves a gap
  at the bottom — wrap the form in `SafeAreaView` and set
  `keyboardShouldPersistTaps="handled"` on any enclosing ScrollView, and
  beware of the known bottom-safe-area issues
  (https://github.com/expo/router/issues/945).
- `router.push` vs `router.replace`: on hang-up from in-call, use
  `router.back()` to pop the modal, not `replace`, so the tab stack
  underneath is preserved.

**Open questions:**
- Do we want the "start a call" action on the contacts row (whole row
  tappable) vs a separate phone-icon button? Single tappable row is
  simpler; can revisit after first demo-dry-run feedback.

### R-16: Tools screen

**Approach:**
- Second tab `app/(tabs)/tools.tsx`. Pure read-only render.
- Fetch once on mount from `/users/{id}/tools` (R-14). Cache in the
  Zustand user store or a small TanStack Query.
- Row shape: `tool_name` (bold), badge for `kind` ("on-device" / "cloud"
  — use `react-native` `View` with background color to avoid pulling in
  a UI kit), muted `trigger_description` one-liner underneath.
- Footer text: "Manage in dashboard" + a Linking.openURL to the
  dashboard URL baked into the app config.
- No add/toggle controls — matches R-16 acceptance that toggling happens
  on the web.

**External references:**
- FlatList perf tips (use `React.memo` on row, stable `keyExtractor`,
  avoid inline functions) —
  https://github.com/filipemerker/flatlist-performance-tips
- React Native FlatList docs —
  https://reactnative.dev/docs/flatlist

**Gotchas:**
- Tools list is read at *call start* per R-11 acceptance, so if the user
  opens the Tools tab mid-call the displayed list must match what the
  agent is actually using. Simplest: have the call-start code snapshot
  the enabled tools into `useCallStore.tools` and have the Tools screen
  read from that store when a call is active, otherwise from the REST
  fetch. This keeps the screen accurate without inventing new plumbing.
- If the call has never started, the REST fetch can lag — show a
  skeleton, not a blank screen.

**Open questions:**
- Do we show disabled tools (greyed) or only enabled? R-16 says "enabled
  tools" — enabled only.
- Do trigger-override texts need markdown? Probably not for MVP. Plain
  text is fine.

### R-17: In-call screen

**Approach:**
- Route: `app/call/[callId].tsx`, declared in the root `_layout.tsx`
  Stack with `options={{ presentation: 'fullScreenModal',
  gestureEnabled: false, headerShown: false }}`. Disabling the swipe-down
  gesture prevents the user from accidentally dismissing the in-call
  screen mid-conversation.
- Layout (top to bottom, one `SafeAreaView` root, `flex: 1`):
  1. **Header** (`flex: 0`, ~64pt): peer display name, live duration
     counter (useEffect w/ setInterval, or a Zustand-driven tick), big
     red "Hang up" button right-aligned. Hang-up pattern follows the
     iOS system convention (bottom-right of the call area, circular red
     button) — a pattern used by every iOS VOIP app (FaceTime, WhatsApp,
     Signal). Some apps put the hang-up button as a bottom row of action
     buttons rather than in the header — for a demo with a busy middle
     area, header placement keeps it always visible and within thumb
     reach.
  2. **Transcript pane** (`flex: 1`): `FlatList` with `inverted` or with
     `maintainVisibleContentPosition={{ minIndexForVisible: 0 }}` so new
     utterances appended at the bottom do not cause the view to jump.
     Rows are speaker-labeled bubbles ("You" / peer name). Transcript
     state lives in a Zustand store, appended to by the STT event
     subscriber. Use `React.memo` on the row component and a selector
     on the store so appending one utterance does not rerender the
     whole list.
  3. **Tool notification panel** (`flex: 0`, max-height ~40% screen,
     scrollable if overflow): staged tools rendered muted/grey,
     committed tools "light up" (green check), discarded fade out.
     Implement with a second `FlatList` or a simple `ScrollView` — given
     the expected cardinality (low tens over a 2-minute call) a
     ScrollView is fine.
- State management — **Zustand**:
  - `useCallStore` with slices: `{ peer, startedAt, status,
    utterances: Utterance[], stagedTools: StagedTool[], committedTools,
    discardedTools, topic }`.
  - Mutators: `appendUtterance`, `stageTool`, `commitTool`,
    `discardTool`, `setTopic`, `endCall`.
  - Components subscribe via selectors:
    `const utterances = useCallStore(s => s.utterances)`. At ~30
    events/min (one every 2s) this is far below any Zustand perf
    ceiling; the concrete optimizations are (a) use selectors, (b) memo
    the row component, (c) store utterances in a flat array not nested
    objects.
  - For the duration counter, use `subscribe` (transient updates) rather
    than a full re-render — or just run a local `useState` inside the
    header.
- **Keep-awake:**
  - Install `expo-keep-awake` (`npx expo install expo-keep-awake`).
  - Inside the in-call screen component, call `useKeepAwake()` at the
    top of the function. The hook ties the wake-lock lifecycle to the
    screen mount/unmount, which is exactly what we want — leaving the
    in-call screen re-enables sleep.
  - No iOS-specific setup beyond the Expo install. Works on iOS in the
    managed workflow / Expo Go; does not require ejecting.
  - Optional: pass a unique tag (e.g. the callId) so concurrent wake
    locks from other features do not release ours prematurely.
- **Audio session config (WebRTC + speaker loud):**
  - Primary fix (native, survives across the whole call): in
    `ios/AppDelegate.m` (or `.swift`), before returning from
    `didFinishLaunchingWithOptions`, set:
    ```objc
    RTCAudioSessionConfiguration *cfg = [RTCAudioSessionConfiguration webRTCConfiguration];
    cfg.category = AVAudioSessionCategoryPlayAndRecord;
    cfg.mode = AVAudioSessionModeVoiceChat;
    cfg.categoryOptions = AVAudioSessionCategoryOptionDefaultToSpeaker
                        | AVAudioSessionCategoryOptionAllowBluetooth
                        | AVAudioSessionCategoryOptionAllowBluetoothA2DP;
    [RTCAudioSessionConfiguration setWebRTCConfiguration:cfg];
    ```
    This sets WebRTC's default so that when it activates its shared
    `RTCAudioSession` during a call, it already routes to the loud
    speaker.
  - JS-side supplementary fix: call
    `InCallManager.start({ media: 'video', auto: true })` when entering
    the in-call screen, and `InCallManager.stop()` on hang-up.
    Counter-intuitively, passing `media: 'video'` for an audio-only call
    is the documented way to force speaker routing + disable the
    proximity sensor (`'audio'` routes to earpiece and enables proximity,
    which would blank the screen when held near the ear — we explicitly
    do **not** want that because the user needs to *see* the tool panel).
  - Known gotcha: `InCallManager.setForceSpeakerphoneOn(true)` on iOS
    is documented as unreliable (iOS-only "auto mode" support). The
    native `DefaultToSpeaker` category option is the reliable path.
  - For CallKit integration (if we ever add it): forward
    `audioSessionDidActivate` / `audioSessionDidDeactivate` from
    `CXProviderDelegate` through to
    `RTCAudioSession.sharedInstance`. Not needed for CP1–CP3 since the
    hackathon is in-app signaling only.
- Because the speaker is forced on and proximity sensor is off, the
  screen stays visible even with the phone near the user's face — which
  is exactly the UX the PRD asks for ("read tool status without taking
  the phone away from their ear").

**External references:**
- `expo-keep-awake` docs —
  https://docs.expo.dev/versions/latest/sdk/keep-awake/
- `react-native-incall-manager` README —
  https://github.com/react-native-webrtc/react-native-incall-manager
- Setting iOS loud speaker via
  `RTCAudioSessionConfiguration.categoryOptions` —
  https://react-native-webrtc.discourse.group/t/way-to-set-loud-speaker-for-webrtc/391
- `react-native-webrtc` iOS install / audio session notes —
  https://github.com/react-native-webrtc/react-native-webrtc/blob/master/Documentation/iOSInstallation.md
- Known WebRTC audio session interference issue —
  https://github.com/react-native-webrtc/react-native-webrtc/issues/1438
- Zustand repo + selectors/subscribe —
  https://github.com/pmndrs/zustand
- Zustand transient updates —
  https://awesomedevin.github.io/zustand-vue/en/docs/advanced/transiend-updates
- FlatList perf tips —
  https://github.com/filipemerker/flatlist-performance-tips
- FlatList `maintainVisibleContentPosition` —
  https://reactnative.dev/docs/flatlist
- Jitsi RN SDK (for UI scale reference, not pattern) —
  https://jitsi.github.io/handbook/docs/dev-guide/dev-guide-react-native-sdk/
- Expo Router full-screen modal presentation —
  https://docs.expo.dev/router/advanced/stack/

**Gotchas:**
- `RTCAudioSessionConfiguration` was removed in `react-native-webrtc`
  ~111.0.6+. Verify the pinned version; if it's newer, the
  `RTCAudioSession.sharedInstance` imperative API is the replacement
  (set `.category` / `.categoryOptions` on it from JS or native).
- WebRTC aggressively manages the audio session on its own once the
  peer connection activates. Any audio-session setter called *before*
  WebRTC activates can get overridden. Safest: set your defaults in
  `AppDelegate` (pre-WebRTC-init), or hook into
  `RTCAudioSession.sharedInstance.add(delegate)` and re-assert the
  category in `audioSessionDidActivate`.
- Expo managed workflow caveat: `expo-keep-awake` works on managed;
  setting `RTCAudioSessionConfiguration` in `AppDelegate` requires
  prebuild / bare workflow (or a config plugin). Since we already pull
  in `react-native-webrtc` (which requires prebuild), this is fine — we
  are effectively on the bare side of the Expo spectrum.
- FlatList with `inverted` has known slowdowns on some devices
  (especially RTL locales); `maintainVisibleContentPosition` (iOS only)
  is the alternative and is more than enough for demo scale.
- Topic-label debug overlay: if implemented as an absolute-positioned
  View on top of the transcript, use `pointerEvents="none"` so it does
  not eat scroll gestures.
- Zustand store persistence during the call: do NOT persist the call
  store to AsyncStorage (it would flush on every utterance). Keep it
  in-memory only; persist the *appended-to-cloud* event log on the
  server side (R-12).

**Open questions:**
- Where does call duration come from — locally (React timer) or from the
  server `call_started` event? Server is authoritative and lets desktop
  and mobile agree, but a local timer is a single-line fallback if the
  server clock is not yet wired.
- Do we need CallKit for CP1? PRD marks it out of scope; I'd skip it.
- Do we need background audio (app backgrounded, call continues)? For
  the demo run probably not — but adding `audio` to
  `UIBackgroundModes` in `Info.plist` is a one-line insurance policy.

## Notes for tech lead

1. **Pick Expo Router up front.** The tabs+stack+modal story maps 1:1
   onto our three screens (`contacts`, `tools`, `call/[callId]`,
   `add-contact`). File-based routes mean less boilerplate to diff
   through during the demo crunch. If `sample-app` is already on classic
   React Navigation, keep it — no net value in migrating for 3 screens.

2. **Make Zustand the house style** for both RN and desktop (R-18).
   Single `useCallStore` with the same shape on both sides lets us share
   the dispatcher (R-06) and the selectors. Explicit recommendation
   *against* Jotai here — the agent loop produces a linear append-only
   event stream, which maps cleanly to `store.utterances.push(…)` but
   awkwardly to one-atom-per-utterance. Redux Toolkit is overbuilt.

3. **Audio session config is a pre-CP1 item**, not a polish pass. If
   the speaker is routed to the earpiece at CP1 the demo is silent
   unless the user pulls the phone away — we'd discover this on stage.
   Bake the `DefaultToSpeaker` config into `AppDelegate` and the
   `InCallManager.start({ media: 'video' })` into the in-call screen
   mount before declaring CP1 done. Verify on real device; the simulator
   audio-route behavior is not representative.

4. **Keep-awake is free.** `useKeepAwake()` at the top of the in-call
   screen component. Do NOT use `activateKeepAwakeAsync` imperatively —
   it's easy to forget the `deactivate` on unusual unmount paths
   (navigation cancelation, error boundary). The hook handles both.

5. **No great open-source RN VOIP UI to copy from.** Jitsi's RN SDK
   wraps its UI in a native component — not adaptable to our custom
   transcript+tools panel. Plan on building the layout from scratch
   with plain `View` / `FlatList` / `Pressable`, styled via inline
   StyleSheet. `react-native-incall-manager`'s example is a reasonable
   sanity check for audio + screen-wake wiring.

6. **Wire the in-call screen as a modal over the tabs.** Hang-up
   should `router.back()` so the user lands back on Contacts with the
   tabs intact. This avoids any custom navigation reset logic.

7. **Skip CallKit for MVP** per PRD out-of-scope. Re-evaluate only if
   the in-app "ringing" UX feels bad during dry runs — at which point
   `react-native-callkeep` is the on-ramp, but that adds non-trivial
   iOS entitlements work.

8. **One concrete risk to flag:** `RTCAudioSessionConfiguration` API
   instability across `react-native-webrtc` versions (removed in
   ~111.0.6+). Pin the version before anyone writes native config code;
   if the pinned version lacks that API, use
   `RTCAudioSession.sharedInstance` directly via the JS import
   `import { RTCAudioSession } from 'react-native-webrtc'` and set the
   category there.
