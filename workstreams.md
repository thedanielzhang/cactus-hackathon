# Workstreams

## Approach

**Spine = Draft A (17-lane maximum parallelism).** Reviewer 2 (coverage+correctness) ranked A's correctness fix-up burden at ~0.5 day vs. B's 2–3 days and C's 1.5–2 days; A has every non-R-03 R-ID in exactly one workstream, sharpest owner-profile fit to PRD expert tags (VAH, MAD, IRIAI, TL), and the most specific per-endpoint mock contracts (5/5). **Lifted from Draft C:** (a) the compressed Gantt shape — CP1 day 3 / CP2 day 6 / CP3 day 8 — because C's framing of WS-01-signaling vs. WS-02-event-log as independent lanes behind an `EventLogStub` is correct and already implicit in A's plan; (b) C's explicit day-1 OAuth pre-consent deliverable (was buried in A's WS-11); (c) C's named presenter-override backstop for topic projection. **Lifted from neither:** naming drift in C (`"utterance.event.committed"`) is rejected — flat PRD names stay. **Defect fixes applied to A:** (1) `EventEnvelope` gains explicit `kind: Literal[...]` discriminator (reviewer 2 flag); (2) WS-15 acceptance decomposed per-CP against fixture replay (was end-to-end only); (3) R-27 contract pins the self-vs-peer utterance emission path to remove the WS-06/WS-07 finalize ambiguity (self-side client-REST-appends; peer-side server-appends-on-WS-finalize — a single wire shape, two emit paths, pinned in schemas).

## Workstream table

| WS-ID | Name | R-IDs covered | Owner profile | Depends on | CP unlocked |
|---|---|---|---|---|---|
| WS-00 | Schema & contract backbone (day-0) | R-27 | Python+TS generalist, MAD-fluent | — | Prereq to all CPs |
| WS-01 | Event store + persistence | R-12, R-23 | Python backend (MAD lift) | WS-00 | CP1 (lifecycle), CP2 (utterance/topic), CP3 (tool) |
| WS-02 | Signaling + call lifecycle | R-02 | Python backend (FastAPI/WS) | WS-00, WS-01 (stub OK) | CP1 |
| WS-03 | WebRTC transport (iOS + desktop) | R-01 | RN+browser generalist | WS-02 (signaling contract) | CP1 |
| WS-04 | Dashboard REST + SQLite schema | R-14 | Python backend (CRUD) | WS-00 | CP1 (contacts), CP3 (full) |
| WS-05 | Topic projection + presenter override | R-07 | Python backend (MAD-fluent, ML-literate) | WS-00, WS-01 (stub OK) | CP2 |
| WS-06 | On-device STT + agent tick (iOS) | R-24, R-05 | RN+Cactus expert (VAH) | WS-00 | CP2 |
| WS-07 | Inference proxy + desktop STT server | R-04, R-13, R-25 | Python backend (Cactus runtime, VAH) | WS-00 | CP2 |
| WS-08 | Commit-review (second on-device Gemma) | R-08, R-26 | RN+Cactus expert (VAH) | WS-00, WS-06 (shared Cactus runtime), WS-09 (staged buffer) | CP3 |
| WS-09 | Shared dispatcher (TS package) | R-06 | TS generalist | WS-00 | CP2 (staging), CP3 (commit) |
| WS-10 | On-device tools (local-state only) | R-09 | TS generalist | WS-00, WS-09 (interface) | CP3 |
| WS-11 | Cloud direct-API tools + OAuth | R-10 (direct API half) | Python backend (Google APIs) | WS-00, WS-04 (token table) | CP3 |
| WS-12 | Cloud LLM-reasoning tool + iriai runtime | R-10 (LLM half), R-22 | Python backend (IRIAI) | WS-00, WS-11 (shared router) | CP3 |
| WS-13 | Tool catalog + per-user config | R-11 | TS + Python generalist | WS-00, WS-04, WS-10/11/12 (metadata) | CP3 |
| WS-14 | iOS app screens | R-15, R-16, R-17 | RN frontend | WS-00, WS-03, WS-09 | CP1 (header+contacts), CP2 (transcript+staged), CP3 (commit render) |
| WS-15 | Desktop parity client | R-18 | Next.js frontend | WS-00, WS-03, WS-07, WS-09 | CP1, CP2, CP3 |
| WS-16 | Dashboard pages | R-19, R-20, R-21 | Next.js frontend | WS-00, WS-04, WS-01 (projections) | CP1 (contacts page), CP3 (full) |

Total: **17 workstreams** (WS-00 + 16 implementers). Every R-ID in PRD §5 covered exactly once except R-03 (superseded).

## Critical path

Committed Gantt shape (calendar days assuming the plan.md-sized small team with a frontend delegate; WS-00 lands before any downstream lane starts):

```
Day 0 ────────── Day 1 ────────── Day 3 ────────── Day 6 ────────── Day 8
[WS-00]──>                                                                  (0.5d)
          [WS-01 event log]────>                                            (1.5d, InMemoryEventLog stub ready day 0.5)
          [WS-02 signaling]────>                                            (1d, uses WS-01 stub)
          [WS-03 WebRTC iOS+desktop]──────>                                 (2d, Expo-dev-client lift is the long step)
          [WS-04 REST+SQLite]──>                                            (1d; Contacts endpoint at CP1)
          [WS-14 iOS contacts+header]──────> [WS-14 transcript+staged]─>    ──>[WS-14 commit render]
          [WS-15 desktop shell]──> [WS-15 transcript+staged]────>           ──>[WS-15 commit render]
          [WS-16 contacts page]──>                              ──>         ──>[WS-16 tool-config+call-history]
                                  ┊
                                  ╚══════ CP1 (day 3): WS-00+01+02+03+04 contacts slice + WS-14/15 header+hangup+contacts + WS-16 contacts page
          [WS-05 topic projection]────────────>                             (3d; presenter-override endpoint ships day 2)
          [WS-06 iOS STT+tick]────────────────>                             (3d; FunctionGemma prompt-tune is the long pole)
          [WS-07 /infer proxies + /stt/ws]────>                             (3d; server lifespan warm + AudioWorklet client)
          [WS-09 dispatcher]────────>                                       (2d; replays WS-06 fixtures standalone)
          [WS-11 OAuth pre-consent] ──────────────────────────────────>     (day-1 Google Cloud + consent on demo machine, completes before day 6)
          [WS-13 tool-catalog stub]──>    [WS-13 real endpoint]──>          (stub day 1; real when WS-10/11/12 metadata land)
                                                    ┊
                                                    ╚══════ CP2 (day 6): +WS-05+06+07+09 + WS-14/15 transcript/staged panel + WS-13
          [WS-10 on-device tools]───────────────────>                       (2d; starts once WS-09 iface lands)
          [WS-11 Google direct tools]───────────────>                       (tool handlers land after OAuth)
          [WS-12 LLM-reasoning + iriai]─────────────>                       (2d; starts once WS-11 router stub is up)
          [WS-08 commit-review]──────────────────────────────>              (2d; gated on WS-06 shared Cactus runtime + day-1 dual-Gemma benchmark)
                                                                    ┊
                                                                    ╚══════ CP3 (day 8): +WS-08+10+11+12+13 real + WS-16 call-history
```

**Longest rope to CP1:** WS-00 → WS-02 (signaling via WS-01 stub) → WS-03 (iOS Expo-dev-client + react-native-webrtc install) → WS-14/15 shell. 4 links, ~3 days. Gated on WS-03's iOS native-module install (the one step that can't be faked well).

**Longest rope to CP2:** WS-00 → WS-06 (iOS STT+tick, FunctionGemma prompt-tune) → WS-09 (dispatcher) → WS-14/15 render. 4 links. Parallel chain: WS-00 → WS-07 (AudioWorklet+server wrap) → WS-09. Compression: WS-06 ships `salmon.fixtures.ts` day 2 so WS-09 and WS-14/15 develop against fixtures before real STT lands.

**Longest rope to CP3:** WS-00 → WS-06 → WS-08 (commit-review, needs WS-06's Cactus runtime + day-1 dual-Gemma benchmark green). 3 links post-CP2. Parallel: WS-10/11/12 tool execution → WS-09 wiring → WS-14/15 render; WS-16 call-history.

**Merge gates:**
- **CP1:** WS-00 + WS-01 (SQLite persistence) + WS-02 signaling + WS-03 WebRTC both clients + WS-04 `/users/:id/contacts` + WS-14 iOS header+contacts + WS-15 desktop shell + WS-16 contacts page.
- **CP2:** CP1 set + WS-05 topic events flowing (with presenter-override wired) + WS-06 iOS utterance+staged emission + WS-07 `/infer/stt/ws` and `/infer/llm` live + WS-09 dispatcher state render + WS-13 merged-view endpoint returning enabled tools + WS-14/15 transcript+staged panels.
- **CP3:** CP2 set + WS-08 commit-review decisions firing + WS-10/11/12 tool execution + WS-11 OAuth tokens live (re-consent on demo morning) + WS-16 call-history rendering correlated by `staging_id` + SQLite restart round-trip clean.

## Per-workstream detail

### WS-00 — Schema & contract backbone (day-0)

**Scope:**
- R-27: Canonical event envelope + 8 payload schemas in both Python (`cloud_server/events/schemas.py` — Pydantic) and TypeScript (`packages/api-types/src/events.ts` — Zod). `staging_id = sha256(call_id + topic_id + tool + canonical_args_json)[:12]` helper. Plus REST request/response Zod/Pydantic twins for R-14 endpoints (consumed by WS-04, WS-11, WS-13, WS-15, WS-16).
- Day-0 prereqs logistically bundled here (same PR): pnpm workspace skeleton (`apps/{mobile,desktop,dashboard}`, `packages/{dispatcher,api-types}`), version pins (`react-native-webrtc@124.0.7`, Expo SDK 55, Next 15, `uvicorn[standard]>=0.30`), `cactus build --python` smoke on Mac demo box, Google Cloud project + Web OAuth client + Sheets service account, fixture directory `packages/api-types/fixtures/events.json`.

**Inputs from other workstreams:** none (root of DAG).

**Outputs to other workstreams (concrete Python envelope with `kind` discriminator — reviewer 2 fix):**
```python
class EventEnvelope(BaseModel):
    event_id: str  # uuid4
    call_id: str
    kind: Literal["utterance","topic_changed","tool_staged","tool_committed",
                  "tool_discarded","tool_result","call_started","call_ended"]
    subject: str  # legacy MAD subject, equal to kind at runtime
    seq: int | None = None  # assigned by PersistentEventLog.append
    ts: datetime
    correlation_id: str | None = None
    causation_id: str | None = None
    payload: UtterancePayload | TopicChangedPayload | ToolStagedPayload \
           | ToolCommittedPayload | ToolDiscardedPayload | ToolResultPayload \
           | CallStartedPayload | CallEndedPayload

class UtterancePayload(BaseModel):
    speaker: Literal["self","peer"]
    text: str
    confirmed: bool
    ts_started: datetime
    ts_ended: datetime

class ToolStagedPayload(BaseModel):
    staging_id: str  # 12 hex chars
    tool: str
    args: dict[str, Any]
    rationale: str
    kind: Literal["local","cloud"]

class ToolCommittedPayload(BaseModel):
    staging_id: str; tool: str; args: dict[str, Any]

class ToolDiscardedPayload(BaseModel):
    staging_id: str; reason: str

class ToolResultPayload(BaseModel):
    staging_id: str; status: Literal["ok","error"]; result: dict[str, Any]; summary: str

class TopicChangedPayload(BaseModel):
    topic_id: str; label: str; prev_topic_id: str | None = None; confidence: float

class CallStartedPayload(BaseModel):
    caller_id: str; callee_id: str

class CallEndedPayload(BaseModel):
    reason: Literal["hangup","error","timeout"]
```
TypeScript side exports Zod schemas and derived `z.infer` types with identical names/shapes, plus `makeStagingId(call_id, topic_id, tool, args): string`.

**Emit-path contract (pinned here, closes reviewer 2 ambiguity):** `UtterancePayload{speaker:"self"}` events are client-appended via `POST /calls/:id/events` (used by WS-06 iOS and WS-15 desktop once browser STT finalizes). `UtterancePayload{speaker:"peer"}` events are NOT emitted by clients — consumers render both speakers' utterances from a single source: the call's event stream subscription (`WS /calls/:id/events/ws`, WS-01). Peer utterances land in that stream because the *other* client appended them as `speaker:"self"` on their side. No dedup logic needed across sides; each client is the sole source of its own speaker label.

**Acceptance signal:** `pytest cloud_server/tests/test_schemas_round_trip.py` and `pnpm --filter api-types test` both pass; a fixture envelope encodes in Python, parses in TS, re-encodes, parses back in Python — byte-identical. `scripts/no-inline-events.sh` CI grep fails on any `kind: "utterance"` outside the two schema files.

**Mock contract for dependents:** `packages/api-types/fixtures/events.json` — one example of every event kind. Committed day 0.

---

### WS-01 — Event store + persistence

**Scope:** R-12 (append-only log, `SubjectBus`, projections for transcript/tool-timeline/call-summary). R-23 (`PersistentEventLog(EventLog)` subclass writing each event to SQLite before notifying; `seq` monotonic per-call under `asyncio.Lock`; schema `events(call_id, seq, event_id PRIMARY KEY, subject, ts, correlation_id, causation_id, payload JSON, UNIQUE(call_id, seq))`).

**Inputs from other workstreams:** WS-00 → `EventEnvelope` and all payload types. Day 0.

**Outputs to other workstreams:**
- Python module `cloud_server.events`: `PersistentEventLog.append(envelope) -> int (seq)`, `wait_for_events(call_id, after_seq) -> AsyncIterator[EventEnvelope]`, `SubjectBus.publish/subscribe`, `projections.build_transcript(call_id)`, `build_tool_timeline(call_id)`, `build_call_summary(call_id)`.
- `WS /calls/{call_id}/events/ws?from_seq=N` — streams every `EventEnvelope` matching call to subscribed clients. Consumed by WS-09, WS-14, WS-15, WS-16.
- `GET /calls/{call_id}/events?after_seq=N` — REST replay.
- `POST /calls/{call_id}/events` with body `EventEnvelope` → `{seq}`. Client-side append for WS-06 (iOS self-utterances), WS-09 (dispatcher tool events), WS-15 (desktop dispatcher).

**Acceptance signal:** `pytest cloud_server/tests/test_event_log.py` — kill process mid-test, restart, `GET /calls/:id/events` returns every previously-appended event in seq order. SQLite file on disk.

**Mock contract for dependents:** Ship `cloud_server/events/stub.py:InMemoryEventLog` (deque + `asyncio.Event`) at day 0.5 implementing:
```python
class EventLogProtocol(Protocol):
    async def append(self, envelope: EventEnvelope) -> int: ...
    async def wait_for_events(self, call_id: str, after_seq: int = 0) -> AsyncIterator[EventEnvelope]: ...
```
so WS-02, WS-05, WS-06, WS-07, WS-11, WS-12 unblock at day 0.5 instead of waiting for SQLite.

---

### WS-02 — Signaling + call lifecycle

**Scope:** R-02 — FastAPI `/signaling/{call_id}` WebSocket that blind-relays `{type:"offer"|"answer"|"ice", sdp?|candidate?}` between two peers, tracks minimal in-memory call state, emits `CallStartedPayload` (first-join) and `CallEndedPayload` (disconnect) envelopes into the event log. `connected` is a derived projection over `(call_started, peer_count)`.

**Inputs from other workstreams:** WS-00 → `CallStartedPayload`, `CallEndedPayload`. Day 0. WS-01 → `EventLogProtocol.append` (stub OK from day 0.5).

**Outputs to other workstreams:**
- `WS /signaling/{call_id}` endpoint; server-originated `{type:"peer_joined"|"peer_left"|"peer_count", count?:number}`.
- `@cactus/api-types/signaling.ts` TS client protocol:
```ts
export type SignalingMsg =
  | { type: "offer" | "answer"; sdp: string }
  | { type: "ice"; candidate: RTCIceCandidateInit }
  | { type: "peer_count"; count: 1 | 2 }
  | { type: "peer_joined" | "peer_left" };
```
- Mount helper `cloud_server.signaling.register(app, event_log)`.

**Acceptance signal:** Two `wscat` clients connect to `/signaling/call_test`, exchange JSON frames, server relays correctly; `GET /calls/call_test/events` shows `call_started` then `call_ended` after both disconnect. No WS-03 required.

**Mock contract for dependents (WS-03):** The `SignalingMsg` union above is the full shape; WS-03 can develop against a localhost echo server from day 1.

---

### WS-03 — WebRTC transport (iOS + desktop)

**Scope:** R-01 — `RTCPeerConnection` lifecycle on iOS (`react-native-webrtc@124.0.7` via `@config-plugins/react-native-webrtc`, requires `expo-dev-client` — Expo Go stops working) and desktop (browser-native). Unified Plan. `stun:stun.l.google.com:19302`. Hang-up: `getSenders().forEach(s => s.track?.stop()); pc.close()` + close signaling WS. iOS audio session owned by `react-native-webrtc` (no app `AVAudioSession.setCategory`); `UIBackgroundModes=[audio,voip]` + `NSMicrophoneUsageDescription`; `RTCAudioSessionConfiguration` with `DefaultToSpeaker | AllowBluetooth` in AppDelegate; `InCallManager.start({media:'video'})` on in-call mount.

**Inputs from other workstreams:** WS-02 → `SignalingMsg` type + WebSocket URL.

**Outputs to other workstreams:** `packages/rtc/src/peer.ts` exporting
```ts
export function createPeer(opts: {callId: string; role: "caller"|"callee"; signalingUrl: string}):
  { pc: RTCPeerConnection; localStream: MediaStream; remoteStream$: Observable<MediaStream>; hangup(): void };
```
Consumed by WS-14 (iOS in-call) and WS-15 (desktop in-call). Single `localStream` handle is the sole mic source for both STT (WS-06 on iOS, WS-07/WS-15 on desktop) and WebRTC send.

**Acceptance signal:** Two browser tabs at `localhost:3000/call/test` exchange clean 30s audio via stub signaling server. iPhone dev-client ↔ desktop tab exchanges clean 30s with loudspeaker routing + mic still capturing (rules out audio-session collision). Hang-up tears down cleanly.

**Mock contract for dependents:** `createPeerMock({onLocalStream, onRemoteStream})` returns fake `MediaStream` with a silent tone; WS-14/WS-15 UI work develops without real WebRTC.

---

### WS-04 — Dashboard REST + SQLite schema

**Scope:** R-14 — CRUD for `users(id, display_name)`, `contacts(id, owner_id, peer_id, display_name)`, `user_tool_configs(user_id, tool_name, enabled, trigger_override)`, `calls(id, caller_id, callee_id, started_at, ended_at, status)`. No auth; `user_id` via query param. Mount into same `create_app` factory as WS-02/WS-07. Pydantic response models. Seeds `users.db` with Alice + Bob and the six tool metadata rows.

**Inputs from other workstreams:** WS-00 → REST request/response Zod/Pydantic twins. Day 0.

**Outputs to other workstreams:**
- `GET /users` → `list[UserOut]`; `GET /users/{id}`; `GET/POST/PUT/DELETE` under `/users/{id}/contacts`; `GET /users/{id}/tool-config` / `PUT /users/{id}/tool-config` (config only — merged-view endpoint owned by WS-13); `GET /users/{id}/calls`; `GET /calls/{id}` (projections rebuilt from WS-01 log).
- `GET /oauth/google/start?user_id=` + `GET /oauth/google/callback` (writes `user_google_tokens(user_id, refresh_token, scopes)` for WS-11).
- SQLite schema at `cloud_server/db/schema.sql` is single source of truth; `cloud_server/db/seeds.py` populates demo data at boot.

**Acceptance signal:** `pytest cloud_server/tests/test_rest.py` green on every endpoint; seed script runs; `curl /users` returns Alice + Bob.

**Mock contract for dependents:** `@cactus/api-types/msw/*` handlers with canned fixtures for `GET /users`, `GET /users/:id/contacts`; WS-16/WS-14/WS-15 develop against these until WS-04 ships.

---

### WS-05 — Topic projection + presenter override

**Scope:** R-07 — Subscribe to `utterance` events from WS-01's bus; debounce ~1–2s; emit `TopicChangedPayload` envelopes when `TopicShift.shifted == True`. Lift `AnalyzerInputSnapshot` / `AnalyzerReply` / `TopicSummary` / `TopicShift` / `reconcile_topics` / `PromptPolicy.analyzer_prompt` from `multi-agent-demo/src/mafia/{policies.py,workers.py}`, keyed by `call_id` not `agent_id`; drop per-agent scaffolding. One sensitivity knob (percentile threshold). Presenter-override endpoint `POST /calls/{id}/topic/manual-advance` body `{label}` emits a synchronous `topic_changed` envelope — demo backstop per plan.md risk 7.

**Inputs from other workstreams:** WS-00 → `UtterancePayload`, `TopicChangedPayload`. Day 0. WS-01 → `wait_for_events(call_id, kind="utterance")` + `append(topic_changed_envelope)`. Day 0.5 stub OK.

**Outputs to other workstreams:**
- Python service `cloud_server.projections.topic.TopicProjectionWorker` with `start(call_id)` / `stop(call_id)`.
- `topic_changed` events on the bus/log.
- `POST /calls/{id}/topic/manual-advance` body `{label: str}`.

**Acceptance signal:** Feed the `server/tests/fixtures/salmon.jsonl` utterance fixture (WS-06 deliverable, see below) into an isolated worker — expect ≥3 `topic_changed` events at roughly the expected script positions. Manual-advance endpoint emits synchronously.

**Mock contract for dependents:** Event shape is pinned by WS-00; downstream (WS-06 tick, WS-08 commit-loop, WS-09 dispatcher) handle absence-of-topic gracefully and can inject via manual-advance REST during their own tests.

---

### WS-06 — On-device STT + agent tick (iOS)

**Scope:**
- R-24 — Single `CactusSTT` instance on mic only (factor `sample/sample-app/App.tsx:197-209` `onMicrophoneData` + `chunkQueueRef`/`processQueuedChunks` into reusable `makeStreamProcessor({sttRef, speakerLabel, onConfirmedDelta})` so WS-07/WS-15 reuse the shape). Emit `utterance{speaker:"self"}` envelopes via `POST /calls/:id/events` (WS-01). Reuse existing iOS config `streamTranscribeStart({confirmationThreshold:0.99, minChunkSize:32000, language:'en'})`.
- R-05 — Agent inference tick via FunctionGemma on each finalized utterance and each `topic_changed`. Reuse `sample-app/src/lib/localAnalysis.ts:LOCAL_ANALYSIS_TOOL` pattern exactly; define `STAGE_CALLS_TOOL` with args `{topic_guess, staged_tool_calls}`. Non-optional: `temperature:0, topK:1, forceTools:true, enableThinking:false, /no_think` prefix, `stopSequences:['<start_function_response>','<|im_end|>','<end_of_turn>']`, FunctionGemma `developer` role opener. Keep 3-tier `extractLocalAnalysis` pipeline. **Demo-reliability:** `analyzeTranscriptHeuristically` is the **primary** path (hardcode salmon/on-call triggers); FunctionGemma decorates with rationale + tie-breaks on ambiguous turns. `src/lib/staging.ts` exports a function returning `ToolStagedPayload` verbatim — downstream consumes only that, never raw FunctionGemma envelopes.

**Inputs from other workstreams:** WS-00 → `UtterancePayload`, `ToolStagedPayload`. Day 0. WS-01 → `POST /calls/:id/events`. Day 0.5 stub OK. WS-03 → `localStream` from `createPeer(...)`. WS-13 → `GET /users/:id/tools` for the prompt's tool-list (falls back to hardcoded default if WS-13 hasn't shipped).

**Outputs to other workstreams:**
- iOS module `apps/mobile/src/agent/pipeline.ts` exporting `startAgentPipeline({callId, speakerLabel, tools, eventSink}) -> { stop(): void }`.
- `src/lib/staging.ts` exporting:
```ts
export async function produceStagedCalls(input: {
  transcript: UtterancePayload[];
  currentTopic: TopicChangedPayload | null;
  enabledTools: ToolCatalogEntry[];
}): Promise<{ topic_guess: string; staged: ToolStagedPayload[] }>;
```
- **Fixture deliverable:** `server/tests/fixtures/salmon.jsonl` — pre-recorded `utterance` sequence. Unblocks WS-05, WS-09, WS-14 when WS-06's own Cactus work slips. Ship day 1.

**Acceptance signal:** Unit test `produceStagedCalls` against the salmon transcript fixture; assert `staged[0].tool === "check_local_inventory"` at the right turn. On a physical iPhone, speaking "I need 15 pounds of salmon" produces an `utterance` envelope to stub server within ~1s and a `tool_staged` envelope within ~2s.

**Mock contract for dependents:** `src/lib/staging.fixtures.ts` with 5 canned staged-call arrays keyed by salmon-script turn. WS-08 and WS-09 develop commit/dispatch logic without running Cactus.

---

### WS-07 — Inference proxy + desktop STT server

**Scope:**
- R-13 — `POST /infer/llm` accepting exact iOS `{messages, options, tools}` (per `sample-app/src/lib/localAnalysis.ts:buildLocalAnalysisRequest`) returning exact `CactusLMCompleteResult` shape (`{response, functionCalls?, thinking?, timeToFirstTokenMs, totalTimeMs, confidence?, cloud_handoff?}`). Warm `LlmEngine` (FunctionGemma-270M-IT) at FastAPI lifespan startup via `ctypes` over `cactus/python/src/cactus.py:cactus_init/complete`. Global `asyncio.Lock`. `uvicorn --workers 1`. Fallback: Claude via `sample-server/sample_server/backends.py:ClaudeBackend`.
- R-04 — `POST /infer/stt` non-streaming fallback; `{call_id, speaker, stream_id}` session key.
- R-25 — `/infer/stt/ws` WebSocket; first frame `{call_id, speaker, stream_id, sample_rate}`; Int16 PCM @ 16kHz mono; returns `{confirmed, pending, confidence}` per chunk. **Finalization path:** server-side `POST /calls/:id/events` append of `UtterancePayload{speaker:"peer"}` when a segment finalizes — contract pinned in WS-00. Session map keyed by `stream_id`; per-session lock; Moonshine-base warmed at lifespan. Fallback: OpenAI Whisper (non-streaming).

**Inputs from other workstreams:** WS-00 → `UtterancePayload`, LLM request/response schemas. WS-01 → `POST /calls/:id/events` (server invokes via internal function, not HTTP).

**Outputs to other workstreams:**
- `POST /infer/llm`, `POST /infer/stt`, `WS /infer/stt/ws`.
- `packages/api-types/src/infer.ts` exporting Zod for request/response shapes.

**Acceptance signal:** `curl -X POST /infer/llm -d '@llm_fixture.json'` returns a completion in <3s on dev laptop. `websocat /infer/stt/ws` with PCM-from-WAV streamer returns partial transcripts within ~300ms of frame arrival. `pytest cloud_server/tests/test_stt_ws.py::test_finalization_appends_event` — finalization writes an `utterance` row via WS-01.

**Mock contract for dependents:** `cloud_server/inference/stub.py` returning canned "I need 15 pounds of salmon" tokens against a Whisper-shaped response — WS-15 develops against it day 1.

---

### WS-08 — Commit-review (second on-device Gemma)

**Scope:**
- R-26 — Second on-device Gemma (plain Gemma-3 270M base, step up to 1B if memory allows) loaded **alongside** FunctionGemma in the same Cactus runtime. `src/lib/commitReview.ts` cloned from `localAnalysis.ts`. `REVIEW_STAGED_CALL_TOOL` args `{decision:'commit'|'discard', confidence, reason}` — start 2-option, add `defer` post-CP2. Reasoning-field-first-then-decision ordering. One-shot negative example (salmon→tuna contradiction) in prompt. **Day-1 benchmark:** two-Gemmas co-resident memory + thermals on target iPhone. If OOM/throttle, time-slice fallback (single Gemma swapped across staging + critic).
- R-08 — Commit loop: on `topic_changed`, walk staged buffer for the just-ended topic via WS-09's `getStagedForTopic(topicId)`, invoke `reviewStaged` per staged call, emit `tool_committed` or `tool_discarded` envelopes via WS-09 (dispatcher handles the emit). Defers carry into next topic's buffer (max 1).

**Inputs from other workstreams:** WS-00 → tool-event payload types. WS-06 → shares the same Cactus runtime instance (not a contract — shared-process coupling). WS-09 → `getStagedForTopic(topicId) -> ToolStagedPayload[]` + commit/discard emit paths.

**Outputs to other workstreams:**
- `src/lib/commitReview.ts:reviewStagedCall(staged, resolvedTopic, transcript) -> {decision, confidence, reason}`.
- `src/agent/commit-loop.ts:runCommitLoop({dispatcher, eventSink})` — subscribes to `topic_changed`, walks staged, invokes dispatcher commit/discard.

**Acceptance signal:** Salmon→tuna contradiction fixture — commit loop emits `tool_discarded{staging_id: <salmon>}` and `tool_committed{staging_id: <tuna>}` at topic end. No network.

**Mock contract for dependents:** Tool event shapes pinned by WS-00. WS-10/11/12 unit-test against hand-authored `tool_committed` envelopes without running WS-08.

---

### WS-09 — Shared dispatcher (TS package)

**Scope:** R-06 — `packages/dispatcher` pure TS, framework-free (no React/RN/Next imports). Consumes WS-01 event-stream WS + client-produced staged calls (WS-06 iOS, WS-15 desktop); dedup staged by `(tool, canonical_args_hash)`; commit idempotency via WS-00 `staging_id`. `useSyncExternalStore` wrapper on RN and web. Exposes `getStagedForTopic(topicId)` for WS-08. Injected backends via `ToolExecutor` interface.

**Inputs from other workstreams:** WS-00 → all payload types + `staging_id` helper. WS-01 → `/calls/:id/events/ws`. WS-06 → local `ToolStagedPayload[]`. WS-08 → commit/discard outcomes. WS-10/11/12 → `ToolExecutor` implementations injected at init.

**Outputs to other workstreams:**
- `@cactus/dispatcher` exports `Dispatcher`, `DispatcherState`, `useDispatcherState(callId)` hook, `ToolExecutor` + `LocalStore` interfaces:
```ts
export interface ToolExecutor {
  execute(tool: string, args: unknown, ctx: ExecCtx): Promise<ToolResultPayload>;
}
export interface LocalStore {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T): Promise<void>;
}
export interface DispatcherState {
  utterances: UtterancePayload[];
  topic: TopicChangedPayload | null;
  staged: ToolStagedPayload[];
  committed: Array<ToolCommittedPayload & { result?: ToolResultPayload }>;
  discarded: ToolDiscardedPayload[];
}
```

**Acceptance signal:** Unit test: replay salmon fixture event-by-event through `Dispatcher` with mock `ToolExecutor`; assert final `DispatcherState` matches expected (staged → committed transitions, result payloads present). No network.

**Mock contract for dependents:** `@cactus/dispatcher/test-utils` with `createMockDispatcher(initialState)` — WS-14/WS-15 render without any wiring.

---

### WS-10 — On-device tools (local-state only)

**Scope:** R-09 — `update_local_todo`, `check_local_inventory`. Storage: `expo-file-system` on iOS, `idb-keyval` on desktop. Both implement `LocalStore`. Registry shape `{name, kind:"local", default_description, args_schema, execute(ctx, args): Promise<ToolResultPayload>}`. No network, no OAuth. Google Tasks/Calendar deliberately live in WS-11 (server-side), not here.

**Inputs from other workstreams:** WS-00 → `ToolResultPayload`. WS-09 → `ToolExecutor` + `LocalStore` interfaces.

**Outputs to other workstreams:**
- `apps/mobile/src/tools/local.ts` + `apps/desktop/src/tools/local.ts` exporting `localTools: Record<string, LocalTool>`.
- Platform storage adapters: `apps/mobile/src/tools/store.ts` (expo-file-system), `apps/desktop/src/tools/store.ts` (idb-keyval).

**Acceptance signal:** `localTools.update_local_todo.execute({item:"salmon", status:"done"})` then new `LocalStore` instance reads the same value (simulated restart). Unit test, no device.

**Mock contract for dependents:** Tool metadata (name, kind, description, args_schema) published day 1 even before `execute` works — WS-13 catalog and WS-14/15 Tools-screen develop in parallel.

---

### WS-11 — Cloud direct-API tools + OAuth

**Scope:**
- R-10 (direct API half) — `log_purchase_to_sheet` (Sheets API, service account), `add_to_google_tasks` + `create_google_calendar_event` (per-user refresh token from `user_google_tokens`). FastAPI handlers under `cloud_server/tools/direct/`, one file per tool: Pydantic args model → Google client call → `ToolResultPayload`. No iriai workflow, no LLM in the loop.
- OAuth plumbing: `/oauth/google/start?user_id=X` → `/oauth/google/callback` writes `user_google_tokens(user_id, refresh_token, scopes)` in SQLite. `google-auth`'s `Credentials.from_authorized_user_info` + `.refresh()` mints access tokens per invocation.
- **Day-1 OAuth pre-consent deliverable (from Draft C):** Run the consent flow for Alice + Bob Gmails on the **demo machine** (not dev) so refresh tokens land in its SQLite. Re-consent must happen on demo-day morning if >7 days since last consent (Testing publishing mode limitation). Owner schedules this as a demo-day ritual.

**Inputs from other workstreams:** WS-00 → `ToolResultPayload`. WS-04 → `users` table + `user_google_tokens` schema (WS-04 owns the DB; WS-11 adds this one table's migration).

**Outputs to other workstreams:**
- `POST /tools/{tool_name}/invoke` body `{call_id, user_id, args, conversation_context}` → `ToolResultPayload`. WS-11 **owns the router**; WS-12 registers its handler via `register_handler(name, handler)`.
- Tool metadata in `cloud_server/tools/registry.py` for WS-13.

**Acceptance signal:** `curl -X POST /tools/log_purchase_to_sheet/invoke -d '{...args:{item:"salmon",qty:15,unit_price:7}}'` appends a row to the demo Sheet within ~3s. `pytest cloud_server/tests/test_oauth_flow.py` — refresh token round-trip with mocked Google.

**Mock contract for dependents:** Day-1 stub returning `{status:"ok", result:{mocked:true}, summary:"stub"}` at `POST /tools/{tool_name}/invoke` so WS-09/WS-14/WS-15 wire commit→execute before creds land.

---

### WS-12 — Cloud LLM-reasoning tool + iriai runtime

**Scope:**
- R-22 — Extend `sample-server/sample_server/vendor_paths.py:ensure_repo_paths()` to add `~/src/iriai/iriai-build-v2/src` to `sys.path`. `from iriai_build_v2.runtimes.claude import ClaudeAgentRuntime`, `from iriai_build_v2.runtimes.codex import CodexAgentRuntime`. Fresh `DefaultWorkflowRunner(runtimes={"agent.claude": ClaudeAgentRuntime(...), "agent.codex": CodexAgentRuntime(...), "auto": AutoApproveRuntime()})`. Do **not** modify `python-iriai-compose`. Legacy `CLIWorkflowRuntime` stays wired in `VoiceNoteTriageService` untouched.
- R-10 (LLM-reasoning half) — `debug_oncall_issue(error_text, hypothesis?)`. `DebugOncallIssueWorkflow` under `cloud_server/tools/reasoning/`: phases Triage → Investigate → parallel Validation → DraftRCA. Per-request `Feature(id=f"{call_id}:{tool_name}:{ts}", workspace_id="cloud", metadata={user_id, args})`, seed `runner.stores["call"].put("conversation_context", ...)`, `runner.execute_workflow(tool_workflow, feature, state)`.
- Registers handler in the shared router owned by WS-11.

**Inputs from other workstreams:** WS-00 → `ToolResultPayload`. WS-11 → `register_handler(name, handler)` on the shared router.

**Outputs to other workstreams:**
- `cloud_server/tools/reasoning/debug_oncall_issue.py:DebugOncallIssueWorkflow`.
- Registered handler.
- Tool metadata in `cloud_server/tools/registry.py` for WS-13.

**Acceptance signal:** `curl -X POST /tools/debug_oncall_issue/invoke -d '{args:{error_text:"foo",...}}'` returns an RCA draft mentioning the error within ~5s. Server logs show `DefaultWorkflowRunner.execute_workflow` routed through `agent.claude` key (not `CLIWorkflowRuntime`).

**Mock contract for dependents:** Shared stub from WS-11 covers this tool; WS-12 slots real handler in when ready.

---

### WS-13 — Tool catalog + per-user config

**Scope:** R-11 — Six tools (two local from WS-10, four cloud from WS-11+WS-12) registered in two registries (`apps/mobile/src/tools/manifest.ts`, `cloud_server/tools/registry.py`) with uniform metadata `{name, kind, default_description, args_schema}`. `user_tool_configs` table stores per-user enabled + trigger_override. App fetches at call start; dashboard mutates via WS-04's `PUT /users/:id/tool-config`.

**Inputs from other workstreams:** WS-00 → REST shapes. WS-04 → `user_tool_configs` SQLite + config CRUD. WS-10 → local tool metadata. WS-11, WS-12 → cloud tool metadata.

**Outputs to other workstreams:**
- `GET /users/{id}/tools` (WS-13-owned merged-view endpoint joining registry + config) returning:
```json
{ "tools": [
    {"name":"check_local_inventory","kind":"local","description":"...","args_schema":{...},"enabled":true},
    {"name":"log_purchase_to_sheet","kind":"cloud","description":"...","args_schema":{...},"enabled":true}
]}
```
Consumed by WS-06 (agent-prompt building), WS-14 (iOS Tools screen), WS-15 (desktop Tools), WS-16 (dashboard tool-config).

**Acceptance signal:** Toggle `log_purchase_to_sheet` off via `PUT /users/alice/tool-config` (WS-04); `GET /users/alice/tools` reflects it; WS-06 agent pipeline excludes it on next call. Integration with WS-04 only; no WS-10/11/12 needed for basic verification (hardcoded default manifest day 1).

**Mock contract for dependents:** Day-1 `GET /users/:id/tools` with hardcoded six-tool default set — shape trivially stubbable before real backends land.

---

### WS-14 — iOS app screens

**Scope:**
- R-15 (Contacts) — Expo Router `(tabs)/contacts`, FlatList from `GET /users/:id/contacts`, add-contact modal, tap → in-call screen.
- R-16 (Tools) — `(tabs)/tools` read-only FlatList from `GET /users/:id/tools`; snapshots into `useCallStore` at call start.
- R-17 (In-call) — Full-screen modal with `gestureEnabled:false`. Three stacked regions: header (peer name, duration, hang-up), `FlatList` transcript with `maintainVisibleContentPosition` reading `DispatcherState.utterances`, staged/committed/discarded panel (ScrollView). `useKeepAwake()`. Audio session + InCallManager already set in WS-03.

**Inputs from other workstreams:** WS-00 → types. WS-03 → `createPeer(...)`. WS-04 → contacts REST. WS-06 → `startAgentPipeline(...)`. WS-09 → `useDispatcherState()`. WS-13 → `GET /users/:id/tools`.

**Outputs to other workstreams:** None (leaf).

**Acceptance signal (per-CP, isolated):**
- CP1: On a physical iPhone with a mock signaling server (echo-relay) + msw-stubbed REST + `createPeerMock`, all three screens render; tap a contact lands on in-call with header + hang-up; hang-up returns to contacts.
- CP2: With `createMockDispatcher(fixtureState)` fed from salmon.fixtures, transcript pane and staged panel populate correctly.
- CP3: Mock dispatcher state includes `tool_committed` + `tool_result`; staged cards "light up" with result text inline.

**Mock contract for dependents:** N/A (leaf).

---

### WS-15 — Desktop parity client

**Scope:** R-18 — Next.js 15 App Router, `"use client"` everywhere WebRTC/audio touches. Three routes mirroring iOS: `/contacts`, `/tools`, `/call/[id]`. `idb-keyval` for local-tool state (delegated to WS-10). `MediaStreamAudioSourceNode` → `AudioWorkletNode` → Int16 PCM @ 16kHz → WebSocket to WS-07's `/infer/stt/ws`. `fetch` POST to `/infer/llm` for desktop agent tick. Imports `@cactus/dispatcher` (WS-09). Transcript+staged panels mirror WS-14 using shared dispatcher hook. Commit render + local tool exec mirror WS-14.

**Inputs from other workstreams:** WS-00 → types. WS-03 → browser `createPeer(...)`. WS-04 → contacts REST. WS-07 → `/infer/stt/ws`, `/infer/llm`. WS-09 → dispatcher hook. WS-10 → desktop local-tool registry. WS-13 → `GET /users/:id/tools`.

**Outputs to other workstreams:** None (leaf).

**Acceptance signal (per-CP, isolated — reviewer 2 fix; was "full demo dry-run"):**
- CP1: Two Chrome tabs at `localhost:3000/call/test` against a stub signaling server (WS-02 echo mock) reach `iceConnectionState==="connected"` via public STUN; clean two-way audio 30s; hang-up tears down.
- CP2: Against WS-07 inference-proxy stub (`cloud_server/inference/stub.py`) + WS-01 fixture-replay event stream + `createMockDispatcher`, transcript pane + staged panel populate correctly from the salmon fixture; DevTools WebSocket frames show partial-transcript pending-tail updates from `/infer/stt/ws` stub.
- CP3: Against stub tool invoker (`POST /tools/{name}/invoke` returning canned `ToolResultPayload`), staged cards light up with results; `update_local_todo` via `idb-keyval` persists across tab reload.

**Mock contract for dependents:** N/A (leaf).

---

### WS-16 — Dashboard pages

**Scope:**
- R-19 (Tool config) — `/dashboard/users/[userId]/tools`. Fork `Kiranism/next-shadcn-dashboard-starter`. shadcn `<Switch>` + `<Textarea>` per tool; single Save → `PUT /users/:id/tool-config`. TanStack Query + react-hook-form + zod.
- R-20 (Contacts) — `/dashboard/users/[userId]/contacts`. shadcn `<DataTable>` + `<Dialog>`. TanStack Query with optimistic updates.
- R-21 (Call history) — `/dashboard/users/[userId]/calls` (list) + `/calls/[callId]` (detail). Flat `parts[]` array sorted by `(ts, seq)` — `utterance | topic_changed | tool_staged | tool_committed | tool_discarded`. Correlate staged↔committed/discarded via `staging_id`. Tool args as `<pre>` JSON.

**Inputs from other workstreams:** WS-00 → types. WS-04 → users/contacts/calls/tool-config REST. WS-13 → `GET /users/:id/tools`. WS-01 → `GET /calls/{id}` projections.

**Outputs to other workstreams:** None (leaf).

**Acceptance signal:** Against `server/fixtures/call_detail.json` + `server/fixtures/users.json` served by `python -m http.server`, call-history detail renders full salmon-script timeline with staged/committed cards visually correlated by `staging_id` (React devtools shows shared `staging_id` attribute, not just visual match). Storybook for each of the three pages using fixture data. No backend needed.

**Mock contract for dependents:** N/A (leaf).

---

## Open conflicts

The two reviewers disagreed on which draft to use as spine — reviewer 1 (parallelism) recommended C + lifts; reviewer 2 (correctness) recommended A with minor fixes. The synthesis above uses A with C's timeline/OAuth-day-1 framing lifted in, which resolves both recommendations — A is correctness-preferred, C's contributions are framing/sequencing and don't require structural rewrites. **No remaining open conflicts for the user to resolve.**

Minor judgment calls the user may want to revisit (synthesis lead made defensible picks, flagging in case of disagreement):

1. **R-11 merged-view endpoint ownership.** `GET /users/:id/tools` is owned by WS-13 (joins registry + config). Alternative: fold into WS-04 with a "register your metadata here" hook exported to WS-10/11/12. Current choice matches Draft A.

2. **`POST /events/{call_id}` client-append scope.** Open for `utterance` + tool events (WS-06 and WS-09 both append). Alternative: restrict client writes to `utterance` only; gate tool events to server-side emission. Current choice trusts R-27 Pydantic validation as sufficient gate.

3. **Fixture replay visibility.** `server/tests/fixtures/salmon.jsonl` + server's `--replay=<path>` flag are named under WS-06's deliverables. If more visibility is needed, promote to a named sub-deliverable under WS-01.

## Test-plan implications

One line per workstream — the natural mock boundary where the integration seam sits:

- **WS-00:** Round-trip test (Pydantic↔Zod) in two test files.
- **WS-01:** `InMemoryEventLog` vs `PersistentEventLog` — swap for restart-persistence test.
- **WS-02:** Two `wscat` peers against real server; event-log stub or real.
- **WS-03:** `createPeerMock` returning silent-tone `MediaStream`; tests don't need real STUN.
- **WS-04:** FastAPI `TestClient` + in-memory SQLite; no other WS.
- **WS-05:** Fixture-fed `TopicProjectionWorker` with stub event log.
- **WS-06:** `produceStagedCalls` unit tests on fixture transcripts; Cactus runtime not required if `heuristic` primary path is exercised.
- **WS-07:** `websocat` + WAV-stream integration; Cactus dylib must be present.
- **WS-08:** `reviewStaged` unit tests with hand-authored staged payloads + resolved-topic fixture; dual-Gemma benchmark is its own integration harness on device.
- **WS-09:** Replay fixture into `Dispatcher` with mock `ToolExecutor`; pure TS unit test.
- **WS-10:** `expo-file-system` + `idb-keyval` round-trip tests with simulated restart.
- **WS-11:** Mocked Google clients for unit; real Sheets for acceptance.
- **WS-12:** Claude runtime invoked against canned workflow; iriai-build-v2 `sys.path` seam is the integration point.
- **WS-13:** Stubbed registries feeding merge-view endpoint.
- **WS-14/15:** `createMockDispatcher(state)` + msw-stubbed REST; no device/browser mic needed for most screens.
- **WS-16:** `python -m http.server` against fixture JSON; storybook covers the three pages.
