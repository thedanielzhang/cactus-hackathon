# Implementation plan

## Reliability note

In-repo approaches are strongly preferred over web-discovered alternatives: the three subprojects under `voice-agents-hack/`, `python-iriai-compose/`, and `multi-agent-demo/` contain already-working code that we will lift, rename, and compose. Every time a web-research recommendation competed with an in-repo pattern, we chose the in-repo one unless it had a concrete defect (spelled out in the relevant section). Web research is the authority only for things no subproject covers: WebRTC integration, browser audio capture, Google API auth, the two frontends, and the commit-review prompt pattern. Lift-and-shift is the dominant mode; hackathon time is the binding constraint.

## Owners

> **Load note.** TL is nominal owner of 14+ requirements in this table, including WebRTC transport, the shared dispatcher, on-device local tools, the entire desktop client, all three dashboard pages, and the in-call UI. That is two-people's work for a hackathon week. Scope is locked (user held the pragmatism-review cuts), so the mitigation is to pull in a frontend delegate who takes R-15, R-16, R-17 (iOS screens), R-18 (desktop client), and R-19/20/21 (dashboard pages). TL retains R-01, R-06, R-09, R-11, R-14 + the TL-owned design decisions. Without that split, expect CP3 to slip by ~2 days.

| R-XX | Title | Owner | Primary source |
|---|---|---|---|
| R-01 | P2P WebRTC audio | TL | `implementation-research-web-webrtc.md` |
| R-02 | Cloud signaling endpoint | VAH + MAD | `implementation-research-vah.md`, `implementation-research-mad.md` |
| R-03 | ~~Dual-stream STT on iOS~~ (superseded by R-24) | — | — |
| R-04 | Dual-stream STT on desktop | TL + VAH | `implementation-research-web-audio.md`, `implementation-research-vah.md` |
| R-05 | Agent inference tick | VAH | `implementation-research-vah.md` |
| R-06 | Tool dispatcher with staging | TL | `implementation-research-web-frontend.md` |
| R-07 | Topic projection | MAD | `implementation-research-mad.md` (web-topic supplementary) |
| R-08 | Topic-boundary commit | TL + VAH | `implementation-research-vah.md`, `implementation-research-web-cactus.md` |
| R-09 | On-device tool execution (local-state only) | TL | (plan, below) |
| R-10 | Cloud tool execution (direct API + LLM-reasoning split) | IRIAI + VAH + TL | `implementation-research-iriai.md`, `implementation-research-vah.md`, `implementation-research-web-google.md` |
| R-11 | Tool catalog + per-user config | TL | (plan, below) |
| R-12 | Event store + projections | MAD | `implementation-research-mad.md` |
| R-13 | `/infer/stt` + `/infer/llm` | VAH | `implementation-research-vah.md` |
| R-14 | Dashboard REST APIs | TL | (plan, below) |
| R-15 | Contacts screen (iOS) | TL | `implementation-research-web-mobile.md` |
| R-16 | Tools screen (iOS) | TL | `implementation-research-web-mobile.md` |
| R-17 | In-call screen (iOS) | TL | `implementation-research-web-mobile.md` |
| R-18 | Desktop parity client | TL | `implementation-research-web-frontend.md` |
| R-19 | Dashboard tool config | TL | `implementation-research-web-frontend.md` |
| R-20 | Dashboard contacts | TL | `implementation-research-web-frontend.md` |
| R-21 | Dashboard call history | TL | `implementation-research-web-frontend.md` |
| R-22 | Cloud `AgentRuntime` wiring (iriai_build_v2) | IRIAI + VAH | `implementation-research-iriai.md` |
| R-23 | Persistent SQLite event log | MAD | `implementation-research-mad.md` |
| R-24 | "Each side transcribes itself" (supersedes R-03) | VAH + TL | `implementation-research-web-audio.md`, `implementation-research-vah.md` |
| R-25 | Streaming `/infer/stt/ws` | VAH + TL | `implementation-research-web-audio.md`, `implementation-research-vah.md` |
| R-26 | Commit-review on second on-device Gemma | VAH | `implementation-research-web-cactus.md`, `implementation-research-vah.md` |
| R-27 | Event envelope + payload schemas v1 | MAD (+ TL, VAH sign-off) | (day-0 deliverable; coherence-review gap) |

## Sequenced work breakdown

Work is grouped into swimlanes that can run in parallel. `[R-XX]` tags the requirement advanced; `→ CPn` flags the checkpoint the step unlocks.

### Phase 0 — prerequisites (day 0, half day)

0.1. Build `libcactus.dylib` via `cactus build --python` on every dev machine AND on the designated demo machine. Hard prereq for R-04/R-13 — `cactus/python/src/cactus.py:9-18` raises on import if absent. Demo machine is a Mac (the repo has no prebuilt Linux `.so`); if the demo has to run on Linux, budget a day to cross-build. Verify on day 0 by running the server locally and hitting `/health` — not on demo morning. [blocks R-04, R-13]
0.2. Create one Google Cloud project. Enable Tasks, Calendar, Sheets APIs. Create: (a) **one** Web OAuth client (Testing publishing, two demo Gmails as test users) — used server-side for Tasks + Calendar; no iOS OAuth client since R-09 is local-state only; (b) one service account JSON key for Sheets. Create the demo Sheet and share it with the service-account email as Editor. Capture Sheet ID. Pre-run each demo user through the server's OAuth consent flow once so refresh tokens land in SQLite ahead of demo day. [blocks R-10 Google tools] (`implementation-research-web-google.md`)
0.3. Adopt pnpm workspace with `apps/mobile`, `apps/desktop`, `apps/dashboard`, `packages/dispatcher`, `packages/api-types`. Keep `packages/dispatcher` framework-free — no React, no RN, no Next imports. [unblocks R-06, R-18] (`implementation-research-web-frontend.md` §Option A)
0.4. Pin versions: `react-native-webrtc@124.0.7`, `@config-plugins/react-native-webrtc`, Expo SDK 55; Next.js 15 App Router; `websockets>=12` / `uvicorn[standard]>=0.30` in the server. [ship-or-lose risk flagged in every doc]
0.5. **Event schemas v1** [R-27]. MAD authors `cloud_server/events/schemas.py` (Pydantic) and `packages/api-types/src/events.ts` (Zod) in one sitting. TL signs off on `ToolStaged/Committed/Discarded/Result` + `staging_id`; VAH signs off on `Utterance` shape. **Blocks** all event-emitting / consuming work: iOS STT emit (R-24), desktop STT emit (R-04/R-25), cloud topic projection (R-07), dispatcher (R-06), cloud tool hooks (R-10), dashboard renderer (R-21). Do not start those until 0.5 is merged.
0.6. **Fixture replay path**. VAH drops `server/tests/fixtures/salmon.jsonl` — a pre-recorded sequence of `utterance` events from the salmon script. Server gains `--replay=<path>` flag that pushes fixtures into the event log on startup. Unblocks TL's CP2 frontend work (dispatcher, in-call UI, dashboard) when VAH is blocked on Cactus or the dylib build. [stub-ability — coherence review]

### Phase 1 — CP1 "It calls." (days 1–2)

Goal: clean two-way audio, hang-up, across iOS↔desktop and desktop↔desktop.

1.1. **Cloud server skeleton**. Extend `voice-agents-hack/sample/sample-server` in place. Add `sample_server/signaling.py` with a two-peer relay (blind offer/answer/ICE forwarding) that additionally tracks minimal in-memory call state: first join → emit `call_started` (status `ringing`); second join → transition `connected`; either disconnect → emit `call_ended`. Mount inside `create_app` (`sample/sample-server/sample_server/app.py:create_app`). Add `CORSMiddleware` and WebSocket deps to `pyproject.toml`. Borrow `ChatRoomService.handle_socket` accept→receive_json→finally pattern conceptually (`multi-agent-demo/src/mafia/service.py:178`); do NOT inherit from `ChatRoomService` — it drags in AppConfig/ConversationEngine coupling. [R-02 → CP1]
1.2. **Event store spine**. Under new `sample_server/events/`, rewrite `event_log.py` + `bus.py` from MAD (`multi-agent-demo/src/mafia/event_log.py:EventLog`, `multi-agent-demo/src/mafia/bus.py:SubjectBus`) with `call_id` added to `EventEnvelope` (`multi-agent-demo/src/mafia/messages.py:EventEnvelope`). Emit `call_started`/`call_ended` from signaling. Wire a `PersistentEventLog(EventLog)` that writes each append row to SQLite before notifying (MAD expert's recommendation). [R-12 partial → CP1]
1.3. **REST skeleton**. Pydantic models + SQLite tables for `User`, `Contact`, `UserToolConfig`, `Call`. `GET /users`, `GET /users/:id/contacts`, `POST /users/:id/contacts`. [R-14 partial, R-20 backend → CP1]
1.4. **Desktop client shell**. Next.js 15 App Router. Routes `/contacts`, `/tools`, `/call/[id]`. Plain `RTCPeerConnection` inside `"use client"` with `useRef` + `useEffect` cleanup. `stun:stun.l.google.com:19302` only. Hang-up: `getSenders().forEach(s => s.track?.stop()); pc.close()`. (`implementation-research-web-webrtc.md` §R-18) [R-01, R-18, R-20 UI → CP1]
1.5. **iOS call shell**. In `voice-agents-hack/sample/sample-app`, adopt Expo Router (if sample already uses React Navigation, stay there). Add `react-native-webrtc` via the config plugin (requires `expo-dev-client` — Expo Go stops working). Info.plist: `NSMicrophoneUsageDescription`, `UIBackgroundModes = [audio, voip]`. Set `RTCAudioSessionConfiguration` with `DefaultToSpeaker | AllowBluetooth` in `AppDelegate` pre-WebRTC init. `InCallManager.start({media: 'video'})` on in-call mount. (`implementation-research-web-mobile.md` §R-17 audio-session) [R-01, R-15, R-17 header → CP1]

**CP1 dry-run**: see checklist below.

### Phase 2 — CP2 "It understands." (days 3–5)

Goal: live transcript both sides, agent staged tool calls visible, topic label visible.

2.1. **STT strategy: each side transcribes itself.** (`implementation-research-web-audio.md` §Notes 1; PRD §8 open question resolved.) Dodges the iOS remote-`RTCAudioTrack` capture problem entirely. Both clients publish `utterance{speaker:"self"}`; both clients render both speakers' utterances from the server event stream. This is the single biggest simplification vs. the PRD's literal reading.
2.2. **iOS STT (self-mic only)**. One `CactusSTT` instance on mic only (`sample/sample-app/App.tsx:197-209` `onMicrophoneData` + `chunkQueueRef`/`processQueuedChunks`). Factor into `makeStreamProcessor({sttRef, speakerLabel, onConfirmedDelta})` per VAH. Reuse existing config `streamTranscribeStart({confirmationThreshold:0.99, minChunkSize:32000, language:'en'})` verbatim. Emit `utterance` event (`speaker:"self"`, R-27 `UtterancePayload` shape) to the server on each `confirmed` delta via `src/lib/streamingTranscript.ts:appendTranscriptDelta`. Peer utterances arrive back via the event-stream subscription (R-24) — iOS never touches the remote WebRTC audio track. Any prior "AVAudioEngine teeing" or remote-track-STT code is superseded. [R-24 → CP2]
2.3. **Desktop STT**. Tee local mic through `MediaStreamAudioSourceNode` → `AudioWorkletNode` → Int16 PCM @ 16kHz → **WebSocket** to `/infer/stt/ws` (prefer WS over POST per web-audio §R-04; raise with VAH). Do NOT attempt to transcribe the remote track. [R-04 → CP2]
2.4. **`/infer/stt` + `/infer/llm`**. New `sample_server/inference/{stt.py,llm.py}`. FastAPI lifespan warms `SttEngine` (`UsefulSensors/moonshine-base`) and `LlmEngine` (`functiongemma-270m-it`). Use `ctypes` via `cactus/python/src/cactus.py:cactus_init/complete/stream_transcribe_*`. Global `asyncio.Lock` per model. Uvicorn `--workers 1`. Session map keyed by `stream_id`. Fallback: Whisper cloud for STT, Claude via existing `ClaudeBackend` (`sample-server/sample_server/backends.py:256`) for LLM. Pin same model IDs as iOS (`sample/sample-app/src/config/models.ts:3,14`) to preserve parity. [R-13 → CP2]
2.5. **Agent inference tick**. Reuse FunctionGemma `tool-as-schema` pattern from `sample/sample-app/src/lib/localAnalysis.ts:LOCAL_ANALYSIS_TOOL` exactly. Define `STAGE_CALLS_TOOL` with args `{topic_guess, staged_tool_calls:[{tool,args,rationale}]}`. `temperature:0, topK:1, forceTools:true, enableThinking:false, /no_think` prefix — all load-bearing. `stopSequences:['<start_function_response>','<|im_end|>','<end_of_turn>']`. Keep 3-tier extraction pipeline (`extractLocalAnalysis`) for fragile tool-call output. FunctionGemma `developer` role + "You are a model that can do function calling with the following functions" opener is non-optional (web-cactus §R-05). **Demo-reliability note:** given FunctionGemma's weak zero-shot accuracy (BFCL Simple 61.6%), make `analyzeTranscriptHeuristically` the **primary** path for the scripted demos — hardcode the salmon/on-call trigger phrases; let FunctionGemma decorate with rationale + tie-break on ambiguous turns. The heuristic primary is what we demo from; the model is the over-the-top reliability layer. Adapter: VAH owns `src/lib/staging.ts` exporting a function that returns the R-27 `ToolStagedPayload` shape verbatim — dispatcher consumes only that, never raw FunctionGemma envelopes. [R-05 iOS → CP2]
2.6. **Topic projection**. Start with **MAD's existing pipeline** pruned: reuse `AnalyzerInputSnapshot`/`AnalyzerReply`/`TopicSummary`/`TopicShift`/`reconcile_topics` + `PromptPolicy.analyzer_prompt` (`multi-agent-demo/src/mafia/policies.py:314`), keyed by `call_id` not `agent_id`. Drop the per-agent `AgentConfig` scaffolding. Subscribe to `utterance` events (pattern from `multi-agent-demo/src/mafia/workers.py:ImprovedAgentWorkflowRunner.on_logged_event`) and debounce ~1–2s. Topic-shift signal is `TopicShift.shifted == True` from `AgentTopicAnalyzerWorker` (`multi-agent-demo/src/mafia/workers.py:381`). If accuracy is poor on the salmon script, bolt on the embedding-sliding-window detector as a parallel vote (web-topic A1). Expose a single sensitivity knob mapped to the percentile threshold. **Demo-reliability backstop:** wire a debug keyboard shortcut (desktop client) and a hidden tap target (iOS in-call screen) that emits a manual `topic_changed` event. If the live detector is under- or over-firing on stage, the presenter advances topics by hand — the rest of the pipeline is indifferent to the source of the event. [R-07 → CP2]
2.7. **Shared dispatcher (R-06)**. In `packages/dispatcher`: pure-TS `Dispatcher` that accepts utterance/topic/staged events and emits render state. `useSyncExternalStore` wrapper on both RN and desktop. Dedup staged calls by `(tool, canonical_args_hash)`; commit idempotency by `(call_id, topic_id, tool, canonical_args_hash)`. Dispatcher consumed by in-call screens on both platforms. [R-06 staging → CP2]
2.8. **In-call UI**. Zustand `useCallStore` (one utterances array, staged/committed/discarded arrays, topic). `FlatList` with `maintainVisibleContentPosition` on iOS for transcript. `expo-keep-awake` via `useKeepAwake()`. [R-17 transcript + staged → CP2]

### Phase 3 — CP3 "It acts." (days 6–8)

Goal: commit-on-topic-change fires local + cloud tools, Sheets row + todo + calendar + RCA all working, dashboard call-history view.

3.1. **Commit-review pass**. New `src/lib/commitReview.ts` cloned from `localAnalysis.ts`. Runs on a **second on-device Gemma model** (non-function-calling; start with Gemma-3 270M base, step up to 1B if memory allows) loaded alongside FunctionGemma in the same Cactus runtime — FunctionGemma is the staging agent, plain Gemma is the critic. Prompt: `{decision:'commit'|'discard', confidence, reason}` (start 2-option, add `defer` only if CP2 is green). One call per staged call, serialized. One-shot negative example in the prompt (salmon→tuna contradiction). Reasoning-field-first-then-decision ordering (web-cactus §R-08). Day-1 benchmark: two Gemmas co-resident on iPhone 13 — memory + thermals unmeasured (web-cactus open question). If dual-resident fails, time-slice a single Gemma across staging and critic roles. Cloud Claude escalation is a stretch-only backstop, not the default. [R-08, R-26 → CP3]
3.2. **On-device tools** (local-state only). `update_local_todo` (RN: `expo-file-system`; web: `idb-keyval`). `check_local_inventory` (same backends). No network, no OAuth, no native-module linking. Google Tasks / Calendar have moved to R-10 cloud-side — see 3.3. [R-09 → CP3]
3.3. **Cloud tools** — split by internal shape.

   **Direct API-call tools** (no LLM, no iriai-compose). Plain FastAPI handlers under `cloud_server/tools/direct/`. One file per tool. Shape: Pydantic args model → Google client call → `ToolResultPayload`. Each uses `runner.services["..."]` only insofar as it's convenient to keep the Google clients singleton-loaded at startup.
   - `log_purchase_to_sheet` → `sheets.values().append()` with the service-account creds (snippets in web-google §R-10).
   - `add_to_google_tasks` → `POST https://tasks.googleapis.com/tasks/v1/lists/@default/tasks` with a per-user access token minted from `user_google_tokens.refresh_token`.
   - `create_google_calendar_event` → `POST .../calendars/primary/events` same auth.
   Auth plumbing (TL): one-time dashboard OAuth redirect (`/oauth/google/start` → `/oauth/google/callback`) writes `user_google_tokens(user_id, refresh_token, scopes)` to SQLite. `google-auth`'s `Credentials.from_authorized_user_info` + `.refresh()` mints a fresh access token per invocation.

   **LLM-reasoning tool** (uses iriai-compose + Claude runtime). Under `cloud_server/tools/reasoning/`:
   - `DebugOncallIssueWorkflow`: phases Triage → Investigate → parallel Validation → DraftRCA (`implementation-research-iriai.md` MVP tool 2). Extend `sample-server/sample_server/vendor_paths.py:ensure_repo_paths` to add `~/src/iriai/iriai-build-v2/src` to `sys.path`, then `from iriai_build_v2.runtimes.claude import ClaudeAgentRuntime` + `from iriai_build_v2.runtimes.codex import CodexAgentRuntime`. **Instantiate a fresh `DefaultWorkflowRunner(runtimes={"agent.claude": ..., "agent.codex": ..., "auto": AutoApproveRuntime()})`** — do NOT reuse `VoiceNoteTriageService`'s `CLIWorkflowRuntime` path. `CLIWorkflowRuntime` stays wired in `VoiceNoteTriageService.__init__` untouched (legacy). Do not modify `python-iriai-compose`.

   Both flavors share the `POST /tools/{tool_name}/invoke` endpoint; the handler dispatch table routes by tool name to either a direct handler or a workflow runner. All return `{status, result, summary}`. [R-10, R-22 → CP3]
3.4. **Tool catalog + per-user config**. Two registries (`apps/mobile/src/tools`, `cloud_server/tools`) with uniform metadata. `GET /users/:id/tools` returns the merged view from `UserToolConfig`. Dashboard mutates via `PUT /users/:id/tool-config`. App fetches at call start and snapshots into `useCallStore` so the Tools tab stays accurate mid-call (`implementation-research-web-mobile.md` §R-16 gotcha). [R-11, R-14 remainder → CP3]
3.5. **Dashboard**. Fork `Kiranism/next-shadcn-dashboard-starter`. Three routes: `/dashboard/users/[userId]/tools` (shadcn Switch + Textarea per tool, TanStack Query), `/dashboard/users/[userId]/contacts` (shadcn DataTable + Dialog), `/dashboard/users/[userId]/calls/[callId]` (parts-array view modeled after Vercel AI SDK `useChat` parts / LangChain agent-chat-ui; sort by `(ts, seq)`; correlate staged↔committed/discarded by `staging_id`). [R-19, R-20, R-21 → CP3]
3.6. **Commit render + event emission**. Dispatcher emits `tool_staged`, `tool_committed`, `tool_discarded`, `tool_result` events into the event log (`Phase.on_start`/`on_done` hooks in `iriai_compose/workflow.py:38-46` are clean injection points for the cloud path; the on-device path writes directly via a REST append). In-call panel "lights up" staged→committed with result rendered inline. [R-17 commit render → CP3]

## TL-owned design decisions

### R-01 — WebRTC transport

Use `react-native-webrtc@124.0.7` on iOS via `@config-plugins/react-native-webrtc` (Expo dev client, not Expo Go), browser-native `RTCPeerConnection` on desktop, Unified Plan only, `stun:stun.l.google.com:19302` single ICE server. Add `UIBackgroundModes = [audio, voip]`. Let `react-native-webrtc` own `AVAudioSession` — do not call `setCategory` from app code. **Rejected:** libs like `simple-peer` / `peerjs` that ship their own signaling protocol; we already control both ends and want the signaling message shape to flow through the event store. Source: `implementation-research-web-webrtc.md`.

### R-06 — Shared dispatcher

`packages/dispatcher` is framework-free pure TS, no React / RN / Next imports. Platform differences injected (local-tool storage, fetch). Both clients subscribe via `useSyncExternalStore`. All event and payload types imported from `packages/api-types` (R-27) — `ToolStagedPayload`, `ToolCommittedPayload`, `ToolDiscardedPayload`, `ToolResultPayload`, `UtterancePayload`, `TopicChangedPayload`. No inline object literals anywhere in the dispatcher surface. Dedup staged calls by `(tool, canonical_args_hash)`; commit idempotency keyed off `staging_id = sha256(call_id + topic_id + tool + canonical_args_json)[:12]` (R-27 definition) — same value stamped on every tool event so the dashboard (R-21) and log replay (R-23) correlate staged→committed/discarded/result without ambiguity. **Rejected:** Solito (its value prop is shared navigation, which we don't need), `react-native-web` single-tree (monorepo dependency hoisting pain for no UI reuse). Source: `implementation-research-web-frontend.md` §Option A.

### R-09 — On-device tool execution (local-state only)

On-device means *device-local state only* — no network, no OAuth on the device. `update_local_todo` and `check_local_inventory` read/write a small JSON blob via `expo-file-system` on iOS and `idb-keyval` on the desktop browser. Google Tasks / Calendar, which the original PRD put on-device, moved to R-10 (direct API calls from the server). **Rejected:** the original "per-device OAuth via `@react-native-google-signin/google-signin` + Keychain" path — it required linking a native module into the RN app, a second OAuth client for iOS, and a parallel browser-OAuth flow for desktop parity. One server-side auth surface is strictly simpler. Tools are direct API calls, not agent-mediated invocations — they don't need an LLM in the loop just to fire a Google API. Source: `implementation-research-web-google.md`, user direction.

### R-11 — Tool catalog

Single Pydantic-typed registry per side (`apps/mobile/src/tools`, `cloud_server/tools`) exporting `{name, kind, default_description, args_schema}`. Server merges the per-user override table onto the default registry at `GET /users/:id/tools`. App fetches at call start and snapshots into `useCallStore`. **Rejected:** a runtime plugin system — PRD §6 marks tool authoring UI out of scope, so compile-time registration is enough. (No dedicated research doc; plan item.)

### R-14 — Dashboard REST

FastAPI routers mounted on the same `create_app` factory as signaling/inference (`sample-server/sample_server/app.py`). SQLite schema: `users(id, display_name)`, `contacts(id, owner_id, peer_id, display_name)`, `user_tool_configs(user_id, tool_name, enabled, trigger_override)`, `calls(id, caller_id, callee_id, started_at, ended_at, status)`. No auth; `user_id` via query param. Pydantic response models. **Rejected:** Postgres (overkill), per-endpoint Pydantic DTO generation (hand-authored is faster at this scale). Source: `implementation-research-web-frontend.md` R-20 API contract + `implementation-research-mad.md` gotcha 7.

### R-15 — Contacts screen

Expo Router with tabs (`(tabs)/contacts`, `(tabs)/tools`) + modal stack for `call/[callId]` and `add-contact`. FlatList + Zustand user store + TanStack Query for server data. **Rejected:** classic React Navigation (use only if the sample app already has it; migration isn't worth it for 3 screens). Source: `implementation-research-web-mobile.md` §R-15.

### R-16 — Tools screen

Read-only FlatList from `GET /users/:id/tools`, rendering `tool_name`, a `kind` badge, and `trigger_description`. Call-start snapshots the list into `useCallStore`; during a call, the tab reads from the store to reflect what the agent is actually using. **Rejected:** inline toggles (PRD constrains toggling to the dashboard). Source: `implementation-research-web-mobile.md` §R-16.

### R-17 — In-call screen

Expo Router full-screen modal with `gestureEnabled: false`. Three stacked regions: header (peer name, duration, big red hang-up), `FlatList` transcript with `maintainVisibleContentPosition`, staged/committed tool panel (ScrollView, low cardinality). Transcript pane renders **both** self and peer utterances from a single source: the call's cloud event stream (R-12/R-23) filtered on `kind == "utterance"`, sorted by `(ts_started, seq)`, speaker-labeled from `UtterancePayload.speaker` ("self" rendered right-aligned, "peer" left-aligned). There is no separate "local STT for me, cloud subscription for them" split — the self-side emitter publishes into the event log too (R-24), and the UI reads everything from the stream. This keeps both-side rendering identical on iOS and desktop. Zustand `useCallStore` holds the materialized view. `useKeepAwake()` hook. `RTCAudioSessionConfiguration` with `DefaultToSpeaker | AllowBluetooth` in `AppDelegate`; `InCallManager.start({media:'video'})` on mount — `'video'` is the documented way to force speaker + disable proximity so the user can see the panel. **Rejected:** CallKit integration (PRD out-of-scope), bottom-sheet presentation (hang-up must always be visible), local-STT-as-primary rendering path for the self side (double-rendering race between local confirmed deltas and the event-stream round-trip). Source: `implementation-research-web-mobile.md` §R-17.

### R-18 — Desktop parity client

Next.js 15 App Router, client-side only. `"use client"` everywhere WebRTC touches. Three routes mirroring iOS. `idb-keyval` for local-tool state. `MediaStreamAudioSourceNode` + `AudioWorkletNode` at 16 kHz Int16 PCM, streamed via WebSocket to `/infer/stt/ws`. `fetch` POST for `/infer/llm`. Imports `@cactus/dispatcher`. Same-origin deployment with the dashboard if possible. **Rejected:** Vite (we need Next.js for the dashboard anyway); `MediaRecorder` / Opus (chunk boundaries unreliable cross-browser; AudioWorklet → raw PCM is deterministic); remote-track STT (dropped in favor of "each side transcribes itself"). Source: `implementation-research-web-frontend.md` §R-18.

### R-19 — Tool config page

`shadcn/ui` + Tailwind + TanStack Query + `react-hook-form` + `zod`. One card per tool with `<Switch>` and `<Textarea>` for trigger-override; single "Save" button `PUT /users/:id/tool-config`. **Rejected:** Mantine (credible, but shadcn integrates better with Next.js App Router and we're already on it), Chakra (slower, less momentum). Source: `implementation-research-web-frontend.md` §R-19.

### R-20 — Contacts page

shadcn `<DataTable>` (TanStack Table) + `<Dialog>` modal for add/edit. TanStack Query with optimistic updates. Column set: name, peer_user_id, actions. **Rejected:** inline-edit row (simpler dialog ships faster). Source: `implementation-research-web-frontend.md` §R-20.

### R-21 — Call history page

List view (shadcn DataTable) + detail view modeled as a single flat `parts[]` array sorted by `(ts, seq)`: `utterance | topic_changed | tool_staged | tool_committed | tool_discarded`. Match `tool_staged`↔`tool_committed`/`tool_discarded` via `staging_id`. Tool args rendered as plain `<pre>` JSON (shiki is overkill for MVP). **Rejected:** LangSmith-style run-tree view (too rich for a hackathon); component mutation on commit (cleaner to render a fresh "committed" card). Source: `implementation-research-web-frontend.md` §R-21.

## Demo dry-run checklist

### CP1 — "It calls."

1. Start FastAPI (`uvicorn --workers 1`); expect `/health` → 200, signaling websocket route registered, CORS middleware active.
2. Open two desktop tabs at `/contacts` → different users → tap each other → **expect** clean two-way audio for ≥30s, no drops.
3. Hang up on one side → **expect** both sides tear down cleanly, `call_ended` event appears in SQLite.
4. Repeat with iPhone dev-client ↔ desktop **on a physical iPhone** (simulator audio routing is unrepresentative). **Expect:** audio through the loud speaker without the user pulling the phone away; mic still captures the user's speech (`DefaultToSpeaker` + `InCallManager.start({media:'video'})` verified). If audio routes to the earpiece or the mic stops capturing when the speaker activates, this is the audio-session collision risk — fix before declaring CP1 done.
5. Add contact from the iOS add-contact modal → **expect** it appears in the dashboard Contacts page on next refresh.

### CP2 — "It understands."

1. Start a call. Run the salmon script, line by line.
2. **Expect** local utterances appear in the transcript pane within ~1s on the speaker's own device (streamed from `/infer/stt/ws` on desktop, local `CactusSTT` on iOS).
3. **Expect** peer utterances arrive via the event-stream subscription (R-24) and render within ~1–2s (WebSocket + server-side publish latency). Verify both sides see both speakers.
4. **Expect** desktop `/infer/stt/ws` sends back partial transcripts (`{confirmed, pending, confidence}`) per 500ms PCM frame within ~300ms of arrival (R-25) — watch the DevTools WebSocket frames to confirm pending-tail updates before the segment is finalized.
5. **Expect** the staged-tool debug panel (R-06 staging buffer) fills with `check_local_inventory({item:"salmon"})` after "I need 15 pounds of salmon." Each staged row shows the agent's rationale text (R-05 `staged_tool_calls[].rationale`). `update_local_todo(...)` + `log_purchase_to_sheet(...)` accumulate as Alice commits the purchase.
6. **Expect** a topic label updates from the cloud (R-07 `topic_changed` broadcast) as negotiation transitions ("introducing need" → "negotiating quantity" → "closing"). No tools have executed yet.
7. Fire `topic_changed` manually once by nudging the sensitivity knob; **expect** the dispatcher does not auto-commit (CP2 is staging-only).
8. Fire `topic_changed` via the presenter-override keyboard shortcut and confirm the pipeline is indifferent to the source (CP2 signs off only when this backstop works — CP3 commit logic is gated on topic events flowing reliably, so a flaky detector at CP2 is a CP3 blocker we must catch now, not at CP3 dry-run).
9. **Expect** every event on the wire validates against the R-27 schemas: add an assertion in the server's event-bus subscriber that Pydantic-parses each envelope and crashes loudly if an inline object literal slipped through — catches schema-drift before CP3.

### CP3 — "It acts."

1. Run the salmon script end-to-end.
2. At the topic boundary after "Great, thanks Bob," **expect** `update_local_todo("buy salmon", done)` fires on Alice's device (local JSON mutates) AND `log_purchase_to_sheet("salmon",15,7)` fires server-side and **a row appears in the demo Sheet within ~3s**.
3. Run the contradiction variant ("salmon… actually, tuna"). **Expect** the commit-review pass on the second on-device Gemma (R-26 critic) discards the stale `check_local_inventory({item:"salmon"})` at topic end; only the tuna call commits. Watch the iOS debug log for two model invocations per staged call at the boundary (FunctionGemma staged, plain Gemma critic-decided).
4. Run the on-call demo: **expect** `debug_oncall_issue` runs end-to-end via the `iriai_build_v2.runtimes.claude.ClaudeAgentRuntime` wired by R-22 (check server logs for the `DefaultWorkflowRunner.execute_workflow` call routed through the `agent.claude` runtime key, not the legacy `CLIWorkflowRuntime`) and returns an RCA draft that mentions the error text. `create_google_calendar_event` books a post-mortem visible in Google Calendar.
5. **Restart the FastAPI server mid-demo-prep** (kill uvicorn, start it again). **Expect** the in-progress and completed calls from before the restart are still queryable — `GET /calls/:id` rebuilds the dashboard view identically to pre-restart; the persistent SQLite event log (R-23) has all `utterance` / `topic_changed` / `tool_*` rows with monotonic `(call_id, seq)` keys.
6. Open `/dashboard/users/[userId]/calls/[callId]` → **expect** the parts-array view shows the full interleaved timeline (utterances, topic dividers, staged→committed/discarded tool cards with results). Each `tool_staged` row is correlated with its eventual `tool_committed` or `tool_discarded` + `tool_result` via the R-27 `staging_id` — verify by reading the DOM / React devtools that the staged and committed cards share the same `staging_id` attribute, not just looking visually matched.
7. **Expect** `/infer/stt/ws` WebSocket stays open across a full ~3-minute demo call without reconnect spam — R-25's streaming path must not silently fall back to the POST path under normal load.

## Top risks

1. **Two Gemmas co-resident on iPhone** (FunctionGemma-270M staging + plain Gemma critic for R-26). Memory + thermals unmeasured on the target iPhone 13 hardware — the PRD §8 risk line is explicit. **Mitigation:** benchmark on day 1 with both models loaded and realistic tool-set prompts; if OOM/throttle, time-slice a single Gemma across staging + critic by swapping prompts (accept the reload latency hit). Cloud Claude escalation is a stretch-only backstop, not the default. Owner: VAH.
2. **R-27 event schemas not landed before CP2 integration work starts.** If any CP2-phase step (iOS STT emit, desktop STT emit, topic projection, dispatcher, dashboard renderer) begins before `packages/api-types/src/events.ts` + `cloud_server/events/schemas.py` are merged, the five surfaces each build against a different dict shape and CP2 integration day becomes debug-a-mismatched-field day. **Mitigation:** R-27 is pinned day 0, blocking. MAD authors the file; TL signs off on tool-event payloads + `staging_id`; VAH signs off on the `Utterance` shape — all three same day. No other event-emitting work begins until 0.5 is merged. Owner: MAD (+ TL + VAH sign-off).
3. **FunctionGemma-270M zero-shot tool-calling accuracy** (BFCL Simple 61.6%, Parallel Multiple 20.8%). **Mitigation:** few-shot the salmon example inside the `developer` prompt; keep the 3-tier extractor (`extractLocalAnalysis`); the heuristic fallback (`analyzeTranscriptHeuristically`) is the **primary** demo path with FunctionGemma as decorator + tiebreaker. Measure accuracy day 1.
4. **iOS audio session collision** between `react-native-webrtc`, mic STT, and speaker routing. **Mitigation:** set `RTCAudioSessionConfiguration` in `AppDelegate` before WebRTC init; `InCallManager.start({media:'video'})` on mount; do not run two mic consumers concurrently on iOS — the R-24 "each side transcribes itself" architecture already guarantees only one mic consumer per device.
5. **Cactus `libcactus.dylib` build + server cross-platform.** Dev laptops must run `cactus build --python` before any server work; if the demo machine is Linux, we need a Linux build of the dylib (there isn't one pre-built). **Mitigation:** codify the build step in day-0; demo on a Mac unless someone has a validated Linux build.
6. **Google OAuth 7-day refresh-token expiry** in Testing publishing mode. Refresh tokens minted for the two demo-user Gmails expire after 7 days — if the last consent was more than a week before demo day, `add_to_google_tasks` and `create_google_calendar_event` will 401 on first use. **Mitigation:** re-consent both demo users on demo-day morning (re-run the server's `/oauth/google/start` redirect, ~2 min total); do not promote the app to Production (that triggers a sensitive-scope review that can block the demo entirely).
7. **Topic-detection sensitivity.** MAD's projection was tuned for a mafia game; salmon/on-call topics have different cadence. **Mitigation:** start with MAD's `TopicConfig` defaults + coarse sensitivity slider; bolt on the embedding sliding-window supplementary detector (web-topic A1) as a silent sanity check; default the slider to COARSE so tools underfire rather than overfire. **Demo backstop:** wire a hidden presenter trigger (keyboard shortcut on desktop, hidden tap target on iOS) that emits a manual `topic_changed` event — if the live detector misbehaves on stage, the presenter advances topics by hand.

## Gaps / PRD additions (accepted into PRD §5)

The six items below were proposed from the research + coherence-review phases, approved by the user, and are now live in `prd.md` with full `What / Why / Acceptance / Checkpoint / Experts` blocks. Summary here for quick reference:

- **R-22: Cloud `AgentRuntime` wiring.** Use `iriai_build_v2.runtimes.claude.ClaudeAgentRuntime` + `iriai_build_v2.runtimes.codex.CodexAgentRuntime` from `~/src/iriai/iriai-build-v2/src/iriai_build_v2/runtimes/`. Extend `sample-server`'s `vendor_paths.ensure_repo_paths()` to add `iriai-build-v2/src` to `sys.path`. **Do NOT modify `python-iriai-compose`.** Sample-server's existing `CLIWorkflowRuntime` (`sample_server/agent_runtime.py:CLIWorkflowRuntime`) stays as a lightweight alternative.
- **R-23: Persistent event log from day one.** `PersistentEventLog(EventLog)` subclass overrides `append` to write one SQLite row per event; `wait_for_events` unchanged. `EventEnvelope` gains required `call_id` field. Schema: `events(call_id, seq, event_id PRIMARY KEY, subject, ts, correlation_id, causation_id, payload JSON, UNIQUE(call_id, seq))`. `seq` monotonic per-call under a per-call `asyncio.Lock`.
- **R-24: "Each side transcribes itself".** Supersedes the literal reading of R-03's "dual-stream on iOS". One `CactusSTT` instance per client on mic only; peer transcripts arrive via the event stream. Resolves §8's `RTCAudioTrack`-ingestion open question. Consequence: iOS no longer needs `AVAudioEngine` teeing or remote-track sinks; that code path is dead.
- **R-25: Streaming `/infer/stt/ws` WebSocket.** Augments R-04's POST endpoint with a WebSocket streaming path; POST remains as non-streaming fallback. First message opens the session with `{call_id, speaker, stream_id, sample_rate}` — same session-key shape as R-04 POST so the server's stream-handle table is shared.
- **R-26: Commit-review on a second on-device Gemma.** Plain Gemma-3 270M base (or up to Gemma-3/4 1B) loaded alongside FunctionGemma; critic pass runs on the plain model, not on FunctionGemma. Two-model co-residency measured day 1; time-slice fallback if OOM/throttle on target hardware.
- **R-27: Event envelope + payload schemas v1.** Single canonical typed-payload set shared between Python (`cloud_server/events/schemas.py` — Pydantic) and TypeScript (`packages/api-types/src/events.ts` — Zod). Pinned day 0; blocks all event-emitting work. Envelope is MAD's `EventEnvelope` (`multi-agent-demo/src/mafia/messages.py:571`) + required `call_id` field. Payload shapes: `UtterancePayload`, `TopicChangedPayload`, `ToolStagedPayload`, `ToolCommittedPayload`, `ToolDiscardedPayload`, `ToolResultPayload`, `CallStartedPayload`, `CallEndedPayload`. Every tool event carries the same `staging_id = sha256(call_id + topic_id + tool + canonical_args_json)[:12]`.

### Open items — PRD Expert input blocks still TBD

A technical-coherence scan of PRD §5's `Expert input` subsections: most blocks marked `TBD` in `prd.md` are in fact resolved in this plan (in either a TL-owned design decision above or the corresponding sequenced-work step). The mapping:

| PRD block (TBD in prd.md) | Resolved in plan.md | Still open? |
|---|---|---|
| R-01 (WebRTC choice, ICE, peer lifecycle) | TL-owned R-01 + Phase 1.4 / 1.5 | No |
| R-02 VAH (extending sample-server, CORS) | Phase 1.1 | No |
| R-02 MAD (room / service patterns) | Phase 1.1 (borrowed pattern, do-not-inherit note) | No |
| R-05 VAH (FunctionGemma prompting, tool-as-schema) | Phase 2.5 | No |
| R-06 TL (dispatcher structure, dedup, idempotency) | TL-owned R-06 + Phase 2.7 | No |
| R-07 MAD (projection reuse, signals, sensitivity) | Phase 2.6 | No |
| R-08 TL+VAH (commit-review prompt) | Narrowed by R-26; Phase 3.1 | No |
| R-11 (registry interface, sync) | TL-owned R-11 + Phase 3.4 | No |
| R-12 MAD (lift from engine/workers/projections; persistence?) | Phase 1.2 + R-23 (persistent day 1) | No |
| R-14 (SQLite schema, endpoints) | TL-owned R-14 + Phase 1.3 / 3.4 | No |
| R-15, R-16, R-17, R-18, R-19 (iOS/desktop/dashboard UIs) | TL-owned R-15 through R-21 | No |
| R-27 (schemas sign-off) | Phase 0.5 — **day-0 blocker, not yet merged** | **Yes — blocker** |

**Only one true open blocker remains: R-27 sign-off.** Everything else is either decided in this plan or pre-worked in a research file. R-27 must land before Phase 1's event-emission steps begin; TL and VAH sign off same-day once MAD opens the PR. No decisions are deferred to implementation — implementer can pick the plan up and start on Phase 0 today.

## Risks of fabricated references

Spot-checked 9 in-repo references (3 per in-repo research file). All 9 resolved at or within 1 line of the claimed location. No fabricated paths detected. The only "referenced but missing" symbol flagged was expected: `iriai_compose.runtimes.claude.ClaudeAgentRuntime` is imported in `python-iriai-compose/examples/claude_code_review.py:37` but that module does not exist in this checkout — IRIAI called this out explicitly, and R-22 above is our response.
