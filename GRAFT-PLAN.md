# Graft plan — `apps/mobile` → `voice-agents-hack/sample/sample-app`

**Goal:** ship a runnable iOS app on physical iPhone with the team-lead-built tool-calling pipeline working end-to-end. Optimize for the in-call tool-queuing-and-invocation flow over everything else.

**Strategy (Path B):** keep sample-app's working iOS scaffolding (Expo 54, react-native 0.81.5, vendored Cactus iOS dylib, build/deploy via `npm run ios`), graft the team lead's React components + agent pipeline + workspace packages on top.

**Working dir from now on:** `voice-agents-hack/sample/sample-app/` (henceforth `$SA`). Source dir: `apps/mobile/` (henceforth `$AM`). Workspace packages: `packages/{api-types,dispatcher,local-tools,rtc}/` (henceforth `$PKGS`).

---

## What ships in the iPhone build

Demo flow on the device (Alice + Bob both on iPhones, OR one iPhone + one desktop client):
1. **Contacts screen** — Alice picks Bob from a list, taps Call.
2. **Call screen** (transient) — WebRTC peer establishes via cloud signaling.
3. **In-call screen** (the spine) — three regions:
   - Header (peer name, duration, hang-up)
   - Transcript pane (live STT for both speakers)
   - **Tool panel — staged → committed → discarded cards correlated by `staging_id`** ← the demo moment

The agent pipeline (the thing that earns the demo): mic → Cactus STT → rolling transcript → on-device Gemma (FunctionGemma) → staged tool calls (visible in panel as muted cards) → topic-boundary commit-review (second Gemma) → committed tool fires → result lights up the card. All on-device.

---

## Phase 0 — Pre-flight (~10 min)

Confirm the existing scaffolding works before touching anything.

- [ ] `cd $SA && npm install` (idempotent; should be a no-op if already done)
- [ ] `cd $SA && npm run ios` — builds + deploys sample-app to your iPhone. **If this fails, stop and fix it first.** All subsequent grafts depend on this build pipeline working. Common gotchas: device not in dev mode, dylib sign mismatch, Xcode not finding pod install.
- [ ] Once installed, open the app on the iPhone — verify the existing voice-note triage flow runs. We're about to replace the UI but keep the Cactus + native module layer.
- [ ] Cloud server running locally (`python3 -c "import uvicorn; from cloud_server.app import create_app; uvicorn.run(create_app(), host='127.0.0.1', port=8000)"`) and reachable from the iPhone (same Wi-Fi; find your laptop IP via `ipconfig getifaddr en0`). Hardcode that IP later as `API_BASE`.

---

## Phase A — Vendor the workspace packages into sample-app (~30 min)

The team lead built four pnpm-workspace packages that the mobile screens + agent pipeline depend on. Sample-app is NOT in the workspace, so we vendor them as plain source files inside `$SA/src/vendored/`.

Vendor order (matches dep DAG):

- [ ] **Vendor `@cactus/api-types`** — pure TypeScript types, zero deps.
  - `cp -R $PKGS/api-types/src $SA/src/vendored/api-types`
  - Inside copied files: `events.ts`, `signaling.ts`, `staging.ts`, `tools.ts`, `infer.ts`, `rest.ts`, `index.ts`. No transformations needed; these are types.
  - Drop `msw/` subdir (test-only).

- [ ] **Vendor `@cactus/dispatcher`** — depends on api-types.
  - `cp -R $PKGS/dispatcher/src $SA/src/vendored/dispatcher`
  - Drop `*.test.ts` files (we won't run vitest in the iPhone build).
  - Edit `dispatcher.ts` and `reducer.ts`: rewrite `from "@cactus/api-types/events"` → `from "../api-types/events"`.

- [ ] **Vendor `@cactus/local-tools`** — the tool registry + executor.
  - `cp -R $PKGS/local-tools/src $SA/src/vendored/local-tools`
  - Drop `__tests__/` and `test-utils.ts`.
  - Rewrite imports from `@cactus/api-types` → `../api-types`.

- [ ] **Vendor `@cactus/rtc`** — WebRTC peer abstraction.
  - `cp -R $PKGS/rtc/src $SA/src/vendored/rtc`
  - Drop `peer.mock.ts` (the real `peer.ts` is what we use on device).
  - Inspect `peer.ts` to see what it imports from `react-native-webrtc` (likely `RTCPeerConnection`, `mediaDevices`). This is the real native dep we need to add in Phase B.

- [ ] **Add a path-rewriting helper.** Create `$SA/scripts/rewrite-vendored-imports.sh` that runs after every vendor refresh, replacing `@cactus/api-types`, `@cactus/dispatcher`, `@cactus/local-tools`, `@cactus/rtc` import paths with relative paths from `src/vendored/`. (This lets us re-vendor cheaply if the team lead's packages get further updates.)

  Quick implementation (or do it manually one-shot):
  ```bash
  # Run from $SA after copying. Replaces "@cactus/X" → "../api-types" etc.
  # within src/vendored/. Use sed -i.bak (BSD/macOS).
  find src/vendored -type f \( -name '*.ts' -o -name '*.tsx' \) \
    -exec sed -i.bak \
      -e 's|@cactus/api-types|../api-types|g' \
      -e 's|@cactus/dispatcher|../dispatcher|g' \
      -e 's|@cactus/local-tools|../local-tools|g' \
      -e 's|@cactus/rtc|../rtc|g' \
      {} \;
  find src/vendored -name '*.bak' -delete
  ```

- [ ] **Sanity:** `cd $SA && npm run typecheck` should pass (no broken imports inside vendored/).

---

## Phase B — Add native deps for WebRTC + multi-screen (~20 min)

Sample-app uses Speechmatics two-way audio for STT capture, NOT WebRTC. The team lead designed for real WebRTC peer-to-peer. We need to add the missing native modules.

- [ ] **Add `react-native-webrtc`** to `$SA/package.json`:
  ```json
  "react-native-webrtc": "^124.0.0"
  ```
  Then `npm install`.
- [ ] **Add `expo-router`** for the multi-screen routing (the team lead's `app/(tabs)/...` and `app/call/[id].tsx` are expo-router files):
  ```json
  "expo-router": "~6.0.0"
  ```
  Or — if expo-router is too disruptive — replace with a plain `useState` screen-switcher in `App.tsx` (faster, ugly but works). **Recommendation: plain useState.** Time pressure beats router elegance.
- [ ] **Add `expo-keep-awake`** (used by `InCallScreen.tsx`):
  ```json
  "expo-keep-awake": "~14.0.0"
  ```
- [ ] **`npm run prebuild`** — regenerates `ios/Podfile` to include the new native deps' pods. `react-native-webrtc` requires camera/mic permission strings in `Info.plist` — add them via `app.json`'s `ios.infoPlist` block.
  ```json
  "ios": {
    "infoPlist": {
      "NSMicrophoneUsageDescription": "Voice calls",
      "NSCameraUsageDescription": "Video calls (future)"
    }
  }
  ```
- [ ] `cd $SA/ios && pod install`
- [ ] `npm run ios` again — build should succeed with the new native deps. **If WebRTC pod install fails, this is the moment to debug — don't proceed until clean.**

---

## Phase C — Graft the screens (~30 min)

Replace sample-app's monolithic `App.tsx` with a 3-screen flow.

- [ ] **Copy in-call screen components** (the spine):
  - `cp -R $AM/src/screens/incall $SA/src/screens/incall`
  - Files: `InCallScreen.tsx`, `CallHeader.tsx`, `TranscriptPane.tsx`, `ToolPanel.tsx`
  - `cp $AM/src/screens/useCallStore.ts $SA/src/screens/useCallStore.ts`
  - Rewrite imports: `@cactus/dispatcher` → `../vendored/dispatcher`, etc. (Same script as Phase A or manual.)
- [ ] **Copy contacts screen** (simplified — no expo-router):
  - Take the body of `$AM/app/(tabs)/contacts.tsx`, paste into a new `$SA/src/screens/ContactsScreen.tsx`. Strip expo-router imports (`useRouter`, `Link`); replace navigation with a callback prop `onPickContact(contactId)`.
- [ ] **Copy tools screen** (read-only summary):
  - Same treatment for `$AM/app/(tabs)/tools.tsx` → `$SA/src/screens/ToolsScreen.tsx`. Lower priority — can ship without it for the demo.
- [ ] **Replace `App.tsx`** with a screen-switcher:
  ```tsx
  // App.tsx
  import { useState } from 'react';
  import { ContactsScreen } from './src/screens/ContactsScreen';
  import { InCallScreen } from './src/screens/incall/InCallScreen';

  type Screen = { kind: 'contacts' } | { kind: 'incall'; peerId: string; callId: string };

  export default function App() {
    const [screen, setScreen] = useState<Screen>({ kind: 'contacts' });
    if (screen.kind === 'contacts') {
      return <ContactsScreen onPickContact={(peerId) => {
        const callId = crypto.randomUUID();
        setScreen({ kind: 'incall', peerId, callId });
      }} />;
    }
    return <InCallScreen
      callId={screen.callId}
      peerId={screen.peerId}
      onHangup={() => setScreen({ kind: 'contacts' })}
    />;
  }
  ```
  This drops the expo-router complexity entirely. ~15 LOC of routing.

---

## Phase D — Wire the agent pipeline (THE TOOL-CALLING SPINE — highest priority, ~45 min)

This is the demo. Without it, the in-call screen renders but nothing happens.

- [ ] **Copy the agent + lib code:**
  - `cp -R $AM/src/agent $SA/src/agent` (drop tests + integration)
  - `cp $AM/src/lib/{staging,commitReview,streamProcessor,localAnalysis}.ts $SA/src/lib/agent/`
  - `cp $AM/src/lib/staging.fixtures.ts $SA/src/lib/agent/` (used by commit-review for prompt examples)
  - Note: sample-app already has `src/lib/localAnalysis.ts` — diff vs the team lead's version, take the team lead's (it has the staging extension).
  - Rewrite all `@cactus/*` imports to `../../vendored/*`.
- [ ] **Copy the tools registry:**
  - `cp -R $AM/src/tools $SA/src/tools` — local tool definitions + manifest.
- [ ] **In `InCallScreen.tsx`, wire the pipeline at mount:**
  This is the load-bearing edit. The team lead's `InCallScreen.tsx` accepts a `dispatcher` prop with a default mock. We need to:
  1. Construct the real Cactus instances (CactusSTT + 2× CactusLM) once at app start, hold in a context.
  2. On call screen mount, instantiate a `Dispatcher` (`new Dispatcher({ callId, executor: ... })` from vendored dispatcher).
  3. Call `startAgentPipeline({ stt, lm, criticLm, dispatcher, callId, eventSink })` from `agent/pipeline.ts`. Returns a stop function.
  4. Pass the dispatcher to `<InCallScreen dispatcher={...} />`.
  5. On `onHangup`, call the stop function + close the peer.
- [ ] **Wire the tool executor** (where committed tools actually run):
  - Construct a `LocalToolExecutor` from `$SA/src/vendored/local-tools/executor`.
  - Pass it into the `Dispatcher` constructor.
  - The dispatcher invokes `executor.execute(toolCommittedPayload)` whenever a tool commits.
  - For the demo, map the manifest tools (`update_local_todo`, `check_local_inventory`) to in-memory JSON state. Persist to `expo-file-system` if time allows.

---

## Phase D2 — Convert Gemma model calls to Gemma 4 (~30 min)

The team lead's design uses two co-resident on-device Gemmas: FunctionGemma-270M-IT for staging (R-05) + plain Gemma-270M for the commit-review critic (R-26). Per the [Cactus blog on Gemma 4](https://docs.cactuscompute.com/latest/blog/gemma4/), Gemma 4 has **native tool-calling support**, which means **one** Gemma 4 instance can serve BOTH staging and commit-review — collapses the dual-model architecture into a single LM. STT (Moonshine) is unchanged.

Model variants to consider:
- `google/gemma-4-E2B-it` (2.3B effective params) — recommended for iPhone (memory-conservative).
- `google/gemma-4-E4B-it` (4.5B) — higher quality if RAM permits; fallback to E2B if it OOMs on device.

**Memory note:** E2B is ~4× the size of FunctionGemma-270M alone. We're trading two small models (~540MB combined) for one larger one (~2.3GB at INT4). On-device this should still fit; if it doesn't, fall back to FunctionGemma + critic-Gemma per the original design (DEC-026 documents this fallback).

### Sites to update (single source of truth + downstream cleanup)

- [ ] **`$SA/src/config/models.ts`** — the identifier hub. Change defaults:
  ```ts
  export const LOCAL_LM_MODEL = configuredLocalLmModel || 'google/gemma-4-E2B-it';
  // Update the toolcall-prefers heuristic — Gemma 4 supports tools natively.
  export const LOCAL_LM_PREFERS_TOOL_CALLS =
    LOCAL_LM_MODEL.toLowerCase().includes('gemma-4') ||
    LOCAL_LM_MODEL.toLowerCase().includes('functiongemma-270m-it');
  ```
  Override for the demo via `EXPO_PUBLIC_LOCAL_LM_MODEL=google/gemma-4-E2B-it` in your env if you ever need to swap back.

- [ ] **`$SA/App.tsx`** — already config-driven (`new CactusLM({ model: LOCAL_LM_MODEL, ... })` at line 58). No code change needed here; the constant flip in `models.ts` is enough.

- [ ] **`$SA/src/lib/agent/staging.ts` (vendored from `$AM/src/lib/staging.ts`)** — the staging prompt + response parser. The team lead's code handles FunctionGemma's `<start_function_call>...<end_function_call>` envelope. Gemma 4's native tool-call format is different; update the parser:
  - Run a one-shot smoke test first: `cactus run google/gemma-4-E2B-it` with a prompt like *"You have a tool `check_inventory(item: string)`. The user said: 'Hey, do you have salmon?' Call the tool."* — observe the exact output format Gemma 4 emits (likely a JSON `{name, args}` block or a `<tool_call>` XML tag, not FunctionGemma's envelope).
  - Update the parser in `staging.ts` to match. The team lead already has multi-format parsing (per `extractLocalAnalysis`'s 3-tier fallback in `localAnalysis.ts`); add a Gemma 4 tier.

- [ ] **`$SA/src/lib/agent/commitReview.ts`** — the critic. With Gemma 4, the critic and staging share one LM. Change instantiation to reuse the staging LM instance instead of constructing a second one:
  ```ts
  // Before (per DEC-026):
  const stagingLm = new CactusLM({ model: 'functiongemma-270m-it', ... });
  const criticLm = new CactusLM({ model: 'gemma-3-270m-it', ... });

  // After:
  const sharedGemma4 = new CactusLM({ model: LOCAL_LM_MODEL, options: LOCAL_LM_OPTIONS });
  // Pass the same instance to both pipeline.ts (staging) and commit-loop.ts (critic).
  ```
  The critic prompt already asks for `{decision, confidence, reason}` JSON output; Gemma 4 should handle that fine since it's not the FunctionGemma-specific weakness DEC-026 was working around.

- [ ] **`$SA/src/agent/pipeline.ts` & `commit-loop.ts`** — accept a shared LM instance via the existing options bag (the team lead already designed for injection). One construction site, two consumers.

### Cloud server (only if you want desktop client parity)

- [ ] **`cloud_server/inference/real_engines.py`** — switch the model path:
  - Current: `voice-agents-hack/cactus/weights/functiongemma-270m-it`
  - New: `voice-agents-hack/cactus/weights/gemma-4-E2B-it` (download via `cactus run google/gemma-4-E2B-it` or the Hugging Face mirror; weights land in the cactus-managed cache).
- [ ] **`cloud_server/inference/engine.py`** — comment refs say "FunctionGemma handle"; rename to "Gemma 4 handle" for clarity. No behavioral change.

This step matters only if you'll demo with a desktop browser tab as the second peer (`/infer/llm` is the desktop client's path to LM inference). If both demo devices are iPhones, skip the cloud-server-side swap.

### Validation

- [ ] **Cactus smoke test:** `cactus run google/gemma-4-E2B-it -p "What's 2+2?"` — confirms the model is downloadable + runs locally on your laptop's Cactus install.
- [ ] **Tool-call format probe:** prompt Gemma 4 with the staging-style prompt + a fake tool definition; capture and document the exact tool-call output format. This becomes the spec for the parser update.
- [ ] **iPhone smoke test:** after Phase F build deploys, watch console logs during the salmon flow — confirm the staged-tool envelope is being parsed correctly (no "no tool call detected" warnings).

### Risks specific to this conversion

| Risk | Mitigation |
|---|---|
| Gemma 4 tool-call format differs from FunctionGemma; parser misses calls | Add Gemma-4 tier to the existing 3-tier `extractLocalAnalysis` parser before deploying. Test locally with `cactus run` first. |
| 2.3GB model + Cactus runtime OOMs on demo iPhone | Set `EXPO_PUBLIC_LOCAL_LM_MODEL=functiongemma-270m-it` to revert. The dual-Gemma DEC-026 fallback still works. |
| First-launch model download takes 5+ min on the iPhone | Trigger the download once on a charged + Wi-Fi'd device before the demo. The cactus runtime caches across launches. |
| Native tool calls in Gemma 4 use a different stopping criterion than FunctionGemma | Verify generation completes cleanly (no truncated tool-call envelopes). Cactus may need a runtime config flag for Gemma 4's stop tokens. |

---

## Phase D3 — Collapse STT into Gemma 4 multimodal audio input (~45 min)

Gemma 4 has native audio input via `CactusLM.complete({ messages, audio: pcmInt16[] })`. Per [Cactus's Gemma 4 blog](https://docs.cactuscompute.com/latest/blog/gemma4/), it reasons directly over the raw audio signal (tone, hesitation, emphasis) and emits text + thinking + tool calls in one inference. End-to-end latency on M-series hardware: 0.3s for a 30-second clip.

This collapses the staging side of the pipeline from `audio → CactusSTT → text → Gemma 4 → tool calls` to `audio → Gemma 4 → tool calls` — eliminates Moonshine entirely on the agent path. **Commit-review (R-26) stays text-only** because it's reviewing already-staged calls against a resolved topic label, not audio.

### API contract (verified from cactus-react-native README research)

```typescript
const lm = new CactusLM({ model: 'google/gemma-4-E2B-it' });
const result = await lm.complete({
  messages: [{
    role: 'user',
    content: 'You are a call assistant. Tools: <list>. Listen to the user audio and ' +
             'first transcribe verbatim what was said, then decide if a tool should fire.'
  }],
  audio: pcmInt16Array,  // raw 16-bit PCM at 16kHz
});
// result.response       — text (use as the transcript-equivalent for the TranscriptPane)
// result.functionCalls? — staged tool calls (replaces FunctionGemma envelope parsing)
// result.thinking?      — reasoning trace (debug only)
```

Ship in this order:

- [ ] **Bump `cactus-react-native`** in `$SA/package.json` to a version that supports Gemma 4 audio input. Sample-app currently pins `^1.12.0`; verify on npm whether 1.12.x or a newer minor adds the `audio` param. If unsure: `npm view cactus-react-native versions --json | tail -10`, then check the changelog for "audio" or "Gemma 4". Bump if needed; rerun `pod install` after.

- [ ] **Replace `streamProcessor.ts` (vendored from `$AM/src/lib/streamProcessor.ts`)** with an audio-chunk windower instead of an STT driver:
  - Old: `mic PCM → CactusSTT.feed() → confirmed deltas → utterance events`
  - New: `mic PCM → 3-5s sliding windows → Gemma 4 complete({ audio: window })` (debounce on overlapping windows; a "window-fires-on-silence-or-max-duration" pattern is cleanest)
  - Keep the same emit-side contract: each chunk produces an `UtterancePayload` (`speaker:"self"`, text from `result.response`) and any `staged_tool_calls` from `result.functionCalls`.

- [ ] **Update `pipeline.ts` (vendored from `$AM/src/agent/pipeline.ts`)** so it no longer takes a separate STT handle:
  - Drop the `stt: SttHandle` option from the pipeline factory.
  - Add `lm: CactusLM` (the Gemma 4 instance — already there from D2).
  - The pipeline's tick: `audioChunk → lm.complete({ audio, messages })` → emit utterance + dispatch any function calls into the dispatcher's staged buffer.
  - Topic-change handler stays the same; it still triggers the text-only commit-review pass.

- [ ] **Update `staging.ts`** — was: text-in → tool calls out. Now: it's no longer the staging entry point (audio→staging now happens inside `pipeline.ts`'s direct LM call). Either delete `staging.ts` or repurpose it as a thin "convert `result.functionCalls[]` into `ToolStagedPayload[]`" formatter. The team lead's existing 3-tier `extractLocalAnalysis` parser is largely obsolete — Gemma 4's `functionCalls` field is structured already.

- [ ] **Wire the audio source.** The mic stream comes from `react-native-webrtc`'s `getUserMedia` (added in Phase B). Get the local PCM via the WebRTC `MediaStream` → `MediaRecorder` chain or via Speechmatics's two-way-audio (already vendored in sample-app) — pick whichever exposes raw Int16 PCM at 16kHz most cleanly. Reuse sample-app's existing mic permission + capture logic in `App.tsx` if possible (it already uses `useExpoTwoWayAudioEventListener` + `onMicrophoneData` callback with PCM bytes).

- [ ] **Update the in-call UI's TranscriptPane**: wire `result.response` from each Gemma 4 call as the local-side transcript line. Peer transcripts still arrive via the cloud event stream (same as before — peer's iPhone runs its own Gemma 4 and POSTs utterance events).

- [ ] **Drop CactusSTT model loading from the app's startup**: removes a chunk of memory pressure and shaves first-launch time. Sample-app's `LOCAL_STT_MODEL` constant in `models.ts` becomes unused on the agent path. Leave it in place if any debug screen still uses it; otherwise delete the constant + Moonshine weight-load.

### Verification (Phase D3 specific)

- [ ] **One-shot audio probe (laptop, before iPhone build):** `cactus run google/gemma-4-E2B-it --audio path/to/sample.wav --prompt "Transcribe verbatim, then list any tools to call from: [check_inventory, update_todo]"` — captures the actual structure of `functionCalls` Gemma 4 emits when given audio. Document this in a DEC. (If `cactus run` doesn't accept `--audio` from CLI, do the probe via a tiny Python script using the Cactus Python SDK with the same audio.)
- [ ] **Sample-app smoke (after build):** with `LOCAL_LM_MODEL=google/gemma-4-E2B-it`, speak the salmon line into the iPhone mic. Console should show `result.response` containing recognizable transcript text + a `functionCalls[]` for `check_local_inventory`. If `functionCalls[]` is empty but the transcript is correct, the prompt format needs work — iterate the system prompt.
- [ ] **Latency check:** time the round-trip from `audio chunk arrived` → `staged tool card visible in UI`. Target: <1.5s for a 3-5s audio chunk on iPhone (the blog's 0.3s/30s figure is the model alone; React Native bridge + UI render adds overhead).

### Trade-offs vs. STT+LLM split

| Aspect | STT+LLM (D2 only) | Multimodal Gemma 4 (D3) |
|---|---|---|
| Models loaded on iPhone | Moonshine STT + Gemma 4 | Gemma 4 only |
| Memory footprint | ~62MB STT + 2.3GB LM | 2.3GB LM |
| Inference per chunk | 2 calls (STT then LM) | 1 call |
| Tonal/hesitation cues | lost in STT | preserved (per blog) |
| Transcript fidelity | dedicated STT model | LM-derived; quality TBD |
| Complexity | two pipelines to wire | one |
| Demo story | "on-device STT + LM" | "single multimodal model listens directly" — stronger narrative |

### Fallback (if Gemma 4 audio path doesn't work in time)

Revert to D2's STT+LLM split:
1. Set `EXPO_PUBLIC_LOCAL_LM_MODEL=google/gemma-4-E2B-it` (keeps the Gemma 4 LM)
2. Keep CactusSTT alive in `App.tsx` (don't delete the load)
3. Rewire `pipeline.ts` to take both `stt` and `lm` again (the team lead's original injection design)
4. Costs: ~62MB extra RAM, two calls per chunk, weaker demo story — but functionally complete.

This means: do D3 as an **upgrade**, not a load-bearing requirement. Phase E can proceed with either D2-only or D3 wiring; the in-call UI consumes the same `UtterancePayload` and `ToolStagedPayload` either way.

### Risks specific to audio-in

| Risk | Mitigation |
|---|---|
| `cactus-react-native` version pinned in sample-app doesn't support `audio` param | Bump version; if the new version breaks the existing patches in `$SA/patches/`, regenerate or revert (the patches were buffer-size fixes — likely still relevant) |
| Gemma 4 functionCalls format from audio differs from text-only | Same mitigation as D2: probe + add a parser tier; the cactus-react-native return type already structures functionCalls so this is mostly tolerant |
| Audio chunking introduces lag / jitter | Tune the window size; 3s with 1s overlap is a reasonable starting point. If speech crosses chunk boundaries, late-arriving function calls fire on the NEXT chunk |
| iPhone OOM with 2.3GB Gemma 4 + WebRTC + RN runtime | Monitor; fall back to FunctionGemma+Moonshine (the original D2 fallback chain) if needed |
| react-native-webrtc and Speechmatics both want exclusive mic access | Use one or the other for mic capture; route audio to both consumers in JS. Speechmatics already exposes raw PCM via `onMicrophoneData` — this is likely the easier path, with WebRTC handling only the audio-out (to peer) and audio-in (peer audio for playback) |

---

## Phase E — Wire WebRTC peer + signaling (~30 min)

- [ ] **Construct a peer via vendored RTC:**
  - `import { createPeer } from '../vendored/rtc'` in InCallScreen (or in App.tsx and pass down).
  - On call screen mount, call `createPeer({ callId, signalingUrl: 'ws://<laptop-ip>:8000/signaling/' + callId, role: 'caller' or 'callee' })`.
  - Hand the resulting `localStream` to Cactus STT for self-transcription.
  - Hand the `remoteStream` to a `<RTCView>` audio element (just for playback — don't transcribe; per R-24 each side transcribes itself).
- [ ] **Hardcode `API_BASE`** as the laptop IP (`http://192.168.x.x:8000`) in a config file. Update before each demo.
- [ ] **Implement `eventSink`** as a `fetch(API_BASE + '/calls/<callId>/events', { method: 'POST', body: ... })` for utterance events. The cloud server's WS-01 endpoints accept these.

---

## Phase F — End-to-end smoke (on device, ~15 min)

- [ ] **Rebuild + deploy:** `cd $SA && npm run ios`
- [ ] **Two-device test:**
  - iPhone (Alice) + desktop browser (Bob) — pick distinct users in the user picker.
  - Alice taps Bob in contacts → call screen opens → WebRTC peer establishes → audio flows.
  - Alice speaks: "Hey, I need salmon for tomorrow."
  - Watch the iPhone's tool panel — a staged card should appear ("considering `check_local_inventory({item: 'salmon'})`" or similar).
  - Continue through the salmon script. Verify topic-boundary commit fires the tool, card lights up green with result.
- [ ] **If it doesn't work**, debug in this order:
  1. Cloud server reachable? `curl http://<laptop-ip>:8000/users` from iPhone Safari.
  2. WebRTC peer connecting? Look for `iceConnectionState: 'connected'` in console.
  3. STT producing utterances? Check `eventSink` POSTs in cloud server log.
  4. LLM producing staged calls? Check Cactus LM call logs in iPhone console.
  5. Dispatcher state updating? Add a temporary `console.log(dispatcher.getSnapshot())` in InCallScreen.

---

## What's intentionally cut for the demo

To keep scope sane, these are **deliberately skipped** unless time permits:

- **Tools tab screen** — read-only mirror of the dashboard. Skip; not on demo path.
- **Contact CRUD on device** — use seeded Alice/Bob from the cloud server. No "add contact" flow.
- **`expo-router`** — replaced with hand-rolled `useState` screen-switcher. Saves a half-hour of router config + navigation prop drilling.
- **TanStack Query** — direct `fetch` calls. Caching not needed for one demo.
- **Two-Gemma co-resident** — superseded by the Phase D2 Gemma 4 conversion. One Gemma 4 instance now handles both staging and commit-review. If Gemma 4 doesn't fit in iPhone RAM, fall back to FunctionGemma + plain-Gemma critic per DEC-026 (revert via `EXPO_PUBLIC_LOCAL_LM_MODEL=functiongemma-270m-it`).
- **Cloud tools (`log_purchase_to_sheet`, `debug_oncall_issue`)** — local tools first; cloud tools nice-to-have if there's time.
- **Maestro / E2E automation** — manual demo dry-runs.

---

## Risk register

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| `react-native-webrtc` pod install fails on Expo 54 | medium | high | Fall back to LiveKit RN SDK; or use `react-native-webrtc-web-shim` for one side + native for the other |
| Two Cactus LMs OOM the iPhone | medium | high | Time-slice a single Gemma; reuse for both staging + critic with prompt-swap |
| WebRTC NAT traversal fails between iPhone + laptop | low | medium | Same Wi-Fi network usually fine; STUN-only config; test before demo |
| Workspace deps have nested `@cactus/*` imports the rewrite script misses | medium | low | Run `tsc --noEmit` after Phase A — fix any unresolved imports |
| Sample-app's existing `localAnalysis.ts` diverges from team lead's | high | medium | Take team lead's; sample-app's was the seed but the team lead extended it for staging/critic |
| Cloud server's `signalingUrl` shape doesn't match `@cactus/rtc` `createPeer` expectation | medium | medium | Read both contracts (vendored `rtc/peer.ts` + cloud `signaling/stub.py`) before wiring; bridge if needed |

---

## Estimated total: ~4 hours focused work

- Phase 0: 10 min (mostly waiting on Xcode)
- Phase A: 30 min (vendor + import rewrite)
- Phase B: 20 min (deps + prebuild + pod install)
- Phase C: 30 min (screen graft)
- **Phase D: 45 min (agent pipeline wiring — the demo)**
- **Phase D2: 30 min (Gemma 4 swap — replaces FunctionGemma + critic-Gemma with one Gemma 4)**
- **Phase D3: 45 min (multimodal audio: collapse Moonshine STT into Gemma 4)**
- Phase E: 30 min (WebRTC + signaling)
- Phase F: 15 min (smoke test on device)
- **Buffer: 30 min** (something will go sideways)

If you fall behind, the **drop-first list** in priority order: Tools tab → Contact CRUD → Cloud tools → Two-Gemma critic (use one Gemma) → router niceties. The in-call tool-queuing-and-firing flow is the demo and stays.
