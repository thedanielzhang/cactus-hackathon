# Workstreams draft — Shortest critical path to CP1

## Optimization target

Pick the decomposition that puts the **fewest people in series** between day 0 and "two clients can place a call with clean two-way audio" (CP1), then on to CP2 and CP3. Everything else (STT, agent, topic, tools, dashboard) parallelizes around that spine. I accept awkward workstream boundaries — specifically, I split the cloud FastAPI server in half (one owner for the call-transport slice, a different owner for the event-store/inference slice) and I split the iOS app work by lifecycle (shell-owner for CP1, in-call-UI owner for CP2+CP3) — because those cuts shave ~1.5 days off CP1 and ~1 day off CP3 vs. the plan.md "one-owner-per-surface" layout.

**Critical-path hypothesis:** CP1 = signaling relay + WebRTC on both clients. CP2 = (CP1 + R-27 schemas) feeding (STT + agent + topic projection + in-call UI) in parallel, all converging in the dispatcher. CP3 = (CP2 + commit-review model loaded + OAuth pre-consented) feeding tool execution. The longest rope is R-27 → iOS shell → WebRTC → CP1; after that, R-27 → STT/LLM inference → agent tick → dispatcher → CP2; after that, commit-review + Google OAuth → tools → CP3.

## Workstream table

| WS-ID | Name | R-IDs covered | Owner profile | Depends on | CP unlocked |
|---|---|---|---|---|---|
| WS-00 | Schema + prereq spine | R-27, plus day-0 deliverables (dylib build, pnpm workspace, Google project) | Senior backend w/ Pydantic + TS; also touches TS types | — | CP1 gate |
| WS-01 | Call transport (signaling + WebRTC on both clients) | R-01, R-02 | Full-stack w/ WebRTC + FastAPI WebSocket experience | WS-00 | **CP1** |
| WS-02 | Event store + persistence + dashboard REST backend | R-12, R-23, R-14 (minus tool-config, plus Contacts for CP1) | Backend/Python; MAD lift owner | WS-00 | CP1 (Contacts), CP2 (utterance/topic events), CP3 (tool events) |
| WS-03 | Client shells — iOS + desktop (CP1 slice only) | R-15, R-18 (CP1 slice: shell, contacts, call screen header), R-17 (CP1 slice: header + hang-up only) | RN + Next.js generalist | WS-01, WS-02 | **CP1** |
| WS-04 | Topic projection + cloud inference proxies | R-07, R-13 | Python/ML; also owns LLM proxy | WS-00, WS-02 | CP2 |
| WS-05 | STT everywhere (iOS self-mic + desktop WS + commit-review prompt) | R-04, R-24, R-25, R-05 (agent tick), R-08, R-26 | VAH — Cactus + FunctionGemma expert | WS-00, WS-04 (for `/infer/llm`) | CP2 (staging), CP3 (commit) |
| WS-06 | Shared dispatcher + in-call UI (CP2/CP3 slice) | R-06, R-17 (CP2/CP3 slice: transcript, staged, commit render), R-16 | TS/RN generalist | WS-00, WS-02, WS-05 | CP2, CP3 |
| WS-07 | Tool execution + OAuth + catalog | R-09, R-10, R-11, R-22 | Backend generalist w/ OAuth patience | WS-00, WS-02, WS-04 (for iriai runtime) | CP3 |
| WS-08 | Dashboard UI (tool config + contacts + call history) | R-19, R-20, R-21 | Next.js + shadcn generalist | WS-02 | CP1 (Contacts page only), CP3 (rest) |

R-03 is not assigned (superseded by R-24; carried in WS-05). Every other R-ID appears in exactly one workstream.

## Per-workstream detail

### WS-00 — Schema + prereq spine

**Scope:**
- **R-27**: Author the single canonical event envelope + payload schemas in both `cloud_server/events/schemas.py` (Pydantic) and `packages/api-types/src/events.ts` (Zod). All 8 payload types + `staging_id` formula + the MAD envelope extended with `call_id`. Ship a round-trip Pydantic↔Zod test. **Blocks every other workstream's event emit or consume.**
- Day-0 prereqs (not an R-ID but must live somewhere): pnpm workspace skeleton with `apps/{mobile,desktop,dashboard}` and `packages/{dispatcher,api-types}`; `cactus build --python` smoke on Mac demo box; one Google Cloud project + OAuth client (Web, Testing) + service-account JSON for Sheets; pinned versions (`react-native-webrtc@124.0.7`, Expo SDK 55, Next 15, `uvicorn[standard]>=0.30`).

**Inputs from other workstreams:** None. This is day 0.

**Outputs to other workstreams:**
- `cloud_server/events/schemas.py` exporting Pydantic models `EventEnvelope` (with `call_id: str`), `UtterancePayload`, `TopicChangedPayload`, `ToolStagedPayload`, `ToolCommittedPayload`, `ToolDiscardedPayload`, `ToolResultPayload`, `CallStartedPayload`, `CallEndedPayload`.
- `packages/api-types/src/events.ts` exporting Zod schemas with identical shapes + inferred TS types.
- `staging_id = sha256(call_id + topic_id + tool + canonical_args_json)[:12]` as a shared helper in both languages.
- pnpm workspace with a working `pnpm install` and successful `tsc` across `packages/*`.
- A working `libcactus.dylib` on the demo Mac under `voice-agents-hack/cactus/build/`.
- Google OAuth client ID + secret committed to `.env.example`; service-account JSON filepath written into the demo server's settings; demo Sheet ID noted.

**Acceptance signal (no other WS running):**
- `pytest cloud_server/tests/test_event_schemas.py::test_pydantic_zod_roundtrip` passes.
- `pnpm --filter api-types build` succeeds.
- `python -c "from cactus import cactus_init; cactus_init('weights/moonshine-base', 'int8')"` returns a non-negative handle.

**Mock contract for dependents:**
```python
# cloud_server/events/schemas.py (excerpt)
class UtterancePayload(BaseModel):
    speaker: Literal["self", "peer"]
    text: str
    confirmed: bool
    ts_started: float
    ts_ended: float

class ToolStagedPayload(BaseModel):
    staging_id: str  # 12 hex chars
    tool: str
    args: dict[str, Any]
    rationale: str
    kind: Literal["local", "cloud"]
```
```ts
// packages/api-types/src/events.ts (excerpt)
export const UtterancePayload = z.object({
  speaker: z.enum(["self", "peer"]),
  text: z.string(),
  confirmed: z.boolean(),
  ts_started: z.number(),
  ts_ended: z.number(),
});
export type UtterancePayload = z.infer<typeof UtterancePayload>;
```
Example envelope:
```json
{"event_id":"01J...","subject":"utterance.event.committed","schema_version":1,"timestamp":"2026-04-18T12:00:00Z","correlation_id":"call_abc","causation_id":null,"call_id":"call_abc","payload":{"speaker":"self","text":"I need salmon for tomorrow.","confirmed":true,"ts_started":1713441600.0,"ts_ended":1713441602.4}}
```

---

### WS-01 — Call transport (CP1 critical path)

**Scope:**
- **R-01**: `react-native-webrtc@124.0.7` via `@config-plugins/react-native-webrtc` on iOS; browser-native `RTCPeerConnection` on desktop. `stun:stun.l.google.com:19302`. Unified Plan. Hang-up cleanup. `UIBackgroundModes=[audio,voip]`. `RTCAudioSessionConfiguration` in AppDelegate.
- **R-02**: `cloud_server/signaling.py` with two-peer relay WebSocket at `/signaling/{call_id}`. First-join emits `call_started` event, second-join flips to `connected` (tracked in-memory inside the relay; authoritative state lives in the event log). Disconnect emits `call_ended`.

**Inputs from other workstreams:**
- From **WS-00**: `EventEnvelope` Pydantic model + `CallStartedPayload` / `CallEndedPayload` shapes. Contract shipped by day 0.
- From **WS-02** (later): `event_log.append(envelope)` — an async function accepting a Pydantic `EventEnvelope`. Contract: `async def append(self, envelope: EventEnvelope) -> int` returning the seq. **Mock this as an in-memory dict stub on day 1**; swap to the real log as soon as WS-02 ships it (day 2). WS-01 must not block on WS-02 — the stub keeps CP1 dry-run possible.

**Outputs to other workstreams:**
- WebSocket endpoint: `ws://{host}:8000/signaling/{call_id}?user_id={id}`. Message shapes (blind-relayed): `{type:"offer"|"answer"|"ice", sdp?:string, candidate?:RTCIceCandidateInit}`. Plus server-originated `{type:"peer_joined"|"peer_left"|"peer_count", count?:number}`.
- Python module: `cloud_server.signaling:signaling_router` — a `fastapi.APIRouter` that `create_app` mounts.
- JS helper (both clients import from `packages/dispatcher/src/signaling.ts`): `connectSignaling(callId: string, userId: string, handlers: {onPeerJoined, onMessage, onPeerLeft}): {send: (msg)=>void, close: ()=>void}`.

**Acceptance signal (no other WS running):**
- Run `uvicorn --workers 1 cloud_server.app:app`; open two browser tabs at a throwaway HTML page that calls `connectSignaling`; tab A creates an offer, tab B answers, both reach `iceConnectionState === "connected"`; audio flows both ways for ≥30 seconds.
- Hang-up on one side tears down both sides; the in-memory relay drops the room.
- `call_started` and `call_ended` events were appended to the event-log stub with the right `call_id`.

**Mock contract for dependents:**
```python
# Stub for WS-03 if WS-02 isn't ready yet:
class EventLogStub:
    async def append(self, envelope: EventEnvelope) -> int: ...
```
Example signaling frames:
```json
{"type":"peer_joined"}
{"type":"offer","sdp":"v=0\r\no=- 12345..."}
{"type":"ice","candidate":{"candidate":"candidate:1 1 UDP ...","sdpMid":"0","sdpMLineIndex":0}}
```

---

### WS-02 — Event store + persistence + dashboard REST

**Scope:**
- **R-12**: Lift `multi-agent-demo/src/mafia/event_log.py:EventLog` + `bus.py:SubjectBus` + minimal `ProjectionRegistry` (CallStateProjection + UtteranceTimelineProjection + ToolTimelineProjection). Drop all Mafia projections.
- **R-23**: `PersistentEventLog(EventLog)` overriding `append` to write one SQLite row per event. Schema: `events(call_id TEXT, seq INTEGER, event_id TEXT PK, subject, ts, correlation_id, causation_id, payload JSON, UNIQUE(call_id, seq))`. `seq` monotonic per call under per-call `asyncio.Lock`.
- **R-14**: CRUD endpoints. SQLite tables `users`, `contacts`, `calls`. Endpoints: `GET /users`, `GET /users/:id/contacts`, `POST /users/:id/contacts`, `DELETE /contacts/:id`, `GET /calls`, `GET /calls/:id` (rebuilds projections from events). **Does NOT own** `UserToolConfig` — that's WS-07 (tool catalog + tool-config REST cohere).

**Inputs from other workstreams:**
- From **WS-00**: `EventEnvelope` Pydantic model + all payload types. Day 0.

**Outputs to other workstreams:**
- Python API: `cloud_server.events:PersistentEventLog` with `append(envelope) -> int`, `wait_for_events(after_seq, call_id) -> AsyncIterator[LoggedEvent]`, `snapshot(call_id) -> list[LoggedEvent]`.
- Python API: `cloud_server.events.bus:SubjectBus` with `publish(subject, payload)` and `subscribe(pattern) -> AsyncIterator`.
- REST contracts (backing R-15 iOS Contacts and R-20 dashboard Contacts):
  - `GET /users` → `list[{id: str, display_name: str}]`
  - `GET /users/:id/contacts` → `list[{id: str, peer_id: str, display_name: str}]`
  - `POST /users/:id/contacts` body `{peer_id: str, display_name: str}` → `201 {id, ...}`
  - `GET /calls/:id` → `{id, caller_id, callee_id, started_at, ended_at, status, timeline: list[LoggedEvent]}` (timeline rebuilt from events)
- Event subscription WebSocket: `ws://{host}:8000/calls/{call_id}/events?after_seq=N` — streams `LoggedEvent` JSON frames. **Both clients use this as the peer-transcript source** per R-24.

**Acceptance signal (no other WS running):**
- `pytest cloud_server/tests/test_event_log.py::test_persist_and_replay` — write 1000 events, kill the process, restart, replay by `call_id`, assert identical sequence.
- `pytest cloud_server/tests/test_contacts_api.py` — CRUD round-trip via `TestClient`.
- Manual: `GET /calls/{id}` on a fixture-loaded DB returns a timeline with the fixture's utterances in `(ts, seq)` order.

**Mock contract for dependents:**
```json
// GET /calls/call_abc response shape (CP3 full)
{
  "id": "call_abc", "caller_id": "alice", "callee_id": "bob",
  "started_at": "2026-04-18T12:00:00Z", "ended_at": null, "status": "connected",
  "timeline": [
    {"seq": 1, "event": {"event_id":"...", "subject":"call.event.started", "payload":{"caller_id":"alice","callee_id":"bob"}, ...}},
    {"seq": 2, "event": {"event_id":"...", "subject":"utterance.event.committed", "payload":{"speaker":"self","text":"I need salmon","confirmed":true,...}, ...}}
  ]
}
```

---

### WS-03 — Client shells (CP1 slice only)

**Scope:**
- **R-15** (iOS Contacts): Expo Router tabs + modal stack; `FlatList` from `GET /users/:id/contacts`; add-contact modal `POST`s.
- **R-18 CP1 slice** (desktop shell): Next.js 15 App Router with `/contacts` and `/call/[id]` routes; `"use client"` WebRTC inside `useRef`/`useEffect`; `idb-keyval` stub for local state. Desktop version of Contacts page is also delivered here (shares the shadcn DataTable from WS-08? No — WS-08 owns the dashboard shell; desktop client is simpler, hand-rolled).
- **R-17 CP1 slice** (in-call shell — header + hang-up ONLY): full-screen modal, peer name, call timer, big red hang-up button. Transcript and tool panels stubbed out with placeholders. **This awkward split is deliberate:** CP1 needs the in-call screen to exist with a hang-up control, but shouldn't wait for transcript + tool-panel wiring which is CP2 work and depends on WS-05/WS-06.

**Inputs from other workstreams:**
- From **WS-01**: signaling WebSocket + client helper `connectSignaling`.
- From **WS-02**: `GET /users`, `GET /users/:id/contacts`, `POST /users/:id/contacts` endpoints.
- From **WS-00**: nothing direct at CP1 (no events emitted from these shells yet).

**Outputs to other workstreams:**
- iOS navigation skeleton at `apps/mobile/app/(tabs)/contacts.tsx` + `apps/mobile/app/call/[callId].tsx`. The in-call screen exports a `useCallStore` zustand placeholder that WS-06 will populate with utterances/staged/topic.
- Desktop route tree at `apps/desktop/app/contacts/page.tsx` + `apps/desktop/app/call/[id]/page.tsx`.
- Shared React hook `useCall({callId, userId})` in `packages/dispatcher/src/hooks.ts` returning `{peer, status, hangUp}` (pc lifecycle + signaling wiring).

**Acceptance signal (no other WS running):**
- Demo Mac with dev iPhone: install Expo dev-client, open Contacts screen, pick Bob, see in-call screen with peer name + timer + hang-up.
- Two Chrome tabs: open `/contacts`, pick different users, tap each other, land on `/call/[id]`, hear each other, hang-up cleanly. **This is the CP1 demo.**
- No schema consumption yet — this WS doesn't emit `utterance` / `tool_*` events, only triggers the signaling-originated `call_started` / `call_ended`.

**Mock contract for dependents:**
- The CP1 `useCallStore` stub:
```ts
// apps/mobile/src/state/callStore.ts — CP1 placeholder
export const useCallStore = create<CallState>(() => ({
  utterances: [],       // filled at CP2 by WS-06
  staged: [],           // filled at CP2 by WS-06
  committed: [],        // filled at CP3 by WS-06
  topic: null,          // filled at CP2 by WS-06
  status: 'idle',
}));
```

---

### WS-04 — Topic projection + cloud inference proxies

**Scope:**
- **R-07**: Lift `AgentTopicAnalyzerWorker` prompt + `reconcile_topics` + `TopicShift` from MAD. Strip the per-agent scaffolding. Subscribe to `utterance.event.committed` via WS-02's `SubjectBus`; debounce ~1.5s; run analyzer on focus-window (last 6 utterances); emit `topic.event.changed` with `TopicChangedPayload` when `TopicShift.shifted == True`. Publish on `SubjectBus` and append to the event log. **Presenter override:** also listen for `POST /calls/:id/force-topic` body `{label}` and emit a manual topic event — demo backstop per plan.md risk 7.
- **R-13**: `POST /infer/stt` (non-streaming fallback for R-04), `POST /infer/llm` (used by desktop and by WS-04's own topic analyzer if we decide on-server Cactus vs Claude), and the WebSocket `/infer/stt/ws` (R-25 — owned jointly with WS-05 but the server side lives here). Warm Moonshine + FunctionGemma at lifespan startup. Global `asyncio.Lock` per model. Fallback: Whisper API / Claude Haiku via `sample-server/sample_server/backends.py:ClaudeBackend`.

**Inputs from other workstreams:**
- From **WS-00**: `TopicChangedPayload`, `UtterancePayload`. Day 0.
- From **WS-02**: `PersistentEventLog` + `SubjectBus`. Ready by day 2.
- From **WS-05**: nothing direct — utterances arrive via the shared event log, not via a direct WS-05→WS-04 channel.

**Outputs to other workstreams:**
- Events on the bus + log: `topic.event.changed` with payload `TopicChangedPayload`.
- HTTP endpoint: `POST /infer/llm` body `{messages, options, tools}` returns `{response, functionCalls?, thinking?, timeToFirstTokenMs, totalTimeMs, confidence?, cloud_handoff?}` — the exact `CactusLMCompleteResult` shape from `sample-app/src/lib/localAnalysis.ts`. Used by the **desktop** client's agent tick (iOS runs LLM on-device via WS-05).
- HTTP endpoint: `POST /infer/stt` body `{call_id, speaker, stream_id, pcm: base64, final: bool}` returns `{confirmed, pending, confidence}`.
- WebSocket: `/infer/stt/ws` — first frame `{call_id, speaker, stream_id, sample_rate}`, subsequent frames Int16 PCM, server pushes `{confirmed, pending, confidence}` per chunk. When a segment finalizes, the **server** (not the client) appends the `utterance.event.committed` event with `UtterancePayload`. *Critical boundary: centralizing utterance-emission on the server means both clients see the exact same peer stream with no client-side duplicate logic.*
- HTTP endpoint: `POST /calls/:id/force-topic` body `{label}` — presenter backstop.

**Acceptance signal (no other WS running):**
- `pytest cloud_server/tests/test_topic_projection.py::test_salmon_script_transitions` — feed the canned fixture, assert ≥2 `topic.event.changed` events at expected points.
- `curl -X POST http://localhost:8000/infer/llm -d @llm_fixture.json` returns a parseable FunctionGemma response or a Claude fallback.
- `websocat ws://localhost:8000/infer/stt/ws` — push raw PCM from a WAV, receive confirmed deltas within ~300ms of frame arrival.
- `pytest cloud_server/tests/test_stt_ws.py::test_finalization_appends_event` — finalization writes an `utterance.event.committed` row.

**Mock contract for dependents:**
```ts
// /infer/llm request (iOS-parity shape, from sample-app/src/lib/localAnalysis.ts)
type InferLlmReq = { messages: Array<{role, content}>, options: CactusCompleteOptions, tools?: CactusTool[] };
type InferLlmRes = { response: string, functionCalls?: Array<{name, arguments}>, thinking?: string, timeToFirstTokenMs: number, totalTimeMs: number };
```
```json
// topic.event.changed payload
{"topic_id": "t_42", "label": "negotiating quantity", "prev_topic_id": "t_41", "confidence": 0.87}
```

---

### WS-05 — STT + agent inference + commit-review (VAH)

**Scope:**
- **R-24**: iOS self-mic STT — one `CactusSTT` instance on mic only, reusing `App.tsx:197-209` chunk queue. Emit `utterance.event.committed` via **WS-02's REST append endpoint** (not directly to the event log — WS-02 exposes `POST /calls/:id/events` for client-side appends of `utterance` events with `speaker: "self"`). *Boundary tradeoff: iOS appends directly via REST; desktop's utterances get appended by the server at `/infer/stt/ws` finalization. Awkward but saves writing a second WebSocket emitter on the iOS side.*
- **R-04**: Desktop browser-side PCM pump → WS-04's `/infer/stt` POST (non-streaming fallback path).
- **R-25**: Desktop browser-side PCM pump → WS-04's `/infer/stt/ws` WebSocket (primary path). `AudioWorkletNode` at 16kHz Int16.
- **R-05**: Agent inference tick on iOS (`CactusLM.complete` with `STAGE_CALLS_TOOL`, `forceTools:true`, `temperature:0, topK:1`, `/no_think` prefix, 3-tier extraction). Heuristic primary (`analyzeTranscriptHeuristically`) + FunctionGemma as decorator. On desktop, the equivalent round-trips to WS-04's `/infer/llm`. Output gets converted through a VAH-owned `src/lib/staging.ts` adapter to the R-27 `ToolStagedPayload` shape, and emitted via the client's own append (same path as utterances).
- **R-08 + R-26**: Commit-review pass. `src/lib/commitReview.ts` runs on a second on-device Gemma (plain Gemma-3 270M) loaded alongside FunctionGemma. Fires on `topic.event.changed` subscribed from the WS-02 event stream. Emits `tool.event.committed` or `tool.event.discarded` events via REST append. Day-1 benchmark: dual-resident memory/thermals; fall back to time-slice if OOM.

**Inputs from other workstreams:**
- From **WS-00**: `UtterancePayload`, `ToolStagedPayload`, `ToolCommittedPayload`, `ToolDiscardedPayload`. Day 0.
- From **WS-02**: `POST /calls/:id/events` (client-side event append endpoint) and the `/calls/:id/events` subscription WebSocket (to see `topic.event.changed`). Also the tool catalog read: `GET /users/:id/tools` (WS-07's, but WS-05 consumes it for the staging prompt's available-tools list).
- From **WS-04**: `/infer/stt/ws`, `/infer/stt`, `/infer/llm` endpoints.
- From **WS-07**: `GET /users/:id/tools` — the tool metadata needed for the R-05 prompt. WS-07 ships this before CP2.

**Outputs to other workstreams:**
- Client-emitted events into the shared log: `utterance.event.committed` (with `speaker: "self"`), `tool.event.staged`, `tool.event.committed`, `tool.event.discarded`. All conform to R-27.
- TS library exports in `apps/mobile/src/lib/` and `apps/desktop/src/lib/`: `makeStreamProcessor`, `stageToolCalls`, `reviewStagedCall`. Consumed by WS-06's dispatcher integration.
- A VAH-owned fixture: `server/tests/fixtures/salmon.jsonl` — pre-recorded `utterance` events. **Demo-reliability deliverable per plan Phase 0.6:** dispatcher + in-call UI (WS-06) can develop against this fixture without the STT pipeline running.

**Acceptance signal (no other WS running):**
- iPhone dev-client: record mic, see confirmed transcripts appear in logs, see `utterance` events posted to a stub server.
- Desktop browser: record mic, `/infer/stt/ws` returns partial transcripts within ~300ms.
- Feed the salmon fixture to the agent tick directly: confirm `STAGE_CALLS_TOOL` output contains `check_local_inventory({item:"salmon"})` at the expected turn.
- Feed "salmon → tuna" variant into `reviewStagedCall`: confirm second Gemma returns `{decision:"discard"}` for the stale salmon call.

**Mock contract for dependents:**
```ts
// tool.event.staged payload (emitted by the staging adapter)
{
  staging_id: "a7b2c1d4e5f6",
  tool: "check_local_inventory",
  args: {item: "salmon"},
  rationale: "Buyer mentioned needing salmon; should check inventory.",
  kind: "local"
}
```

---

### WS-06 — Shared dispatcher + in-call UI (CP2/CP3 slice)

**Scope:**
- **R-06**: Framework-free `packages/dispatcher` — pure TS state machine. Subscribes to the WS-02 event stream, dedupes staged calls by `(tool, canonical_args_hash)`, provides `useSyncExternalStore` hooks for both iOS and desktop. Maintains a materialized `{utterances, staged, committed, discarded, topic}` view.
- **R-17 CP2/CP3 slice**: Transcript `FlatList` (iOS) / `ScrollArea` (desktop) driven by dispatcher utterance array. Tool notification panel — staged grey, committed lit + result, discarded fade. Built **after** WS-03's shell is live.
- **R-16**: iOS Tools screen (read-only `FlatList` of `GET /users/:id/tools`, snapshotted into `useCallStore` at call start to keep the list stable mid-call).

**Inputs from other workstreams:**
- From **WS-00**: all payload types, for strong typing of the dispatcher's internal state.
- From **WS-02**: `/calls/:id/events` WebSocket subscription.
- From **WS-03**: existing route skeleton + `useCallStore` stub.
- From **WS-05**: nothing direct — dispatcher consumes events from WS-02, not from WS-05 directly. **This is the key decoupling that lets WS-06 develop against WS-05's fixture.**
- From **WS-07**: `GET /users/:id/tools`.

**Outputs to other workstreams:**
- Exported from `packages/dispatcher`:
  - `class Dispatcher { subscribe(callId, userId): unsubscribe; getState(): DispatcherState; stageToolCall(payload: ToolStagedPayload): void; commitStagedCall(staging_id): Promise<ToolResultPayload>; }`
  - `useDispatcherState(callId): DispatcherState` — React hook.
- Shared in-call UI components (platform-specific mounts): `TranscriptPane`, `ToolPanel`, `TopicBadge`.

**Acceptance signal (no other WS running):**
- Point WS-06 at WS-05's `salmon.jsonl` fixture replayed into a stub event stream. Watch transcript pane populate in order, watch staged panel light up at `staged` events, watch topic badge flip at `topic.event.changed`. Confirms CP2 UI flow end-to-end without STT/agent actually running.
- TypeScript: `pnpm --filter dispatcher test` — unit tests on dedup, idempotency, `staging_id` correlation.

**Mock contract for dependents:**
```ts
export interface DispatcherState {
  utterances: Array<UtterancePayload & {seq: number}>;
  staged: ToolStagedPayload[];
  committed: Array<ToolCommittedPayload & {result?: ToolResultPayload}>;
  discarded: ToolDiscardedPayload[];
  topic: TopicChangedPayload | null;
  status: 'connecting' | 'connected' | 'ended';
}
```

---

### WS-07 — Tool execution + OAuth + catalog

**Scope:**
- **R-09**: Two local tools — `update_local_todo`, `check_local_inventory`. iOS backend: `expo-file-system` JSON blob. Desktop backend: `idb-keyval`. `LocalStore` interface with platform injection.
- **R-10**: Cloud tool endpoint `POST /tools/{tool_name}/invoke` body `{call_id, user_id, args, conversation_context}` → `{status, result, summary}`. Four tools: three direct-API (`log_purchase_to_sheet`, `add_to_google_tasks`, `create_google_calendar_event`) + one LLM-reasoning (`debug_oncall_issue`). OAuth one-time flow at `/oauth/google/start` → `/oauth/google/callback` writing `user_google_tokens` in SQLite. Pre-run both demo users before demo day.
- **R-22**: Extend `sample-server/sample_server/vendor_paths.py:ensure_repo_paths` to add `~/src/iriai/iriai-build-v2/src`. Wire `DefaultWorkflowRunner(runtimes={"agent.claude": ClaudeAgentRuntime(...), "agent.codex": CodexAgentRuntime(...), "auto": AutoApproveRuntime()})`. Do NOT modify `python-iriai-compose`. Used only by the LLM-reasoning cloud tool.
- **R-11**: Tool registry. Two registries (`apps/mobile/src/tools`, `cloud_server/tools`) with uniform metadata. `GET /users/:id/tools` merges registry + `UserToolConfig` overrides. `PUT /users/:id/tool-config` body `{tool_name, enabled, trigger_override}`. Owns the `user_tool_configs` SQLite table (not WS-02).

**Inputs from other workstreams:**
- From **WS-00**: `ToolResultPayload` + `ToolCommittedPayload`; Google credentials (OAuth client + service-account JSON).
- From **WS-02**: `PersistentEventLog` (for appending `tool.event.result` after a cloud tool executes), and `users` table for the foreign key.
- From **WS-04**: iriai-build-v2 path resolution needs no cross-WS help, but **depends on WS-04's FastAPI lifespan bringing up `BackendRegistry` once** — for the LLM-reasoning tool.

**Outputs to other workstreams:**
- HTTP endpoint: `POST /tools/{tool_name}/invoke` → `ToolResultPayload`.
- HTTP endpoint: `GET /users/:id/tools` → `list[{name, kind, default_description, args_schema, enabled, trigger_override?}]`. Consumed by WS-05 (agent prompt), WS-06 (Tools screen), WS-08 (dashboard).
- HTTP endpoint: `PUT /users/:id/tool-config` body `{configs: list[{tool_name, enabled, trigger_override?}]}`. Consumed by WS-08.
- OAuth flow: `GET /oauth/google/start?user_id=X` → redirect → `GET /oauth/google/callback?code=Y&state=X` → writes `user_google_tokens(user_id, refresh_token, scopes)`.
- Side effect of commit: on `tool.event.committed` observed on the bus, trigger execution and append `tool.event.result`. **This is the dispatcher→WS-07 commit path:** commit events emitted by WS-05 are picked up by a WS-07 worker that routes to local-or-cloud.

**Acceptance signal (no other WS running):**
- `curl -X POST /tools/log_purchase_to_sheet/invoke -d '{"call_id":"t","user_id":"alice","args":{"item":"salmon","qty":15,"unit_price":7}}'` → 200, Google Sheet has a new row.
- `curl -X POST /tools/debug_oncall_issue/invoke -d '{"call_id":"t","user_id":"alice","args":{"error_text":"..."}}'` → 200, `result.summary` contains a plausible RCA sentence.
- Device-local: stage and commit `update_local_todo({item:"buy salmon", status:"done"})`, read back `check_local_inventory` after a reload to confirm persistence.
- `pytest cloud_server/tests/test_oauth_flow.py` — refresh token round-trip with mocked Google.

**Mock contract for dependents:**
```json
// POST /tools/log_purchase_to_sheet/invoke response
{"status":"ok","result":{"sheet_row":42},"summary":"Logged 15 lb salmon @ $7/lb to row 42."}
```
```json
// GET /users/alice/tools
[
  {"name":"check_local_inventory","kind":"local","default_description":"Check how much of an item is in stock.","args_schema":{...},"enabled":true},
  {"name":"log_purchase_to_sheet","kind":"cloud","default_description":"Append a purchase row to the shared sheet.","args_schema":{...},"enabled":true}
]
```

---

### WS-08 — Dashboard UI

**Scope:**
- **R-19**: `/dashboard/users/[userId]/tools` — shadcn Switch + Textarea per tool, TanStack Query, `PUT /users/:id/tool-config`. CP3.
- **R-20**: `/dashboard/users/[userId]/contacts` — shadcn DataTable + Dialog, TanStack Query. CP1 (parallel to iOS contacts).
- **R-21**: `/dashboard/users/[userId]/calls/[callId]` — parts-array view sorted `(ts, seq)`, correlate staged↔committed/discarded/result by `staging_id`. CP3.

**Inputs from other workstreams:**
- From **WS-00**: payload types for the Zod-validated call-detail view.
- From **WS-02**: `GET /users`, `GET /contacts` (+ POST), `GET /calls`, `GET /calls/:id`.
- From **WS-07**: `GET /users/:id/tools`, `PUT /users/:id/tool-config`.

**Outputs to other workstreams:** None. WS-08 is a pure consumer.

**Acceptance signal (no other WS running):**
- Point dashboard at a backend seeded with the salmon fixture. Contacts page lists the two demo users. Tool config page toggles + saves. Call history detail page renders the full interleaved parts array with staged/committed cards sharing the same `staging_id`.

**Mock contract for dependents:** N/A.

---

## Critical path analysis

### The Gantt picture (compressed)

```
Day 0 ─────────── Day 1 ──────── Day 2 ─────── Day 3 ──── Day 4 ─── Day 5 ──── Day 6 ─── Day 7 ─── Day 8
[WS-00 R-27]─────>
                  [WS-01 signaling + WebRTC]────────────>
                  [WS-02 event log + REST]────────>
                                                  [WS-03 shells CP1]──>
                                                                      ||
                                                                      CP1 ✓ (end of day 3)
                                                                      ||
                  [WS-04 topic + /infer]──────────────────────>
                  [WS-05 STT+agent (iOS parallel to desktop)]────────────────────>
                                                                         [WS-06 dispatcher + in-call UI]──>
                                                                                                        ||
                                                                                                        CP2 ✓ (end of day 6)
                                                                                                        ||
                  [WS-07 OAuth + tools + catalog]─────────────────────────────────────>
                                                                                        [WS-07 wire commit path]─>
                  [WS-08 dashboard — Contacts early, tools/calls later]──────────────────────────────────>
                                                                                                                ||
                                                                                                                CP3 ✓ (end of day 8)
```

### Longest rope to CP1 (3 days after day 0)

```
WS-00 (R-27 schemas + pnpm + dylib)       day 0  [0.5d]
    → WS-01 signaling relay (R-02)         day 1  [1.0d]     ── parallel: WS-02 event log for call_started/ended
    → WS-01 WebRTC client glue (R-01)      day 2  [1.0d]     ── parallel: WS-03 Contacts screens from WS-02 REST
    → WS-03 iOS shell + hang-up (R-15/R-17 hdr) day 3 [1.0d] ── parallel: WS-03 desktop shell + hang-up
    → CP1 dry-run                           day 3 eve
```

**Merge point at CP1:** signaling endpoint + WebRTC wired on BOTH clients + Contacts page on both + call screen with hang-up on both. Four things must all be green.

**Compression move:** the plan.md skeleton puts WS-01 and WS-03 on a single TL. With the split in this decomposition (separate WS-03 owner for client shells), WS-01 and WS-03 run in parallel on days 1–2, not in series. **~1 day saved on CP1.**

### Longest rope to CP2 (3 days after CP1, 6 days after day 0)

```
CP1 baseline (day 3) + already-running WS-04/WS-05 begun day 1 in parallel:
    WS-04 topic projection (R-07) + /infer/{stt,llm,stt/ws} (R-13, R-25 server)   days 1–4  [4d]
    WS-05 iOS self-mic STT (R-24) + desktop STT client (R-04/R-25) + agent tick (R-05)
                                                                                   days 2–5  [4d]
    WS-06 dispatcher (R-06) + in-call UI transcript/staged (R-17) + Tools screen (R-16)
                                                                                   days 3–6  [4d, starts after WS-03 shell + salmon fixture]
    → CP2 dry-run  day 6 eve
```

**Merge point at CP2:** all five of WS-02 (event subscription WS), WS-04 (topic events firing), WS-05 (utterances and staged events being emitted), WS-06 (dispatcher rendering them), WS-07-early (`GET /users/:id/tools` returning something for the agent prompt) must be green.

**Compression move 1:** the salmon fixture (WS-05 deliverable per plan Phase 0.6) unblocks WS-06 on day 3 even if WS-05's real STT is still shaky. **~1 day saved.**

**Compression move 2:** centralizing `utterance.event.committed` emission on the server inside `/infer/stt/ws` finalization (WS-04) means WS-06's dispatcher has a **single** event source for both speakers. The alternative — each client directly appending its own utterances and the dispatcher unioning two streams with dedup — was the original plan.md v0 shape. Centralizing is the compression; it adds ~2h to WS-04 and saves ~1d of WS-06 dedup-and-ordering pain.

**Compression move 3 (controversial):** the iOS self-mic path (R-24) appends utterances via REST `POST /calls/:id/events` rather than via the `/infer/stt/ws` WebSocket. Asymmetric with desktop, yes — but the iOS app already has a working `CactusSTT` pipeline that produces finalized text. Running it through WS-04's server-side STT would waste on-device compute and add a round-trip. Accept the asymmetry; WS-02 exposes one REST append endpoint that both clients can write to; the shape is the same `utterance.event.committed` envelope on the wire.

### Longest rope to CP3 (2 days after CP2, 8 days after day 0)

```
CP2 baseline (day 6) + already-running WS-07 (OAuth setup + tool handlers) from day 1:
    WS-07 OAuth + direct-API tools + iriai runtime wiring       days 1–6  [6d — OAuth is the long pole]
    WS-05 commit-review on second on-device Gemma (R-08+R-26)   days 5–7  [3d — starts after R-05 is stable]
    WS-07 commit-path wiring (dispatcher subscribes to
           tool.event.committed, invokes handlers, appends result)  days 7  [1d]
    WS-08 call-history + tool-config dashboard pages             days 5–7  [3d, parallel]
    CP3 dry-run                                                   day 8
```

**Merge point at CP3:** commit-review working on device + OAuth tokens live + all four cloud tool handlers returning 200 + dispatcher→commit path wired + dashboard call-history view rendering.

**Compression moves:**
- **OAuth pre-consent runs from day 1** (WS-07 owns a pre-demo ritual: re-consent the two demo Gmails on demo-day morning — plan.md risk 6). Hiding this on the critical path would push CP3 by days. Making it a day-1 deliverable gates the risk early.
- **Google Sheets uses a service account**, not per-user OAuth. Zero user-auth roundtrip for the salmon-purchase demo. Tasks + Calendar use per-user OAuth but those are for Demo B only and pre-consented.
- **Dual-Gemma co-residency benchmark is day 1**, not at CP3 integration time. If it OOMs, the time-slice fallback path is known on day 1 and WS-05 doesn't discover this on day 7.

### Merge-point "all of these must complete" gates

- **CP1 gate:** WS-01 + WS-02 (Contacts REST + event-log stub enough) + WS-03 both clients.
- **CP2 gate:** WS-02 event-subscription WS + WS-04 (topic + `/infer/{stt,llm,stt/ws}`) + WS-05 (iOS+desktop STT + agent tick) + WS-06 (dispatcher + in-call UI) + WS-07-early (`GET /users/:id/tools`).
- **CP3 gate:** WS-05 commit-review + WS-07 full (OAuth pre-consented + all four cloud tool handlers + commit-path wiring) + WS-08 call-history page + R-27 schemas still holding (no inline object literals anywhere).

### Before vs. after — concrete day deltas

| Step | plan.md v0 linear | This decomposition | Saved |
|---|---|---|---|
| R-27 + day-0 prereqs | day 0 | day 0 | 0 |
| Signaling + WebRTC clients | days 1–3 (one TL) | days 1–2 (WS-01 + WS-03 parallel) | **~1d** |
| Contacts + call shells | days 2–3 | days 2–3 (same owner block, parallel with signaling) | 0 |
| STT + `/infer/*` + topic | days 4–6 | days 1–5 (WS-04+WS-05 start earlier in parallel with CP1 work; compressed by salmon fixture) | **~1d** |
| Dispatcher + in-call UI | days 5–7 | days 3–6 (starts against fixture before real STT lands) | **~1d** |
| Commit-review + tools + OAuth | days 7–8 | days 1–8 (OAuth from day 1, commit-review overlaps agent-tick stabilization) | **~1d** |
| Dashboard | days 8 | days 5–7 (WS-08 runs parallel from day 5) | **~1d** |

Rough net: plan.md v0 is CP1 day 3 / CP2 day 7 / CP3 day 9–10. This decomposition targets **CP1 day 3 / CP2 day 6 / CP3 day 8**. Biggest single lever is the salmon fixture unblocking WS-06 before WS-05's STT is fully stable.

---

## Notes for synthesis lead

**Aggressive cuts I made (be aware):**

1. **WS-02 does NOT own `UserToolConfig`.** I moved that table + REST into WS-07 because tool catalog + per-user overrides read/write as one unit, and separating them forces WS-02 and WS-07 to coordinate on migrations. The tradeoff: WS-02's "dashboard REST backend" scope is slightly smaller than plan.md's R-14 blob. Could flip back if that's uncomfortable.

2. **R-17 is split across WS-03 (CP1 header + hang-up) and WS-06 (CP2 transcript + staged, CP3 commit render).** plan.md keeps R-17 whole under TL. Splitting lets the CP1 shell land without waiting for dispatcher work to begin. Awkward because "the in-call screen" is owned by two people, but they touch different regions.

3. **iOS appends utterances via REST; desktop utterances get written by the server at `/infer/stt/ws` finalization.** Asymmetric boundary. Cleaner alternative would be desktop also appending via REST after server STT returns a finalized text — but that's one extra round-trip for the desktop for no gain. Or: iOS also goes through `/infer/stt/ws` — wastes on-device Cactus. The asymmetry buys ~1 day.

4. **WS-04 owns the presenter-override `POST /calls/:id/force-topic`.** plan.md risk 7 says wire a hidden hotkey; someone has to own the endpoint. WS-04 does, because it's the topic projection's fallback.

5. **Moved R-16 (iOS Tools screen) into WS-06, not WS-03.** It's read-only, consumes `GET /users/:id/tools`, renders a FlatList. Could go with the shell work (WS-03) OR with the dispatcher work (WS-06). I chose WS-06 because it shares the `useCallStore` pattern, but it could equally be WS-03.

**Conservative cuts (could tighten further but I didn't):**

6. **WS-08 dashboard still has three distinct pages.** Could collapse into two (merge Contacts into the main dashboard layout, drop a dedicated Contacts page since iOS's add-contact modal is the primary add path). Left it alone because the PRD is explicit.

7. **Commit-review (R-26) stays in WS-05 with VAH.** It could arguably be its own micro-WS since it depends on a second model load and is independently benchmarkable. Left it with VAH because the prompt work is the same skill as the staging prompt.

8. **Did not split `/infer/stt` (POST) from `/infer/stt/ws`.** Both live in WS-04 because they share the Cactus model handle. Could give the WS variant to WS-05 since WS-05 has the most to lose if it's slow. Judgment call.

**Things I couldn't decide:**

- **Who runs the topic projection's LLM call?** WS-04 either calls Cactus via `/infer/llm` locally in-process (fast, model already loaded) or it calls Claude/Codex via iriai-compose (slower, separate infra). I assumed `/infer/llm` local for CP2 simplicity; `implementation-research-web-topic.md` A1 (embedding + sliding window) as a lexical fallback. Synthesis lead should confirm.

- **Does `POST /calls/:id/events` allow arbitrary client-appended events or only utterances?** WS-05 appends utterances and tool events from iOS; I wrote the endpoint as "general client-side append with Pydantic validation." Some teams will want to restrict client writes to `utterance` only and gate `tool_*` writes to the server. Either works for the hackathon; defaulting to open with R-27 validation.

- **Day-1 OAuth pre-consent happens on whose laptop?** WS-07 runs the flow, but if the demo machine is different from the dev machine, tokens minted on dev may not be readable on the demo Mac unless the SQLite DB is copied. Flag for synthesis: "WS-07 must run the OAuth consent flow on the *demo* machine, not dev."
