# Phase 2 plan — calendar tool, phone-call UI, Gemma 4 audio, multi-device calling, peer audio

**Goal:** complete the iPhone demo by (G) wiring one end-to-end tool call (calendar), (H) restyling the in-call screen to look like a real phone call, (I) collapsing the STT→LM pipeline into a single Gemma 4 multimodal call, (J) giving each running app instance a persistent identity so two phones can actually call each other, and (K) wiring real peer-to-peer audio over WebRTC so each phone hears the other person speak.

**Working dir:** `voice-agents-hack/sample/sample-app/` (`$SA`).
**Source dir for graftable code:** `apps/mobile/` (`$AM`), `packages/{api-types,dispatcher,local-tools}/` (`$PKGS`).
**Demo device:** user's iPhone via `cd $SA && npm run ios`.
**Phase 1 (graft) status:** done — `GRAFT-PROGRESS.md` and DEC-042..046 cover the baseline. This plan extends that.

**Latency assumption:** Gemma 4 audio inference is acceptable on the demo iPhone — no STT fallback path needed inside Phase I.

**Hard requirement:** Phase I (Gemma 4 audio) is load-bearing for the demo, not a nice-to-have. There is NO Moonshine/CactusSTT fallback in the shipped path. The CactusSTT construction path is removed entirely; reverting would mean reverting this commit, not flipping a runtime flag. The downstream contracts (`UtterancePayload`, `ToolStagedPayload` envelopes) are unchanged — only the producer differs.

---

## Phase G — Calendar tool, end-to-end (~45 min, the demo moment)

The on-device Gemma proposes `create_calendar_event(...)` when the user makes an appointment in conversation; the proposed call shows up in the tool panel; on commit, an event lands in the iOS Calendar.

### G.1 — Add `expo-calendar` native dep

- `cd $SA && npx expo install expo-calendar`
- In `app.json`, extend `ios.infoPlist`:
  ```json
  "NSCalendarsUsageDescription": "Add events to your calendar when the assistant detects appointments in conversation.",
  "NSCalendarsFullAccessUsageDescription": "Add events to your calendar when the assistant detects appointments in conversation."
  ```
- `cd $SA && npx expo prebuild -p ios` (no `--clean` — we want to preserve existing native config; expo prebuild is idempotent and only patches the diff). Then `cd ios && pod install`.

### G.2 — Implement the tool inside the vendored registry

Edit `$SA/src/vendored/local-tools/tools.ts`:

- Add a new entry to `localTools` keyed `create_calendar_event`.
- Args shape (matches the Zod schema in step G.3):
  ```ts
  { title: string; start_iso: string; end_iso?: string; location?: string; notes?: string }
  ```
- `execute(ctx, args)`:
  1. Lazy-require `expo-calendar` to keep the registry RN-runtime-free (mirrors the pattern in `apps/mobile/src/tools/store.ts:loadExpoFs`).
  2. Request `Calendar.requestCalendarPermissionsAsync()` once; cache the granted state on `ctx.store` under key `calendar_permission`.
  3. If permission denied, return `{kind:"tool_result", staging_id, status:"error", result:{code:"permission_denied"}, summary: "Calendar access denied"}`.
  4. Resolve a writable calendar: `Calendar.getDefaultCalendarAsync()` on iOS; fall back to the first calendar with `allowsModifications`.
  5. Call `Calendar.createEventAsync(calendarId, { title, startDate: new Date(start_iso), endDate: new Date(end_iso ?? +start_iso + 30*60_000), location, notes })`.
  6. Return `{kind:"tool_result", staging_id, status:"ok", result:{event_id}, summary: \`Added "${title}" at ${start_iso}\`}`.
- Defensive: wrap the whole body in the existing `LocalToolExecutor` try/catch — tool throws become `status:"error", result.code:"execute_threw"` envelopes.

### G.3 — Add the Zod manifest entry

Edit `$SA/src/vendored/local-tools/manifest.ts`:

```ts
export const CreateCalendarEventArgs = z.object({
  title: z.string().min(1),
  start_iso: z.string().datetime(),
  end_iso: z.string().datetime().optional(),
  location: z.string().optional(),
  notes: z.string().optional(),
});
```

Append to `localToolsManifest`:
```ts
{
  name: "create_calendar_event",
  description:
    "Call when the user commits to a specific event at a specific time " +
    "(meeting, appointment, lunch, call). Required: title and start_iso. " +
    "If the user gives a duration, set end_iso = start_iso + duration; " +
    "otherwise omit end_iso.",
  args_schema: CreateCalendarEventArgs,
}
```

### G.4 — Enable + extend the catalog used by the agent tick

- Edit `$SA/src/lib/fixtures.ts`: flip `create_calendar_event.enabled` to `true` and change `kind` to `"local"` (it was `"cloud"` before).
- The catalog is already passed into `startAgentPipeline.tools` from `InCallScreenContainer`; no wiring change needed.

### G.5 — Heuristic-path triggers (so the demo works before/without the LM)

Edit `$SA/src/lib/agent/localAnalysis.ts` `analyzeTranscriptHeuristically`:

- Add a salmon-style trigger set: phrases like `meet`, `meeting at`, `lunch at`, `let's grab`, `appointment`, `schedule`, weekday names, time regex `/\b(\d{1,2})(:\d{2})?\s*(am|pm)\b/i`.
- When matched, emit a `staged_tool_calls` entry of `{tool: "create_calendar_event", args: {title, start_iso, end_iso?}}`. Compute `start_iso` from the parsed weekday/time relative to `new Date()` (use the next occurrence of that weekday); if only a time was matched, default to today.
- Title heuristic: take the noun phrase right before the time anchor ("Meeting with Bob at 3pm" → title "Meeting with Bob") or fall back to `"Meeting"`.
- Keep this dumb but deterministic — Gemma 4 will refine on top via the LM tier.

### G.6 — Auto-commit shim (since `runCommitLoop` is deferred)

Add to `InCallScreenContainer` (after `startAgentPipeline`):

```ts
// Demo shim: commit any staged tool whose args have not changed for
// 2.5s. Stand-in for the deferred runCommitLoop (DEC-045). When the
// commit-loop graft lands, delete this block.
const commitTimers = new Map<string, ReturnType<typeof setTimeout>>();
const unsubCommit = dispatcher.subscribe(() => {
  for (const staged of dispatcher.getSnapshot().staged) {
    if (commitTimers.has(staged.staging_id)) continue;
    commitTimers.set(staged.staging_id, setTimeout(() => {
      commitTimers.delete(staged.staging_id);
      dispatcher.apply(buildCommittedEnvelopeFromStaged(callId, staged));
    }, 2500));
  }
});
// cleanup: clear timers + unsubCommit on unmount.
```

`buildCommittedEnvelopeFromStaged` constructs a `tool_committed` envelope (lift the helper from `$SA/src/agent/commit-loop.ts` — `buildCommittedEnvelope` — without copying the whole loop). On commit, the dispatcher's reducer fires `LocalToolExecutor.execute(create_calendar_event, args, ctx)` automatically.

### G.7 — Verification

- `npm run typecheck` → exit 0.
- Speak into the iPhone: "Let's grab lunch tomorrow at 12:30." Within ~3s a staged card appears in the panel; ~2.5s later it commits and an iOS Calendar event for tomorrow 12:30 lands. Open Calendar.app to confirm.
- Watch console for "execute_threw" or "permission_denied" envelopes — both are recoverable; iterate on perm flow if seen.

### G.8 — Append a DEC

DEC-047 — calendar tool wired end-to-end with auto-commit demo shim.

---

## Phase H — Phone-call UI (~30 min, low-risk parallel)

Replace the chat-style transcript-as-centerpiece with a real phone-call layout. Transcript moves to a collapsed debug panel; tool panel stays but visually de-emphasized.

### H.1 — `InCallScreen.tsx` restructure

Three vertical regions, top to bottom:

1. **Hero (60% of vertical space)** — centered:
   - Large circular avatar: 120pt diameter, soft gradient background, peer's first letter centered in white serif.
   - Peer display name (28pt, white, semibold) below avatar.
   - Call status / duration (15pt, muted) below name. Format: `"00:42"` (MM:SS) when active, `"Connecting…"` while booting.
2. **Tool strip (compact)** — horizontal scroll of staged + committed cards:
   - Each card: 84pt tall, rounded, glass-morph (semi-transparent panel), shows tool name + 1-line arg summary ("create_calendar_event: Lunch at 12:30").
   - Color cues: muted gray = staged, sand = committing (between auto-commit timer fire and executor return), green = committed-success, red = error.
3. **Hangup ring (fixed bottom)** — single 72pt circular red button with phone-down icon (use `Pressable` + `Text` `📞` rotated 135deg as a glyph if no icon set is wired).

Color palette: keep the existing dark-green / sand from the current screen — add `#173427` background, `#1f4032` panel tint, `#f4ead6` text, `#c64a3d` hangup.

### H.2 — Move TranscriptPane into a collapsible debug drawer

- Wrap the bottom edge with a `<DebugDrawer>` component: a `Pressable` strip ("⌃ Debug") that toggles state.expanded. When expanded, the existing `<TranscriptPane>` renders inside, scrollable, capped at 50% screen height.
- Drawer collapsed by default. Add a second debug section showing dispatcher snapshot counts (`staged: N · committed: N · discarded: N`) for at-a-glance health.

### H.3 — Files touched

- `$SA/src/screens/incall/InCallScreen.tsx` — full rewrite (~150 LOC).
- `$SA/src/screens/incall/CallHeader.tsx` — repurpose into the hero. May rename to `CallHero.tsx`; either is fine.
- `$SA/src/screens/incall/ToolPanel.tsx` — modify the card style to the strip variant (or render a new `<ToolStrip>` and keep the original ToolPanel for the debug drawer).
- New: `$SA/src/screens/incall/DebugDrawer.tsx`.

### H.4 — Verification

- `npm run typecheck` → exit 0.
- Visually: open the call screen, see the avatar/name/duration/hangup. Tap the debug strip to expand the transcript. Speak — staged cards slide in from the right and recolor on commit.

### H.5 — DEC-048

Phone-call UI restructure: hero + tool strip + hangup; transcript moved to debug drawer.

---

## Phase I — Gemma 4 multimodal audio (~60 min, hard requirement)

Replace the STT→LM two-stage pipeline with a single Gemma-4 audio-multimodal call. Mic PCM frames buffer into 3–5 second sliding windows; each window goes to `CactusLM.complete({messages, audio, tools})` which returns BOTH the transcribed/understood text AND `functionCalls` in one shot. The same Gemma-4 instance is also reused (text-only) for the commit-review pass at topic boundaries — one model, three uses (audio understanding, function calling, commit review).

**Verified API shape** (from the cactus-react-native@1.13.1 README + types):

```ts
const result = await lm.complete({
  messages: [{ role: 'user', content: 'Transcribe and consider tools.' }],
  audio: pcmInt16Array,    // raw 16-bit PCM at 16 kHz, mono, no WAV header
  tools: enabledToolsAsCactusTools,
});
// result.response → the transcript / understanding text
// result.functionCalls → [{name, arguments}] entries to stage
// result.thinking → optional CoT (we ignore for the demo)
```

### I.1 — Bump `cactus-react-native` to `^1.13.1`

- Verified: 1.13.0 added `audio?: number[]` on `CactusLMCompleteParams` (inspected the npm tarball directly). 1.12 has no audio field.
- `cd $SA && npm install --save cactus-react-native@^1.13.1 --no-fund --no-audit`.
- The vendored Cactus xcframework sync script (`scripts/sync-local-cactus-ios.sh`) runs on postinstall; verify it still resolves the new version. If not, `cd ios && pod install` again.
- Re-run `npm run typecheck` to make sure nothing breaks against the new types.

### I.2 — Drop CactusSTT entirely

- Remove the `CactusSTT` construction in `InCallScreenContainer.boot()`.
- Remove `streamTranscribeStart/Process/Stop`, `makeSttHandle`, the `sttRef` ref, and the existing `useExpoTwoWayAudioEventListener` callback that fed the STT.
- Delete `$SA/src/lib/agent/streamProcessor.ts` from the active import graph (the file can stay on disk if unreferenced; do NOT keep importing it).
- Mic capture continues via `expo-two-way-audio`'s `onMicrophoneData` event listener, but now the frames go straight into the audio-windower (I.3).

### I.3 — Build `audioPipeline.ts` with a sliding-window producer

Create `$SA/src/agent/audioPipeline.ts` mirroring `startAgentPipeline`'s public shape (`{stop(), injectTopic()}`) so the call-site swap in `InCallScreenContainer` is one line. Internally:

- **Window strategy:** fixed-duration sliding chunks of 4 seconds (configurable; range 3–5s is sane). At 16 kHz mono Int16 that's 64 000 samples per window. Maintain an `Int16Array` ring buffer; on every mic frame, append; when the buffer length crosses the window threshold AND no `lm.complete` is in flight, slice off the head window and run an inference tick.
- **Single-flight inference:** if a tick is in progress when the next window fills, queue at most one trailing tick (drop older, keep newest — same single-flight pattern as `pipeline.ts:runAgentTick`). Prevents back-pressure piling up.
- **`runUtteranceTick(window)`:**
  ```ts
  const result = await lm.complete({
    messages: [
      { role: "system", content: SYSTEM_PROMPT_TOOL_USE },
      { role: "user", content: "Transcribe what was just said. If the speaker committed to an action one of the tools can perform, emit a function call." },
    ],
    audio: Array.from(window),     // CactusLM expects number[], not Int16Array directly
    tools: enabledToolsAsCactusTools,
    options: { maxTokens: 220, forceTools: false, enableThinking: false },
  });
  ```
  - If `result.response` is non-empty: build an `UtterancePayload` and `eventSink` a `kind:"utterance"` envelope. Wire this directly into the `TranscriptPane` via the dispatcher (the dispatcher's reducer already routes utterances into `state.utterances`, which `TranscriptPane` reads). Speaker label is `"self"`.
  - For each entry in `result.functionCalls ?? []`: build a `ToolStagedPayload` (use vendored `makeStagingId(callId, topicId, name, arguments)` so the id is deterministic and matches the cloud server's hash), then `eventSink` a `kind:"tool_staged"` envelope. Dedup by `staging_id` (mirror the `emittedStagingIds` set from `pipeline.ts`).
  - Drop `result.thinking` for the demo.
- **`SYSTEM_PROMPT_TOOL_USE`:** brief, anchored to the demo: "You are listening to a phone call. Transcribe each utterance verbatim. When the speaker commits to a specific action one of the available tools can perform — booking a calendar event, updating a todo, checking inventory — emit a function call with the right arguments. Otherwise just transcribe."

### I.4 — Reuse the same Gemma 4 instance for commit review

The auto-commit shim (Phase G.6) is a placeholder. Phase I replaces it with the real commit-review at topic boundaries, sharing the SAME Gemma 4 instance — text-only mode (no `audio` field), text in / `{decision, confidence, reason}` out via `commitReview.ts`'s existing prompt:

- Wire `runCommitLoop` (from `$SA/src/agent/commit-loop.ts`) against the dispatcher.
- Pass the SAME `CactusLM` instance as `lm` to `runCommitLoop`. Wrap it in a thin `LMComplete`-shaped adapter that calls `lm.complete({messages, options})` (no `audio`, no `tools`) and returns `result.response`.
- Topic boundaries: for the demo, generate `topic_changed` envelopes ourselves on a coarse cadence (e.g., every 30 s OR when the audio pipeline detects 5 s of silence) — push them through `dispatcher.apply()` so the commit-loop's subscription path triggers a review. Document this synthetic-boundary approach in DEC-049; it's a stand-in for cloud-server WS-05 topic labeling.
- Delete the auto-commit shim from Phase G.6 once the commit-loop is wired (mark this in DEC-049).

### I.5 — Swap the pipeline in `InCallScreenContainer` (no fallback branch)

- `import { startAudioPipeline } from "../agent/audioPipeline"` REPLACING `startAgentPipeline`. Single producer; no model-based branching.
- `eventSink` contract is identical (`(env) => { dispatcher.apply(env); postEvent(callId, env); }`), so the call-site change is one line.
- `useExpoTwoWayAudioEventListener('onMicrophoneData')` now feeds the audioPipeline's PCM intake.
- Tear down: `pipeline.stop()` cancels any in-flight `lm.complete`, releases the buffer.
- Wire `runCommitLoop` (Phase I.4) on mount, `stop()` on unmount.

### I.6 — Verification

- `npm run typecheck` → exit 0.
- On device: speak "Lunch with Bob tomorrow at 12:30." Watch the debug drawer:
  - One `utterance` envelope with the transcript (proves Gemma-4 audio understanding works).
  - One or more `tool_staged` envelopes for `create_calendar_event` (proves function calling in the same inference).
  - At the next synthetic topic boundary (≤30 s), the commit-loop fires and an iOS Calendar event lands.
- If `result.functionCalls` is empty but `result.response` contains the transcript, the heuristic path in `analyzeTranscriptHeuristically` (Phase G.5) is still a safety net — it stages the tool from the transcript text so the demo doesn't go silent.

### I.7 — DEC-049

Gemma-4 multimodal audio collapse: STT dropped entirely; one Gemma-4 instance handles audio understanding, function calling, AND text-only commit review at topic boundaries; auto-commit shim removed.

---

## Phase J — App identity + multi-device call routing (~50 min, demo-critical)

Two iPhones need to call each other. Right now `ContactsScreen` is a hardcoded fixture list and "calling Bob" just opens the in-call screen locally — there's no rendezvous. Phase J fixes that with: (a) a per-install user identity backed by `cloud_server`'s seeded users, (b) a server-side call-invite/accept rendezvous, (c) an App-level incoming-call subscriber.

### J.1 — Server-side call-rendezvous endpoints

Cloud_server changes (new file or extension to `cloud_server/rest/routes.py`):

- `POST /calls/start` — body `{caller_id, callee_id}`, returns `{call_id}`. Generates a ULID-shaped call_id. Stores the invite in a small in-memory `pending_calls: dict[user_id, list[Invite]]` plus broadcasts on the callee's inbox WS (J.2).
- `POST /calls/{call_id}/accept` — body `{user_id}`. Marks the call accepted; both ends now know to subscribe to `/calls/{call_id}/events/ws`.
- `POST /calls/{call_id}/decline` — body `{user_id}`. Removes the pending invite.
- `WS /users/{user_id}/inbox` — server pushes `{type:"incoming_call", call_id, from_user_id, from_display_name}` whenever a new invite targets this user. Best-effort; the app reconnects on disconnect.
- Mount these on `mount_rest=True` (consistent with where `/users` etc. live).

Schema change: extend `cloud_server/events/schemas.py`'s `EventKind` Literal with `"call_started"` and `"call_accepted"` if the team-lead wants to also write these into the per-call event log. For Phase J the inbox WS is the source of truth; persisting to the event log is a nice-to-have.

### J.2 — App identity ("Who am I?") on first launch

- Add `$SA/src/identity/useSelfUser.ts`:
  - Read cached `selfUserId` from `AsyncStorage` (or `expo-file-system` JSON file `~/Documents/cactus-identity.json`).
  - If missing, fetch `GET ${API_BASE}/users` (returns the seeded list — alice, bob, …).
  - Hook returns `{self: UserOut | null, choose(userId): void}`.
- New screen `$SA/src/screens/IdentityPickerScreen.tsx`:
  - Listed FlatList of available users. Tap one → `useSelfUser.choose(id)` → caches → unmounts.
- `App.tsx`: gate the existing screen-switcher behind `useSelfUser`. If `self === null`, render `<IdentityPickerScreen>`. Otherwise render the existing `ContactsScreen → InCallScreenContainer` flow.
- Show the picked identity in the contacts-screen header ("You: Bob — call someone").

Override path: if `EXPO_PUBLIC_DEMO_USER_ID=bob` is set, skip the picker and use that.

### J.3 — Outgoing call

- `ContactsScreen` now filters `devContacts` (or `GET /users`) to exclude `self.id`.
- Tap "Bob" → `POST ${API_BASE}/calls/start` with `{caller_id: self.id, callee_id: bob.id}`. Returns `{call_id}`.
- App switches to `InCallScreenContainer` with the returned `call_id` and `peerId: bob.id`. The pipeline + event-stream subscription (already wired in Phase 1 DEC-046) start as before.
- While waiting for callee accept, the in-call screen shows "Calling Bob…" until either an `incoming_call_accepted` arrives on the inbox WS or a 30 s timeout cancels.

### J.4 — Incoming call subscriber (App-level)

- New component `$SA/src/identity/IncomingCallListener.tsx`:
  - Mounted in `App.tsx` once the user has chosen an identity.
  - Opens `WS ${API_BASE_WS}/users/{self.id}/inbox` on mount; reconnects with backoff.
  - When a `{type:"incoming_call"}` frame arrives, sets local state and renders an overlay: peer name + "Accept" / "Decline" buttons.
  - **Accept** → `POST /calls/{call_id}/accept` → caller's screen gets unblocked; callee's app navigates to `InCallScreenContainer({call_id, peerId: from_user_id})`.
  - **Decline** → `POST /calls/{call_id}/decline` → overlay dismisses.

### J.5 — Demo-time gotchas

- Both phones need to be on the same Wi-Fi as the laptop (or the laptop reachable via mDNS / IP). `SERVER_BASE_URL` is hardcoded to `http://192.168.1.9:8000` (DEC-046). If the laptop's en0 IP changes between demos, override via `EXPO_PUBLIC_API_BASE_URL`.
- Cloud server must be running with `mount_rest=True`. Suggested launch:
  ```bash
  python3 -c "from cloud_server.app import create_app; import uvicorn; uvicorn.run(create_app(mount_rest=True), host='0.0.0.0', port=8000)"
  ```
- Audio: Phase J does NOT add WebRTC peer-to-peer audio (that's still deferred per DEC-046). Each phone hears its own speaker independently. The shared experience is the dispatcher event stream — both phones see the same `tool_staged` / `tool_committed` cards in the panel, because both are subscribed to the same `/calls/{call_id}/events/ws`. That's the cross-device demo moment: Alice speaks "Lunch with Bob tomorrow at 12:30" → her phone stages → both phones' tool panels light up → both commit → calendar event lands on Alice's device only (the executor runs locally on whoever staged).

### J.6 — Verification

- `cd $SA && npx tsc --noEmit` exits 0.
- Cloud server logs show `POST /calls/start`, `POST /calls/{id}/accept`, and inbox WS connects from both devices.
- On two iPhones (or one iPhone + the iOS simulator):
  - Each first-launches into the Identity Picker; pick Alice on one, Bob on the other.
  - Alice taps Bob → "Calling Bob…" → on Bob's phone an Incoming Call overlay appears → Bob taps Accept → both phones land on the in-call screen with the same `call_id`.
  - Both phones' tool panels update in lockstep when either speaks.

### J.7 — DEC-050

App identity + call rendezvous: per-install user assignment via Identity Picker, server-side `/calls/start|accept|decline` + per-user inbox WS, App-level Incoming Call overlay.

---

## Phase K — Peer audio over WebRTC (~75 min, makes it feel like a real call)

Each phone hears the other person speak. Cloud_server already exposes `WS /signaling/{call_id}` via `cloud_server/signaling/handler.py:register_router` — it just isn't mounted in `create_app()` yet. RN side: the vendored `rtc/peer.ts` was authored against browser globals; we polyfill `globalThis.RTC*` from `react-native-webrtc` so the existing code path works on iOS without a fork.

### K.1 — Mount signaling router on cloud_server

Edit `cloud_server/app.py`'s `create_app(...)`:

- After the `mount_inference` block, add:
  ```python
  from cloud_server.signaling.handler import register_router as register_signaling
  register_signaling(app, event_log=event_log)  # event_log already in scope from inference branch
  ```
- The handler is the production-shaped one (per-peer outbound queue, max 2 peers per call_id). It expects `WS /signaling/{call_id}?user_id=<id>` (the user_id lets the server track who joined / who left for the inbox-WS broadcast — Phase J).
- Keep the module additive. Don't delete `cloud_server/signaling/stub.py` — it's referenced by tests.

### K.2 — react-native-webrtc globals shim

Vendored `src/vendored/rtc/peer.ts:isBrowserPathAvailable()` checks `typeof globalThis.RTCPeerConnection === "function"` etc. RN doesn't have those by default. Two options:

- (a) **Polyfill** at App.tsx top-of-file: import `react-native-webrtc` and Object.assign its exports onto `globalThis` + `globalThis.navigator.mediaDevices`. Vendored peer.ts works unchanged.
- (b) Fork peer.ts into `peer.rn.ts` that imports directly from `react-native-webrtc`. Cleaner but doubles the surface.

**Pick (a).** New file `$SA/src/lib/webrtc-globals.ts`:
```ts
// Side-effect import — installs react-native-webrtc's globals so the
// browser-style createPeer() in src/vendored/rtc/peer.ts works on RN.
import {
  RTCPeerConnection,
  RTCSessionDescription,
  RTCIceCandidate,
  MediaStream,
  mediaDevices,
} from "react-native-webrtc";

const g = globalThis as Record<string, unknown>;
g.RTCPeerConnection = RTCPeerConnection;
g.RTCSessionDescription = RTCSessionDescription;
g.RTCIceCandidate = RTCIceCandidate;
g.MediaStream = MediaStream;

const nav = (g.navigator ??= {}) as { mediaDevices?: unknown };
nav.mediaDevices = mediaDevices;
```

`App.tsx` imports it at the top: `import "./src/lib/webrtc-globals";` BEFORE any other relative imports. Side-effect ordering matters — if peer.ts loads first, the type check captures undefined globals.

### K.3 — Wire `createPeer` in `InCallScreenContainer`

After the agent pipeline starts, also:

```ts
import { createPeer, type PeerHandle } from "../vendored/rtc";
import { RTCView } from "react-native-webrtc";

const peerRef = useRef<PeerHandle | null>(null);
const [remoteStreamUrl, setRemoteStreamUrl] = useState<string | null>(null);

// inside boot(), after pipelineRef.current = startAudioPipeline({...}):
const wsBase = SERVER_BASE_URL.replace(/^http/i, "ws");
const peer = createPeer({
  callId,
  role: isCaller ? "caller" : "callee",     // pass via prop from App's call state
  signalingUrl: `${wsBase}/signaling/${encodeURIComponent(callId)}?user_id=${encodeURIComponent(self.id)}`,
});
peerRef.current = peer;
const unsub = peer.remoteStream$.subscribe((stream) => {
  setRemoteStreamUrl(stream.toURL());
});

// in render(), under the hangup pill:
{remoteStreamUrl ? (
  <RTCView streamURL={remoteStreamUrl} style={{ width: 0, height: 0 }} />
) : null}

// teardown: peer.hangup(); unsub();
```

`<RTCView>` with zero size still renders the audio track. (Audio playback in RN-WebRTC is implicit: as soon as a remote stream is attached anywhere in the view tree, audio plays through the iOS audio session output.)

`isCaller` plumbing: Phase J's outgoing-call flow sets it to `true`; the incoming-call accept flow sets it to `false`. Pass both through the existing `InCallScreenContainerProps`.

### K.4 — Audio session reconciliation

`expo-two-way-audio` (mic → Cactus) AND `react-native-webrtc` (mic → peer) both want the mic. iOS will collide unless the audio session category is `playAndRecord` with `.mixWithOthers` AND `.allowBluetoothA2DP` (or similar).

Options:
- (a) `react-native-incall-manager` — adds a heavy native dep but exposes a clean RN API for audio session config.
- (b) Manual AVAudioSession config via a tiny native module — too much work for this pass.
- (c) Hope the defaults Just Work since both libraries internally call `AVAudioSession.setCategory(.playAndRecord)` — RN-WebRTC defaults to mixWithOthers in v124.

**Pick (c) for v1, fall back to (a) if mic collisions appear on device.** The risk: one consumer steals the mic mid-call. Symptom: STT/Gemma-4 stops getting frames, OR the other peer hears silence. Surface to user with the `react-native-incall-manager` install command if that happens — it's a single `expo install` and a one-line `InCallManager.start({media:'audio'})` call in InCallScreenContainer.boot().

### K.5 — Hangup discipline

The vendored `PeerHandle.hangup()` already stops local tracks, completes the remote subject, and closes the signaling WS. Make sure `InCallScreenContainer`'s unmount cleanup calls it BEFORE `tearDown()` of expo-two-way-audio so the mic is released cleanly.

### K.6 — Verification

- `cd $SA && npm install` (no new deps; RN-webrtc already in from Phase B).
- `cd $SA && npx tsc --noEmit` exits 0.
- Cloud server: confirm signaling WS responds:
  ```
  curl -i -N -H "Connection: Upgrade" -H "Upgrade: websocket" \
       -H "Sec-WebSocket-Version: 13" -H "Sec-WebSocket-Key: $(echo -n test | base64)" \
       "http://127.0.0.1:8000/signaling/test?user_id=alice"
  ```
  Should return `HTTP/1.1 101 Switching Protocols`.
- Two-device test (J prerequisite): Alice calls Bob → both lands on in-call screen → both should hear each other through the iPhone speaker. If muted, it's an audio session issue (K.4 fallback).

### K.7 — DEC-051

Peer audio over WebRTC: cloud_server signaling mounted, RN-webrtc globals polyfill, createPeer wired in InCallScreenContainer, hidden RTCView for audio playback, default iOS audio session shared between expo-two-way-audio + RN-webrtc.

---

## Suggested execution order

**G → J → K → H → I.** Calendar tool first (single-device demo moment). J second (multi-device routing — without it K has no rendezvous). K third (now phones can actually hear each other). H fourth (UI polish on the now-working call). I last (the largest behavior swap).

If the agent runs out of time, the **drop-first list** in priority:
1. Phase H polish (debug drawer fancy animations) — strip down to a static collapsed state.
2. Phase I.4 commit-review reuse — keep the auto-commit shim from Phase G.6 instead.
3. Phase G heuristic-path triggers — rely entirely on Gemma 4's function calling.
4. Phase J.4 incoming-call overlay polish — fall back to a plain `Alert.alert("Bob is calling — Accept?")` instead of a styled overlay.
5. Phase K.4 audio session manager (`react-native-incall-manager`) — only added if defaults collide.

Phase G's `expo-calendar` write, Phase I's Gemma-4 audio path, Phase J's identity + rendezvous, AND Phase K's peer audio all stay — these are the demo. CactusSTT does not come back under any circumstance.

---

## Files this plan touches (cheat sheet)

```
$SA/package.json                              # I.1, G.1
$SA/app.json                                  # G.1 (NSCalendarsUsageDescription)
$SA/src/vendored/local-tools/tools.ts         # G.2
$SA/src/vendored/local-tools/manifest.ts      # G.3
$SA/src/lib/fixtures.ts                       # G.4, J.3
$SA/src/lib/agent/localAnalysis.ts            # G.5
$SA/src/screens/InCallScreenContainer.tsx     # G.6, I.2, I.4, I.5, J.3
$SA/src/agent/audioPipeline.ts                # I.3 (new)
$SA/src/agent/commit-loop.ts                  # I.4 — wire against the dispatcher + reuse Gemma 4
$SA/src/lib/agent/streamProcessor.ts          # I.2 — unimported (kept on disk, dead code)
$SA/src/screens/incall/InCallScreen.tsx       # H.1
$SA/src/screens/incall/CallHeader.tsx         # H.1
$SA/src/screens/incall/ToolPanel.tsx          # H.1
$SA/src/screens/incall/DebugDrawer.tsx        # H.2 (new)
$SA/src/screens/IdentityPickerScreen.tsx      # J.2 (new)
$SA/src/identity/useSelfUser.ts               # J.2 (new)
$SA/src/identity/IncomingCallListener.tsx     # J.4 (new)
$SA/src/screens/ContactsScreen.tsx            # J.3 — filter self, POST /calls/start
$SA/App.tsx                                   # J.2, J.4, K.2 — identity gate + listener + globals shim
$SA/src/lib/webrtc-globals.ts                 # K.2 (new) — RN-WebRTC globals polyfill
cloud_server/app.py                           # K.1 — mount signaling router
cloud_server/rest/routes.py (or new file)     # J.1 — /calls/start|accept|decline + /users/:id/inbox WS
cloud_server/events/schemas.py                # J.1 — extend EventKind (optional)
./decisions.md                                # DEC-047..051
./PHASE2-PROGRESS.md                          # new — phase tracker
```

`./GRAFT-PLAN.md`, `./PHASE2-PLAN.md` (this file), and `./phase2-implementation-prompt.md` are spec — do not edit.
