# Cactus Hackathon PRD — On-Device Agent VOIP

## How to read this document

This is a **requirements document**, not an implementation plan. It is structured so:

1. **Subdirectory experts** (one per existing project — `voice-agents-hack`, `python-iriai-compose`, `multi-agent-demo`) each read the requirements they're tagged on and fill in the **Expert input** subsection with: their recommended approach, **explicit code references** (file paths + symbol names) into their subdirectory, gotchas, and any prerequisites.
2. The **tech lead** compiles all expert inputs into a single implementation plan, identifies gaps no expert covered (e.g., WebRTC integration, dashboard UI, OAuth setup), and assigns work.
3. **Stable checkpoints** (§3) are the verification milestones — each requirement is tagged with the checkpoint it unlocks.

Expert input subsections are intentionally empty in this draft — they're prompts, not answers.

---

## 1. Product overview

A peer-to-peer VOIP iOS app where each user has an **on-device LLM agent** that listens to the live call and fires the user's personal tools when the conversation calls for it. A small set of curated tools (Google Tasks, Calendar, local files, Sheets, etc.) can be turned on/off per user from a web dashboard. A cloud "agent SDK" server runs heavier tool workflows on stronger models. The product's distinctive claim is **accurate, well-timed tool firing** — agents stage candidate calls during a topic and commit them at topic boundaries.

A **desktop web client** is shipped alongside the iOS app to make development and demos easier without two iPhones — same UI and dispatcher logic, but with inference offloaded to cloud endpoints.

## 2. Demo target

The MVP must support either of these scenes interchangeably (same code, different tool config):

**Demo A — Buyer/Seller (salmon):**
1. Alice (buyer) calls Bob (seller).
2. Alice: "Hey, I need salmon for tomorrow."
3. Bob: "How much?"
4. Alice: "I need 15 pounds of salmon."
5. Bob's agent fires `check_local_inventory("salmon")` → "25 lbs in stock" appears in Bob's in-call notification panel.
6. Bob: "OK, $7/lb works."
7. Alice: "Great, thanks Bob."
8. Topic ends. Alice's agent commits two staged tools: `update_local_todo("buy salmon", done)` and cloud `log_purchase_to_sheet("salmon", 15, 7)` — a row appears in Google Sheets.

**Demo B — On-call engineers:**
- Cloud tool: `debug_oncall_issue(error_text, hypothesis)` returns a draft RCA from a stronger model.
- On-device tool: `create_google_calendar_event(...)` schedules the post-mortem.

Both demos showcase: on-device tools (wow factor), cloud tools (heavier reasoning), and the topic-boundary commit pattern.

## 3. Stable checkpoints

Three named checkpoints. Each is an opportunity to put a working slice in your hands so you can verify your local setup and feel the product, while implementers continue on the next slice. **These are not the build sequence** — they are verification milestones that may be reached out of order.

### CP1 — "It calls."
**What works:** Two clients (iPhone ↔ desktop, or desktop ↔ desktop) can place and accept a call. Audio flows both ways. Hang up works. Cloud signaling endpoint is up. Contacts list is populated enough to pick someone to call.
**What does NOT:** No transcription. No agent. No tools. No notification panel.
**How you verify:** Open the desktop client in two browser tabs (or one tab + iPhone), pick different users, place a call, talk, hang up. Success = clean two-way audio.
**Why it matters:** Confirms WebRTC + signaling + cross-platform parity before any agent complexity is layered in.

### CP2 — "It understands."
**What works:** CP1 plus live transcript pane on both sides showing both speakers' words. Agent loop produces *staged* tool calls visible in a debug panel ("agent is considering `check_local_inventory({item: 'salmon'})`"). Topic-change events stream from the cloud and update a visible topic label.
**What does NOT:** Tools are not actually executed. No commit-on-topic-change logic — staged calls just accumulate.
**How you verify:** Run the salmon script. Watch the staged-tool panel populate as you speak. You're testing *intent recognition* in isolation.
**Why it matters:** The product's central claim is accuracy. This is where you measure it without the noise of real side effects.

### CP3 — "It acts."
**What works:** CP2 plus topic-boundary commit logic fires (or discards) staged calls. Local tools mutate device state; cloud tools execute via iriai-compose and return results into the notification panel. Dashboard "Calls" page shows transcript + tool-fire timeline.
**What does NOT:** Stretch items only — group calls, live dashboard view.
**How you verify:** Run both demo scripts end-to-end. Verify Sheets row, todo file, calendar event, RCA draft.
**Why it matters:** This is the demo. If CP3 holds, you can ship.

## 4. Architecture summary

```
┌─── iOS app (RN) ──┐    ┌── Desktop web client ─┐
│ react-native-     │    │ Browser WebRTC        │
│   webrtc          │    │                       │
│ Cactus STT (local)│    │ STT via cloud /stt    │
│ Cactus LLM (local)│    │ LLM via cloud /llm    │
│ Tool dispatcher   │    │ Tool dispatcher       │
│ In-call UI        │    │ In-call UI            │
└────────┬──────────┘    └───────────┬───────────┘
         │ utterance / tool / topic events       │
         │ (WebSocket, append-only)              │
         └────────────────┬──────────────────────┘
                          ▼
┌────────────── Cloud server (FastAPI) ──────────────┐
│ • WebRTC signaling                                 │
│ • Conversation event store + projections           │
│   (lifted from multi-agent-demo)                   │
│ • Topic projection → broadcasts topic_changed      │
│ • Cloud tool runner (iriai-compose workflows)      │
│ • /infer/stt and /infer/llm for desktop client     │
│ • Tool registry, per-user config, contacts         │
│ • Dashboard backend (REST)                         │
└──────────────────┬─────────────────────────────────┘
                   ▼
┌──── Dashboard (Next.js, web) ────┐
│ • User picker (no auth)           │
│ • Tool catalog: enable/disable    │
│ • Contacts                        │
│ • Call history: transcript + tool │
│   timeline                        │
└───────────────────────────────────┘
```

### Existing pieces and where they map

| Existing | Likely role |
|---|---|
| `voice-agents-hack/sample/sample-app/` | Starting point for the iOS RN client. Already wires Cactus STT + LLM + permissions. |
| `voice-agents-hack/cactus/python/` | On-device STT + LLM bindings. FunctionGemma already configured in `src/config/models.ts`. |
| `voice-agents-hack/sample/sample-server/` | Starting point for the cloud server. Already wires iriai-compose workflows with Claude/Codex backends + fallback registry. |
| `multi-agent-demo/src/mafia/engine.py`, `workers.py`, projections | Conversation event-sourcing + topic modeling lifted into cloud server. |
| `python-iriai-compose/iriai_compose/` | Workflow library underneath cloud tool runner. |

---

## 5. Requirements

Each requirement has a stable ID, an owner expert (or experts), and an empty **Expert input** block to be filled in. Add code references using the form `path/to/file.py:symbol_name` so the tech lead can jump to them.

**Experts:**
- **VAH** — `voice-agents-hack` expert (Cactus, RN sample app, sample server pattern)
- **IRIAI** — `python-iriai-compose` expert (workflow library)
- **MAD** — `multi-agent-demo` expert (event store, projections, topic modeling, FastAPI room service)
- **TL** — tech lead (synthesizes, owns gaps)

---

### A. Call transport & signaling

#### R-01: P2P WebRTC audio between two clients
**What:** Two clients (iOS ↔ iOS, iOS ↔ desktop, desktop ↔ desktop) can establish a peer connection and exchange bidirectional audio. Hang-up cleanly tears down.
**Acceptance:** Clean two-way audio for ≥30 seconds, no audible drops at LAN distance.
**Checkpoint:** CP1
**Experts:** TL (likely fully owned by tech lead — no existing component covers WebRTC).
**Expert input:**
> _TBD — TL to fill: choice of `react-native-webrtc` version, ICE/STUN config, peer connection lifecycle, edge cases on iOS (background audio session, mic permission interplay)._

#### R-02: Cloud signaling endpoint
**What:** FastAPI WebSocket endpoint `/signaling/{call_id}` blindly relays offer/answer/ICE JSON messages between the two participants. The relay additionally tracks minimal call state as a side effect: first peer join → `call_started` event (status `ringing`), second peer join → state flips to `connected`, either peer disconnect → `call_ended`. The state live only inside the relay; authoritative history is the event store (R-12).
**Acceptance:** Two clients negotiate via the endpoint and reach `connected`. The event store contains `call_started` and `call_ended` for every call; `connected` transition is observable via a `call_state_changed` projection derived from the event log (no separate event kind required).
**Checkpoint:** CP1
**Experts:** VAH (FastAPI patterns from `sample-server`), MAD (WebSocket room patterns from `service.py`).
**Expert input — VAH:**
> _TBD — VAH to fill: how to extend `sample/sample-server/sample_server/app.py` cleanly. Auth handling? CORS for desktop?_

**Expert input — MAD:**
> _TBD — MAD to fill: relevant patterns from `multi-agent-demo/src/mafia/service.py` (room broadcast, connection management). Can the existing room abstraction host signaling, or is signaling its own thing?_

---

### B. Audio & transcription

#### R-03: ~~Dual-stream STT on iOS (on-device)~~ — **SUPERSEDED BY R-24**
**Status:** Obsolete. Kept for ID stability. Neither stock `react-native-webrtc` nor `@speechmatics/expo-two-way-audio` exposes a remote `RTCAudioTrack` audio sink to JS, so literal dual-stream on iOS is not feasible within hackathon scope. See R-24 for the replacement architecture.

#### R-24: "Each side transcribes itself" architecture (supersedes R-03 dual-stream on iOS)
**What:** Each client runs STT only on its local microphone. Utterances are emitted with `speaker: "self"` into the cloud event store (R-12); both clients subscribe to the call's event stream and render both speakers' utterances. No client ever runs STT on a remote WebRTC audio track.
**Why:** Stock `react-native-webrtc` does not expose a JS-accessible audio sink on `RTCAudioTrack` — a PR to add one was rejected, issue #1552 was closed as not-planned. Patching libwebrtc is hackathon-hostile; tapping mixed output via `AVAudioEngine` is unreliable. Resolves PRD §8 open question on `RTCAudioTrack` ingestion.
**Acceptance:** Both speakers' utterances appear in the transcript pane within ~1–2s of speaking (self-local within ~1s; peer via event-stream RTT).
**Checkpoint:** CP2
**Experts:** VAH (sender-side STT + event publish), TL (subscriber-side render + event-stream plumbing).
**Expert input — VAH:**
> _Resolved via `implementation-research-vah.md` §R-03 and `implementation-research-web-audio.md` §R-03 (path 1, recommended). Single `CactusSTT` instance on mic only; reuse `App.tsx:197-209` `onMicrophoneData` handler + `chunkQueueRef`/`processQueuedChunks` pattern. Factor into `makeStreamProcessor({sttRef, speakerLabel, onConfirmedDelta})` so desktop can reuse. Emit `utterance` event on each `confirmed` delta from `src/lib/streamingTranscript.ts:appendTranscriptDelta`._

#### R-04: Dual-stream STT on desktop (cloud-backed)
**What:** Desktop client streams both audio tracks (chunked, ~500ms) to `POST /infer/stt`; same `{speaker, text, ts}` shape comes back. Same downstream event flow as R-03.
**Acceptance:** Desktop transcript pane behaves identically to iOS.
**Checkpoint:** CP2
**Experts:** TL (browser audio capture + chunking), VAH (server-side `/infer/stt` implementation).
**Expert input — VAH:**
> _Resolved via `implementation-research-vah.md` §R-04 + §R-13. Wrap `cactus/python/src/cactus.py:cactus_stream_transcribe_*` under a thin FastAPI handler; lazy-download Moonshine-base weights at lifespan-startup via `ensure_model`. Fallback to OpenAI Whisper cloud API (degrades to full-utterance mode; no streaming). Both `POST /infer/stt` and the streaming `/infer/stt/ws` (R-25) take `{call_id, speaker, stream_id}` in their request body / first frame — identical session-key convention, so the server's stream-handle table is shared across both._

#### R-25: Streaming `/infer/stt/ws` WebSocket (augments R-04)
**What:** `/infer/stt/ws` WebSocket endpoint for streaming STT alongside (not replacing) the `POST /infer/stt` endpoint declared in R-04. Accepts Int16 PCM frames at 16 kHz mono; sends back partial transcripts (`{confirmed, pending, confidence}`) per chunk. First message opens the session with `{call_id, speaker, stream_id, sample_rate}` — same session-key convention as R-04's POST so the same stream-handle table handles both.
**Why:** Chunked POST carries per-request overhead (CORS preflight, connection setup even with keep-alive) that jeopardizes the R-04 "~1s to transcript" acceptance. Every reference streaming-STT implementation (whisper_streaming_web, pipecat's `FastAPIWebsocketTransport`, Amazon Transcribe) uses WebSocket. POST stays as the non-streaming fallback path.
**Acceptance:** Desktop client sends 500ms PCM frames; partial transcripts return within ~300ms of frame arrival. Same `{speaker, text, ts}` utterance shape as R-04 once a segment is finalized.
**Checkpoint:** CP2
**Experts:** VAH (WebSocket wrap over `cactus/python/src/cactus.py:cactus_stream_transcribe_*`), TL (desktop `AudioWorkletNode` → WebSocket client).
**Expert input — VAH:**
> _Resolved via `implementation-research-web-audio.md` §R-04 and `implementation-research-vah.md` §R-13. Maintain `stream_id → handle` map; `asyncio.Lock` per session; uvicorn `--workers 1`. Frontend reference: `MediaStreamAudioSourceNode` → `AudioWorkletNode` → Int16 PCM @ 16kHz → WebSocket._

---

### C. Agent loop & staging

#### R-05: Agent inference tick
**What:** On each new finalized utterance and on each `topic_changed` event, run the local LLM with: rolling transcript (last N turns), current topic label, this user's enabled tools (with descriptions = trigger phrases). Output schema: `{topic_guess, staged_tool_calls: [{tool, args, rationale}]}`.
**Acceptance:** Given the salmon script, the agent produces sensible staged calls (`check_local_inventory`, `update_local_todo`, etc.) at the points the demo expects.
**Checkpoint:** CP2
**Experts:** VAH (Cactus LLM + FunctionGemma prompting on iOS), TL (server-side `/infer/llm` for desktop).
**Expert input — VAH:**
> _TBD — VAH to fill: FunctionGemma prompting patterns. How are tools currently described? Reference: `voice-agents-hack/sample-app/src/config/models.ts` and any existing function-calling examples. Token budget for the prompt? Can we get structured `staged_tool_calls` directly from FunctionGemma's `function_calls` output, or do we need a wrapper?_

#### R-06: Tool dispatcher with staging buffer
**What:** Shared dispatcher (used by both iOS and desktop) that accumulates `staged_tool_calls` per topic. Surfaces them in the in-call UI (R-17) in a "staged" muted state. On commit, executes (local) or POSTs (cloud).
**Acceptance:** Staged tools appear immediately as agent suggests them; nothing executes until R-08 fires.
**Checkpoint:** CP2 (staging visible), CP3 (commit fires execution)
**Experts:** TL.
**Expert input:**
> _TBD — TL to fill: shared TS module structure (so iOS RN and Next.js desktop both consume it), dedup strategy for repeated staged calls, idempotency for committed calls._

---

### D. Topic modeling & commit logic

#### R-07: Topic projection in cloud
**What:** Cloud server consumes the call's `utterance` events and produces a `topic_changed` event whenever it detects a topic boundary. Broadcast to both connected clients via WebSocket.
**Acceptance:** During the salmon script, topic transitions (e.g., "introducing need" → "negotiating quantity" → "closing") emit `topic_changed` events with reasonable labels and timing.
**Checkpoint:** CP2
**Experts:** MAD (this is the central reuse from multi-agent-demo).
**Expert input — MAD:**
> _TBD — MAD to fill: which projection / worker in `multi-agent-demo` does topic analysis (`workers.py`? `engine.py`?). What signals does it use? Is it usable as-is or does the underlying Mafia-game framing need stripping out? Sensitivity tuning knobs? Reference exact files and class names._

#### R-08: Topic-boundary commit
**What:** When a `topic_changed` event arrives, the dispatcher reviews staged calls accumulated during the just-ended topic. For each: re-prompt the LLM with the resolved topic and the staged call → `{commit | discard | defer}`. Commits execute; discards drop silently; defers carry into the next topic's buffer (max 1 topic of carry).
**Acceptance:** In a script where the user contradicts themselves mid-topic ("salmon... actually, tuna"), the stale staged call is discarded; the relevant one commits at topic end.
**Checkpoint:** CP3
**Experts:** TL (logic), VAH (commit-review prompt design).
**Expert input — VAH:**
> _TBD — VAH to fill: prompt template for the commit-review pass, examples that demonstrate accurate discard/commit decisions._

#### R-26: Commit-review runs on a second on-device Gemma (narrows R-08)
**What:** The R-08 commit-review pass runs on a **second, non-function-calling** Gemma model loaded alongside FunctionGemma in the same Cactus runtime — start with Gemma-3 270M base, optionally step up to Gemma-3/4 1B if memory permits. FunctionGemma-270M-IT (the R-05 staging agent) is not used for the critic pass.
**Why:** FunctionGemma is tuned to emit `<start_function_call>...<end_function_call>` envelopes, not free-JSON `{commit|discard|defer}` judgments; web-cactus research flags free-JSON output as FunctionGemma's weakest mode. A plain Gemma at comparable size is the right tool for the critic. On-device model choice preserves the product's on-device claim — commit-review is not routed to the cloud except as a stretch-only backstop.
**Acceptance:** On-device commit-review delivers `{decision, confidence, reason}` within ~1s per staged call and correctly discards the "salmon → tuna" contradiction. Target configuration: two Gemmas co-resident. Fallback configuration (if day-1 benchmarks show OOM/throttle on target hardware): time-slice a single Gemma across staging + critic by swapping prompts. Either configuration satisfies acceptance.
**Checkpoint:** CP3
**Experts:** VAH.
**Expert input — VAH:**
> _Resolved via `implementation-research-web-cactus.md` §R-08 + `implementation-research-vah.md` §R-08. Clone `src/lib/localAnalysis.ts` → `src/lib/commitReview.ts`. Define `REVIEW_STAGED_CALL_TOOL` with args `{decision: 'commit'|'discard', confidence, reason}` (add `defer` after CP2 is green). One-shot negative example in the prompt. Reasoning-field-first-then-decision ordering. If dual-resident OOMs on target hardware, time-slice a single Gemma across staging + critic by swapping prompts (accept reload latency). Cloud escalation via `BackendRegistry` is a stretch backstop only._

---

### E. Tool execution

#### R-09: On-device tool execution (local-state only)
**What:** In-process tools that only touch device-local state. No network, no OAuth. MVP set: `update_local_todo(item, status)`, `check_local_inventory(item)`. Storage: JSON file via `expo-file-system` on iOS, `idb-keyval` in the desktop browser tab.
**Acceptance:** Both tools execute synchronously when committed; results are visible in the in-call panel within ~1s and persist across app restarts.
**Checkpoint:** CP3
**Experts:** TL.
**Expert input — TL:**
> _Tool registry interface lives in `packages/dispatcher/src/tools/local.ts` — uniform `{name, kind:"local", default_description, args_schema, execute(ctx, args): Promise<ToolResultPayload>}`. Platform-specific storage injected (`LocalStore` interface per `implementation-research-web-frontend.md`). Google Tasks/Calendar that the original PRD draft placed on-device have moved to R-10: they run server-side as direct Google API calls, not via RN Google Sign-In + on-device OAuth, because server-side keeps the auth surface to one place and doesn't require linking a native module into the RN app._

#### R-10: Cloud tool execution
**What:** `POST /tools/{tool_name}/invoke` with `{call_id, user_id, args, conversation_context}`. Server handler parses args, executes the tool, returns `{status, result, summary}`. Tools split into two flavors by internal shape:

- **Direct API-call tools** — FastAPI handler fires the third-party API directly using a server-held credential. No iriai-compose workflow, no LLM in the loop. MVP: `log_purchase_to_sheet(item, qty, unit_price)` (Google Sheets API via service account), `add_to_google_tasks(title, notes?)` (Google Tasks API with the invoking user's stored refresh token), `create_google_calendar_event(title, start, end, attendees?)` (Google Calendar API, same auth). The agent tick (R-05) and commit-review (R-26) on the client side are what produced the args; the server just plumbs them into Google. Per-user OAuth tokens live in a server-side `user_google_tokens` table (populated once, out-of-band, by a one-time browser redirect from the dashboard — pre-run for the two demo users before demo day).
- **LLM-reasoning tools** — cloud tool whose *result* is an LLM output, wired through `iriai_compose.Workflow` + `ClaudeAgentRuntime` (R-22). MVP: `debug_oncall_issue(error_text, hypothesis?)` — multi-phase RCA workflow.

**Acceptance:** All four cloud tools complete end-to-end within ~5s of commit. Direct API tools return in <1s after the Google round-trip; the LLM-reasoning tool returns within ~5s for a typical RCA draft.
**Checkpoint:** CP3
**Experts:** IRIAI (LLM-reasoning tool workflow), VAH (Claude runtime wiring via R-22), TL (direct API tools + OAuth plumbing).
**Expert input — IRIAI:**
> _Workflow shape for `debug_oncall_issue` per `implementation-research-iriai.md` MVP tool 2: triage → investigate → parallel validate → draft. Direct API tools do not need workflows — a plain FastAPI handler with a Pydantic args model, a Google client call, and a response mapper is sufficient._

**Expert input — VAH:**
> _Wire `ClaudeAgentRuntime` via R-22 (iriai_build_v2 runtimes) for the LLM-reasoning tool only. Direct API tools bypass the runtime entirely._

**Expert input — TL:**
> _One-time OAuth: small dashboard page `/oauth/google/start` → Google consent redirect → `/oauth/google/callback` stores the refresh token against the chosen `user_id` in SQLite. Pre-run for both demo users in a test window; refresh tokens last 7 days in Testing publishing mode (PRD §8 risk). Sheets uses a service account (no per-user token); Tasks/Calendar use the per-user refresh token to mint access tokens on demand (`google-auth` library's `Credentials.from_authorized_user_info`)._

#### R-22: Cloud `AgentRuntime` wiring for iriai-compose workflows
**What:** Cloud tool workflows (R-10) execute on `iriai_build_v2.runtimes.claude.ClaudeAgentRuntime` and `iriai_build_v2.runtimes.codex.CodexAgentRuntime`, imported from `~/src/iriai/iriai-build-v2/src/iriai_build_v2/runtimes/`. Extend `sample-server`'s `vendor_paths.ensure_repo_paths()` (currently adds only `python-iriai-compose` to `sys.path`) to also add `iriai-build-v2/src`. Do **not** modify `python-iriai-compose` — it remains untouched.
**Why:** `python-iriai-compose` ships `AutoApproveRuntime` + `TerminalInteractionRuntime` only; the Claude / Codex runtimes that `examples/claude_code_review.py` imports are in the sibling `iriai-build-v2` project, where they are proper `AgentRuntime` subclasses with `AgentSession` / `SessionStore` and Claude Agent SDK integration. Sample-server's existing `CLIWorkflowRuntime` (a thin `AgentRuntime` adapter over `BackendSession`) stays as a lightweight option, but cloud tool workflows prefer the `iriai_build_v2` runtimes for structured output + session continuity.
**Acceptance:** `DefaultWorkflowRunner(runtimes={"agent.claude": ClaudeAgentRuntime(...), "agent.codex": CodexAgentRuntime(...), "auto": AutoApproveRuntime()})` runs both MVP cloud tool workflows (R-10) end-to-end; cloud-tool FastAPI handler returns `{status, result, summary}`.
**Checkpoint:** CP3
**Experts:** IRIAI (runtime wiring into `DefaultWorkflowRunner`), VAH (`vendor_paths` extension + FastAPI handler shape).
**Expert input — IRIAI/VAH:**
> _Resolved via `implementation-research-iriai.md` R-10 notes (originally flagged as a gap). Imports: `from iriai_build_v2.runtimes.claude import ClaudeAgentRuntime; from iriai_build_v2.runtimes.codex import CodexAgentRuntime`. Handler shape: per-request `Feature(id=f"{call_id}:{tool_name}:{ts}", workspace_id="cloud", metadata={user_id, args})` → seed `runner.stores["call"].put("conversation_context", ...)` → `runner.execute_workflow(tool_workflow, feature, state)`._

#### R-11: Tool catalog and per-user config
**What:** Six tools registered in two registries (`app/src/tools/` for on-device, `cloud_server/tools/` for cloud) with uniform metadata (`name`, `kind`, `default_description`, `args_schema`). Per-user config table `{user_id, tool_name, enabled, trigger_override}`. App fetches its tool list at call start.
**Acceptance:** Toggling a tool off in the dashboard removes it from the next call's prompt; trigger-override changes are reflected in the tool's description.
**Checkpoint:** CP3
**Experts:** TL.
**Expert input:**
> _TBD — TL to fill: registry interface, dashboard ↔ catalog sync mechanism._

---

### F. Cloud server infrastructure

#### R-12: Conversation event store + projections
**What:** Append-only `Event` log per call. Event kinds: `utterance`, `topic_changed`, `tool_staged`, `tool_committed`, `tool_discarded`, `tool_result`, plus call lifecycle (`call_started`, `call_ended`). Projections rebuild: call summary, transcript, tool timeline. Storage: SQLite for the hackathon.
**Acceptance:** Replaying a call's events deterministically rebuilds its dashboard view.
**Checkpoint:** CP2 (utterance + topic events), CP3 (tool events)
**Experts:** MAD.
**Expert input — MAD:**
> _TBD — MAD to fill: lift instructions for `engine.py`, `workers.py`, projections. What's reusable vs. Mafia-specific? Reference: `multi-agent-demo/src/mafia/engine.py:EventEnvelope`, projections under `multi-agent-demo/src/mafia/`. Is the in-memory event log adequate or do we need persistence from day one?_

#### R-23: Persistent SQLite-backed event log from day one (resolves R-12 open question)
**What:** `PersistentEventLog(EventLog)` subclass of MAD's `multi-agent-demo/src/mafia/event_log.py:EventLog` that writes each event row to SQLite (keyed by `(call_id, seq)`) before notifying subscribers. `wait_for_events` semantics unchanged. On server startup, any calls with no `call_ended` event are marked failed; their events stay queryable for the dashboard.
**Why:** R-12 acceptance ("replaying a call's events deterministically rebuilds its dashboard view") and R-21 (call history page) both require durable storage. MAD's in-memory log dies with the process, which makes both acceptance tests fail. Resolves R-12's explicit open question on in-memory-vs-persistence.
**Acceptance:** After a server restart, `GET /calls/:id` rebuilds the dashboard view identically to pre-restart; `R-21` call-history list shows all completed demo calls.
**Checkpoint:** CP2 (utterance + topic events persisted), CP3 (tool events persisted)
**Experts:** MAD.
**Expert input — MAD:**
> _Resolved via `implementation-research-mad.md` §R-12 ("Is in-memory adequate or do we need persistence? Persistence from day one."). Smallest footprint: subclass `EventLog.append` to insert one row, then super. `EventEnvelope` (`messages.py:571-578`) gains a required `call_id` field so rows partition cleanly. SQLite schema: `events(call_id TEXT NOT NULL, seq INTEGER NOT NULL, event_id TEXT PRIMARY KEY, subject TEXT, ts TEXT, correlation_id TEXT, causation_id TEXT, payload JSON, UNIQUE(call_id, seq))`. `seq` is assigned per-call monotonically inside `PersistentEventLog.append` under a per-call `asyncio.Lock` (or SQLite's own transaction isolation with `SELECT COALESCE(MAX(seq),0)+1 FROM events WHERE call_id=?`); no migrations framework needed for the hackathon._

#### R-27: Event envelope + payload schemas v1
**What:** A single canonical set of typed payload schemas for every event kind in the system, shared between Python (`cloud_server/events/schemas.py` — Pydantic) and TypeScript (`packages/api-types/src/events.ts` — Zod). Pinned on day 0; no other work writes events until this lands. The event envelope is MAD's `EventEnvelope` (`multi-agent-demo/src/mafia/messages.py:571`) with a required `call_id` field added (per R-23). Payload shapes:
  - `UtterancePayload`: `{speaker: "self"|"peer", text, confirmed: bool, ts_started, ts_ended}`
  - `TopicChangedPayload`: `{topic_id, label, prev_topic_id?, confidence}`
  - `ToolStagedPayload`: `{staging_id, tool, args, rationale, kind: "local"|"cloud"}`
  - `ToolCommittedPayload`: `{staging_id, tool, args}`
  - `ToolDiscardedPayload`: `{staging_id, reason}`
  - `ToolResultPayload`: `{staging_id, status, result, summary}`
  - `CallStartedPayload`: `{caller_id, callee_id}`
  - `CallEndedPayload`: `{reason: "hangup"|"error"|"timeout"}`
  
  `staging_id = sha256(call_id + topic_id + tool + canonical_args_json)[:12]`. Every tool event carries the same `staging_id` so the dashboard (R-21) correlates staged→committed/discarded/result without ambiguity. The seq field is DB-assigned monotonically per-call by R-23's SQLite writer.
**Acceptance:** (a) `packages/api-types/src/events.ts` and `cloud_server/events/schemas.py` both exist and export the same shapes; (b) a simple round-trip test (`pytest` round-trips a Pydantic envelope through JSON → TS Zod parse → back to Python) passes; (c) every event-emitting or event-consuming surface (iOS emitter, desktop emitter, cloud topic projection, dispatcher, cloud tool handlers, dashboard renderer) imports from one of these two files — no inline object literals.
**Checkpoint:** CP2 (utterance + topic + call lifecycle), CP3 (tool events).
**Experts:** MAD (envelope + call lifecycle + topic), TL (dispatcher-side tool events + `staging_id`), VAH (utterance shape for STT emitters).
**Expert input — MAD + TL + VAH:**
> _New requirement surfaced by technical-coherence review (interface gaps 1, 4, 5 + "biggest technical hole"). Without a pinned schema on day 0, CP2 integration is where five people discover they each built against a different dict. MAD authors the file; TL and VAH sign off on their respective payload shapes within a day of the file landing._

#### R-13: Inference proxy endpoints (`/infer/stt`, `/infer/llm`)
**What:** Two FastAPI endpoints that wrap Cactus Python so the desktop client has parity with the iOS on-device path. Both should accept the same prompts/inputs the iOS client uses, return the same shapes.
**Acceptance:** Desktop client behavior is observably identical to iOS for a scripted demo run.
**Checkpoint:** CP2
**Experts:** VAH.
**Expert input — VAH:**
> _Resolved via `implementation-research-vah.md` §R-13. Warm both models at FastAPI `lifespan` startup (NOT lazy — `cactus_init` is hundreds of ms). Global `asyncio.Lock` around the LLM handle; per-session lock for STT. Uvicorn `--workers 1`. **Wire shapes (pinned for iOS/desktop parity):** `/infer/llm` accepts the exact `{messages, options, tools}` that `CactusLM.complete` takes on iOS — see `sample/sample-app/src/lib/localAnalysis.ts:buildLocalAnalysisRequest` — and returns `{response, functionCalls?, thinking?, timeToFirstTokenMs, totalTimeMs, confidence?, cloud_handoff?}` — the exact `CactusLMCompleteResult` shape. Desktop reuses iOS's `extractLocalAnalysis` 3-tier parser unchanged. `/infer/stt` + `/infer/stt/ws` (R-25) share `{call_id, speaker, stream_id}` session keys; both return `{confirmed, pending, confidence}` per chunk and the same `utterance` event on finalization. Fallback: OpenAI Whisper for STT (non-streaming), Claude haiku via `ClaudeBackend` for LLM (per-use-case adapters only — no generic passthrough)._

#### R-14: User, contact, tool, call REST APIs (dashboard backend)
**What:** Standard CRUD for `User`, `Contact`, `UserToolConfig`. Read endpoints for `Call` list and per-call detail (with rebuilt projections). No auth — `user_id` passed as a query param or header.
**Acceptance:** Dashboard can drive all its views from these endpoints.
**Checkpoint:** CP3 (full set), but `Contact` list needed for CP1.
**Experts:** TL.
**Expert input:**
> _TBD — TL to fill: SQLite schema, endpoint list, Pydantic response shapes._

---

### G. iOS app screens

The iOS app has exactly three screens for the MVP. A minimal tab/stack navigator is fine. User picker is a one-time choice on app launch (no login).

#### R-15: Contacts screen
**What:** List of contacts for the current user (display name only). Tap a contact → places a call (transitions to In-Call screen). "Add contact" form (name + peer user_id) — minimal, can be a modal.
**Acceptance:** A user can see their contacts, add a new one, and start a call from this screen.
**Checkpoint:** CP1
**Experts:** TL.
**Expert input:**
> _TBD — TL to fill: navigation structure choice (React Navigation? Expo Router?), state management for the active user._

#### R-16: Tools screen
**What:** Read-only view of the current user's enabled tools. Each row shows: tool name, kind (on-device vs cloud), trigger description (the text passed to the LLM). A "Manage in dashboard" link/note clarifies that toggling happens on the web.
**Acceptance:** A user can confirm at a glance which tools their agent will consider during a call.
**Checkpoint:** CP2
**Experts:** TL.
**Expert input:**
> _TBD — TL to fill: data fetch from `/users/{id}/tools`, rendering layout._

#### R-17: In-call screen
**What:** Active during a call. Three regions:
1. **Call header** — peer name, call duration, hang-up button.
2. **Live transcript pane** — both speakers' utterances in turn order, scrolling, speaker-labeled.
3. **Tool notification panel** — staged calls appear muted/grey with `tool_name(args)`; on commit, they light up with the result; discarded calls fade out. Visible throughout the call (no flash, no auto-dismiss). No TTS, no auto-injection of tool results into the audio.

Optional debug toggle to show topic labels and rationale text inline.
**Acceptance:** All three regions populate during the salmon demo; the user can read tool status without taking the phone away from their ear.
**Checkpoint:** CP1 (header + hang-up), CP2 (transcript + staged), CP3 (commit + result rendering)
**Experts:** TL.
**Expert input:**
> _TBD — TL to fill: layout (split view? bottom sheet?), keep-awake handling, audio session config so the speaker stays loud while the screen shows the panel._

---

### H. Desktop web client

#### R-18: Desktop parity client
**What:** Next.js (or similar) browser app. Same three screens as iOS (Contacts, Tools, In-Call). Browser-native WebRTC (`RTCPeerConnection`). Audio capture for `/infer/stt`, prompt POST for `/infer/llm`. Same shared dispatcher (R-06) and tool registry (R-09 for local, R-10 for cloud — note: "local" tools on desktop run in the browser tab).
**Acceptance:** Desktop ↔ iOS call works end-to-end at CP3.
**Checkpoint:** CP1 (call works), CP2 (transcript + staged), CP3 (commit + result)
**Experts:** TL.
**Expert input:**
> _TBD — TL to fill: framework choice, how to share dispatcher TS code with the RN app (a small `packages/` workspace?), browser limitations on local file ops (`update_local_todo`, `check_local_inventory` need a different storage backend in browser — IndexedDB?)._

---

### I. Dashboard

#### R-19: Tool config page
**What:** Pick a user → see all six tools with checkboxes (enabled/disabled) and editable trigger description text. Save persists to `UserToolConfig` (R-14).
**Acceptance:** Toggling a tool off and starting a new call removes it from the agent's prompt.
**Checkpoint:** CP3
**Experts:** TL.
**Expert input:**
> _TBD — TL to fill: form UX, validation._

#### R-20: Contacts page
**What:** CRUD for current user's contacts. Same data the iOS Contacts screen reads.
**Acceptance:** Adding a contact in the dashboard makes them callable from the iOS app immediately on next refresh.
**Checkpoint:** CP1
**Experts:** TL.

#### R-21: Call history page
**What:** List of past calls (caller, callee, duration). Click → per-call view with full transcript + interleaved tool-fire timeline (staged → committed/discarded → result). Same view serves debug and product use cases.
**Acceptance:** After running a demo, the dashboard call view shows the entire conversation and every tool decision.
**Checkpoint:** CP3
**Experts:** TL.

---

## 6. Out of scope (for the MVP)

- Real auth, multi-org, sharing
- Group calls (>2 participants) — stretch goal only
- Tool authoring UI (tools are added by writing code)
- TTS / agent speaking out loud
- Auto-injecting tool results into the call audio
- TURN server / NAT traversal beyond same-network or public STUN
- Android client
- Production hardening (rate limits, retries beyond fallback, error UX polish)

## 7. Stretch goals (only if MVP is solid)

- Group calls — `multi-agent-demo`'s room model already supports >2 participants.
- Live dashboard view of an in-progress call.
- Tool-result follow-up: agent suggests a spoken phrase based on the tool result (still no TTS — just shown to user).
- In-app tool toggle (currently dashboard-only).

## 8. Open questions / risks

- **Cactus inference latency on iPhone** for FunctionGemma at the cadence we need. Measure early.
- **Two Gemmas co-resident on iPhone** (FunctionGemma staging + plain Gemma critic, per R-26). Memory + thermals unmeasured. Benchmark day 1; fall back to time-slicing a single Gemma if needed.
- ~~**STT on remote stream** — can Cactus STT ingest a WebRTC `MediaStreamTrack` without re-encoding?~~ **Resolved by R-24:** each side transcribes itself; peer transcripts flow through the event stream. No remote-track capture.
- **Topic detection sensitivity** — too coarse → tools fire late; too fine → tools fire constantly. Expose a knob and tune.
- **Google OAuth setup** for Tasks / Calendar / Sheets is the most boring time-sink. Server-side only (per R-09/R-10 revision): one OAuth client (Web type, Testing publishing, two demo Gmails as test users), one service account for Sheets. Refresh tokens for Tasks/Calendar last 7 days in Testing mode — re-consent on demo morning if >7 days since setup.

## 9. Implementation plan (TO BE FILLED BY TECH LEAD)

After all expert inputs are filled in, the tech lead compiles:
- Concrete sequence of work, including any prerequisites the experts surfaced.
- Gap items (anything not covered by an expert subdirectory — at minimum: WebRTC integration, dashboard UI framework, OAuth setup, shared TS dispatcher package).
- Owner per requirement.
- Risk mitigations and a CP-by-CP demo dry-run plan.

A suggested skeleton sequence (refine after expert input):

1. Cloud server skeleton (R-02, R-12, R-13, R-14 minimal; R-23 persistent log).
2. Desktop web client + iOS call shell (R-01, R-15, R-17 partial). **→ CP1 reachable.**
3. Self-mic STT on both sides (R-24, R-04 with R-25 streaming WS) + agent loop with staging (R-05, R-06) + topic projection (R-07). **→ CP2 reachable.**
4. Topic-boundary commit with second on-device Gemma (R-08, R-26) + on-device tools (R-09) + cloud tools (R-10 via R-22 iriai_build_v2 runtimes) + per-user config (R-11). **→ CP3 reachable.**
5. Dashboard pages (R-19, R-20, R-21). Demo polish.

Note: R-22, R-23, R-24, R-25, R-26 were added after the research phase; see `plan.md` for the full owners table and sequenced work breakdown.
