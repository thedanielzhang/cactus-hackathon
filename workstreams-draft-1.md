# Workstreams draft — Maximum parallelism

## Optimization target

Slice the project into the largest number of independently-implementable workstreams so 8 implementers can stay busy from day 1; accept more contract surface (event schemas, REST endpoints, TS interfaces published early as stubs) as the cost of keeping everyone unblocked.

## Workstream table

| WS-ID | Name | R-IDs covered | Owner profile | Depends on | CP unlocked |
|---|---|---|---|---|---|
| WS-00 | Schema & contract backbone (day-0) | R-27 | Python+TS generalist, MAD-fluent | — | CP1, CP2, CP3 (prereq for all) |
| WS-01 | Event store + persistence | R-12, R-23 | Python backend (MAD lift) | WS-00 | CP1 (lifecycle), CP2 (utterance/topic), CP3 (tool) |
| WS-02 | Signaling + call lifecycle | R-02 | Python backend (FastAPI/WS) | WS-00, WS-01 | CP1 |
| WS-03 | WebRTC transport (iOS + desktop) | R-01 | RN+browser generalist | WS-02 (signaling contract) | CP1 |
| WS-04 | Dashboard REST + SQLite schema | R-14 | Python backend (CRUD) | WS-00 | CP1 (contacts), CP3 (full) |
| WS-05 | Topic projection | R-07 | Python backend (MAD-fluent, ML-literate) | WS-00, WS-01 | CP2 |
| WS-06 | On-device STT + agent tick (iOS) | R-24, R-05 | RN+Cactus expert (VAH) | WS-00 | CP2 |
| WS-07 | Inference proxy + desktop STT | R-04, R-13, R-25 | Python backend (Cactus runtime) | WS-00 | CP2 |
| WS-08 | Commit-review (second Gemma) | R-08, R-26 | RN+Cactus expert (VAH) | WS-00, WS-06 (tool shape) | CP3 |
| WS-09 | Shared dispatcher (TS package) | R-06 | TS generalist | WS-00 | CP2 (staging), CP3 (commit) |
| WS-10 | On-device tools (local-state) | R-09 | TS generalist | WS-00, WS-09 (interface) | CP3 |
| WS-11 | Cloud direct-API tools + OAuth | R-10 (direct API half) | Python backend (Google APIs) | WS-00, WS-04 (OAuth tokens) | CP3 |
| WS-12 | Cloud LLM-reasoning tool + runtime | R-22, R-10 (LLM half) | Python backend (iriai) | WS-00 | CP3 |
| WS-13 | Tool catalog + per-user config | R-11 | TS + Python generalist | WS-00, WS-04 | CP3 |
| WS-14 | iOS app screens | R-15, R-16, R-17 | RN frontend | WS-00, WS-09 | CP1 (header), CP2 (transcript+staged), CP3 (commit) |
| WS-15 | Desktop parity client | R-18 | Next.js frontend | WS-00, WS-09 | CP1, CP2, CP3 |
| WS-16 | Dashboard pages | R-19, R-20, R-21 | Next.js frontend | WS-00, WS-04 | CP1 (contacts page), CP3 (full) |

Total: 17 workstreams (WS-00 is the day-0 blocker; WS-01 through WS-16 can all start the moment WS-00 lands, which is designed to be a half-day deliverable).

Note on R-03: superseded, not assigned. Every other R-ID in PRD §5 appears in exactly one workstream above.

---

## Per-workstream detail

### WS-00 — Schema & contract backbone (day-0)

**Scope:**
- R-27: Publish the canonical event envelope + all payload schemas in both Python (Pydantic — `cloud_server/events/schemas.py`) and TypeScript (Zod — `packages/api-types/src/events.ts`), plus the `staging_id` derivation. Also publishes REST request/response types for R-14 endpoints as Zod/Pydantic twins so dependents (WS-04, WS-11, WS-13, WS-15, WS-16) can import instead of hand-writing shapes.

**Inputs from other workstreams:** None (day-0).

**Outputs to other workstreams (all WS-01 through WS-16 consume):**
- Python: `cloud_server.events.schemas` exporting `EventEnvelope`, `UtterancePayload`, `TopicChangedPayload`, `ToolStagedPayload`, `ToolCommittedPayload`, `ToolDiscardedPayload`, `ToolResultPayload`, `CallStartedPayload`, `CallEndedPayload`, plus a `make_staging_id(call_id, topic_id, tool, args) -> str` helper.
- TypeScript: `@cactus/api-types` exporting Zod schemas and derived `z.infer` types with the same names. Plus REST request/response types for R-14 endpoints (`User`, `Contact`, `UserToolConfig`, `Call`).
- Round-trip test: `packages/api-types/tests/round-trip.test.ts` + `cloud_server/tests/test_schemas_round_trip.py`.

**Concrete envelope (Python)** — exact shape dependents can use today:
```python
class EventEnvelope(BaseModel):
    event_id: str  # uuid4
    call_id: str
    subject: str  # event kind, e.g. "utterance"
    seq: int | None = None  # assigned by PersistentEventLog at append
    ts: datetime
    correlation_id: str | None = None
    causation_id: str | None = None
    payload: (
        UtterancePayload | TopicChangedPayload | ToolStagedPayload
        | ToolCommittedPayload | ToolDiscardedPayload | ToolResultPayload
        | CallStartedPayload | CallEndedPayload
    )
```

**Acceptance signal:** `pnpm --filter @cactus/api-types test` and `pytest cloud_server/tests/test_schemas_round_trip.py` both pass. A fixture envelope encodes in Python, parses in TS, re-encodes, parses back in Python — byte-identical.

**Mock contract for dependents:**
Ship a fixture file `packages/api-types/fixtures/events.json` with one example of every event kind (same fixture Python reads for its round-trip test). Example `ToolStagedPayload`:
```json
{
  "event_id": "01J...", "call_id": "call_demo_salmon", "subject": "tool_staged",
  "seq": 12, "ts": "2026-04-18T10:00:12.345Z",
  "payload": {
    "staging_id": "a3f2c1b49d0e", "tool": "check_local_inventory",
    "args": {"item": "salmon"}, "rationale": "Bob asked how much", "kind": "local"
  }
}
```

---

### WS-01 — Event store + persistence

**Scope:**
- R-12: Append-only event log, in-memory bus, projections (call summary, transcript, tool timeline).
- R-23: `PersistentEventLog(EventLog)` subclass that writes each append to SQLite before notifying subscribers; `seq` assigned monotonically per-call under a lock.

**Inputs from other workstreams:**
- WS-00 → `EventEnvelope` and all payload types. Day 0.

**Outputs to other workstreams:**
- Python module `cloud_server.events`: `PersistentEventLog` (with `append(envelope) -> None`, `wait_for_events(call_id, after_seq) -> AsyncIterator[EventEnvelope]`), `SubjectBus` (pub/sub on `subject`), and three projections (`build_transcript(call_id)`, `build_tool_timeline(call_id)`, `build_call_summary(call_id)`).
- WebSocket fan-out endpoint `GET /calls/{call_id}/events/ws` that streams every new `EventEnvelope` matching the call to subscribed clients. Consumed by WS-09 (dispatcher), WS-14, WS-15, WS-16.
- REST: `GET /calls/{call_id}/events?after_seq=N` returning `list[EventEnvelope]` for replay/history.

**Acceptance signal:** Kill the server mid-test, restart, `GET /calls/{id}/events` returns every previously-appended event in seq order. `pytest cloud_server/tests/test_event_log.py` green with a SQLite file on disk.

**Mock contract for dependents:** While WS-01 is being built, WS-02/WS-05/WS-11/WS-12 can write against a stub `EventLog` protocol:
```python
class EventLogProtocol(Protocol):
    async def append(self, envelope: EventEnvelope) -> None: ...
    async def wait_for_events(self, call_id: str, after_seq: int = 0) -> AsyncIterator[EventEnvelope]: ...
```
Ship `cloud_server/events/stub.py:InMemoryEventLog` (just a `deque` + `asyncio.Event`) on day 0.5 so dependents don't block on SQLite.

---

### WS-02 — Signaling + call lifecycle

**Scope:**
- R-02: FastAPI `/signaling/{call_id}` WebSocket that relays offer/answer/ICE blindly between two peers and emits `call_started` / `call_ended` events into the event log. `call_state_changed` projection derivable from `(call_started, peer_count)`.

**Inputs from other workstreams:**
- WS-00 → `CallStartedPayload`, `CallEndedPayload`. Day 0.
- WS-01 → `EventLogProtocol.append(envelope)` (can use `InMemoryEventLog` stub on day 0.5, swap to `PersistentEventLog` when ready).

**Outputs to other workstreams:**
- Endpoint `WS /signaling/{call_id}` accepting `{type: "offer"|"answer"|"ice", sdp?, candidate?}` JSON messages; server sends `{type: "peer_count", count: 1|2}` on connect and `{type: "peer_joined"|"peer_left"}` on transitions.
- Event emissions into the log (via WS-01).
- Small Python helper `cloud_server.signaling.register(app, event_log)` for mounting.

**Acceptance signal:** Two raw websocket clients connect to `/signaling/call_test`, exchange JSON frames, server relays correctly, `GET /calls/call_test/events` shows `call_started` then `call_ended` after both disconnect.

**Mock contract for dependents (WS-03):** A stub signaling server with the exact same JSON message shapes is trivial — WS-03 can unit-test against a localhost version from day 1. Publish the TS client protocol in `@cactus/api-types/signaling.ts`:
```ts
export type SignalingMsg =
  | { type: "offer" | "answer"; sdp: string }
  | { type: "ice"; candidate: RTCIceCandidateInit }
  | { type: "peer_count"; count: 1 | 2 }
  | { type: "peer_joined" | "peer_left" };
```

---

### WS-03 — WebRTC transport (iOS + desktop)

**Scope:**
- R-01: `RTCPeerConnection` lifecycle on both iOS (`react-native-webrtc@124.0.7` via Expo config plugin) and desktop (browser-native). Single ICE server `stun:stun.l.google.com:19302`. Unified Plan. Hang-up cleans up senders + closes pc + closes signaling WS. iOS audio session owned by `react-native-webrtc` (no app-level `AVAudioSession.setCategory`). `UIBackgroundModes = [audio, voip]` + `NSMicrophoneUsageDescription`.

**Inputs from other workstreams:**
- WS-02 → `SignalingMsg` TS type + WebSocket URL. Day 1.

**Outputs to other workstreams:**
- TS module `packages/rtc/src/peer.ts` exporting `createPeer({callId, role: "caller"|"callee", signalingUrl}) -> { pc, localStream, remoteStream$, hangup }`. Consumed by WS-14 (iOS in-call screen) and WS-15 (desktop in-call page).
- The local `MediaStream` handle is the sole mic source for both STT (WS-06 on iOS, WS-07 desktop) and WebRTC send — single mic consumer per device.

**Acceptance signal:** Two browser tabs at `localhost:3000/call/test` exchange clean 30s audio. iPhone dev-client ↔ desktop tab exchanges clean 30s audio with loudspeaker routing confirmed. Hang-up tears down on both sides.

**Mock contract for dependents:** Expose `createPeerMock({onLocalStream, onRemoteStream})` that returns a fake `MediaStream` carrying a silent tone so WS-14/WS-15 UI work doesn't wait for real WebRTC.

---

### WS-04 — Dashboard REST + SQLite schema

**Scope:**
- R-14: `User`, `Contact`, `UserToolConfig`, `Call` CRUD. SQLite schema, Pydantic response models, mount into same FastAPI factory as WS-02/WS-07.

**Inputs from other workstreams:**
- WS-00 → REST request/response Zod/Pydantic twins. Day 0.

**Outputs to other workstreams:**
- Endpoints:
  - `GET /users` → `list[UserOut]`
  - `GET /users/{id}` → `UserOut`
  - `GET /users/{id}/contacts`, `POST /users/{id}/contacts`, `PUT /contacts/{id}`, `DELETE /contacts/{id}`
  - `GET /users/{id}/tool-config`, `PUT /users/{id}/tool-config` (full replace of the user's enabled-set + overrides)
  - `GET /users/{id}/calls`, `GET /calls/{id}` (returns rebuilt projections from WS-01)
  - `GET /oauth/google/start?user_id=`, `GET /oauth/google/callback` (writes `user_google_tokens` for WS-11)
- SQLite schema file `cloud_server/db/schema.sql` is the single source of truth.
- `cloud_server/db/seeds.py` preloads two demo users (Alice, Bob) and the six tools so every dependent has real data on boot.

**Acceptance signal:** `pytest cloud_server/tests/test_rest.py` covers every endpoint; seed script runs; `curl /users` returns 2 users.

**Mock contract for dependents:** `GET /users`, `GET /users/{id}/contacts` are needed by WS-16 (dashboard), WS-14 (iOS Contacts), WS-15 (desktop Contacts) before their real owners are done. Ship a 20-line `msw` handler set in `@cactus/api-types/msw` so frontends can develop against fixtures until the real server lands.

---

### WS-05 — Topic projection

**Scope:**
- R-07: Subscribe to `utterance` events from the call's event stream, debounce ~1–2s, emit `topic_changed` events back into the log. Lift `AnalyzerInputSnapshot`/`AnalyzerReply`/`TopicSummary`/`TopicShift`/`reconcile_topics` + `PromptPolicy.analyzer_prompt` from `multi-agent-demo/src/mafia/policies.py` and `workers.py`, keyed by `call_id` not `agent_id`. Expose one sensitivity knob. Wire a presenter-override endpoint `POST /calls/{id}/topic/manual-advance` that emits a `topic_changed` directly (demo backstop for an under/over-firing detector).

**Inputs from other workstreams:**
- WS-00 → `UtterancePayload`, `TopicChangedPayload`. Day 0.
- WS-01 → `EventLog.wait_for_events(call_id, subject="utterance")` + `EventLog.append(topic_changed_envelope)`. Day 0.5 (via stub).

**Outputs to other workstreams:**
- Python service `cloud_server.projections.topic.TopicProjectionWorker` with `start(call_id)` / `stop(call_id)`.
- Event emissions of kind `topic_changed` into the log.
- REST: `POST /calls/{id}/topic/manual-advance` with body `{label}` (demo override).

**Acceptance signal:** Feed the salmon fixture (`server/tests/fixtures/salmon.jsonl`) into an isolated projection worker — expect ≥3 `topic_changed` events at roughly the expected positions. Manual-advance endpoint emits a `topic_changed` envelope synchronously.

**Mock contract for dependents (WS-09 dispatcher, WS-06 agent tick):** The events are already pinned by WS-00 schemas. For development without a live projection, WS-09/WS-06 can subscribe to the event stream and handle absence-of-topic-changed gracefully — the manual-advance REST endpoint lets any dependent inject topics on-demand during their own tests.

---

### WS-06 — On-device STT + agent tick (iOS)

**Scope:**
- R-24: Single `CactusSTT` on mic only; factor into reusable `makeStreamProcessor({sttRef, speakerLabel, onConfirmedDelta})` (so WS-07 desktop can reuse the shape). Emit `utterance{speaker:"self"}` envelopes into the event log via a REST/WS append hook.
- R-05: Agent inference tick via FunctionGemma on each finalized utterance and each `topic_changed`. Output `staged_tool_calls` per R-27 `ToolStagedPayload` — `src/lib/staging.ts` exports a function that returns the payload verbatim (dispatcher consumes only that, never raw FunctionGemma envelopes). Heuristic fallback `analyzeTranscriptHeuristically` is the primary path for demo reliability; FunctionGemma decorates with rationale.

**Inputs from other workstreams:**
- WS-00 → `UtterancePayload`, `ToolStagedPayload`. Day 0.
- WS-01 → append endpoint `POST /calls/{id}/events` (WS-01 publishes a small REST-wrapper over `EventLog.append` specifically for client emitters). Day 0.5 stub is sufficient.
- WS-03 → local `MediaStream` from `createPeer(...)`.

**Outputs to other workstreams:**
- iOS module `apps/mobile/src/agent/pipeline.ts` exporting `startAgentPipeline({callId, speakerLabel, tools, eventSink}) -> { stop }`.
- `src/lib/staging.ts:stageCalls(transcript, topic, tools) -> ToolStagedPayload[]` — pure function, testable without RN runtime.

**Acceptance signal:** Unit test `stageCalls` against the salmon transcript fixture; expect `check_local_inventory({item:"salmon"})` to be among the staged outputs at the right turn. End-to-end: on a physical iPhone, speaking "I need 15 pounds of salmon" produces an `utterance` envelope on the wire within ~1s and a `tool_staged` envelope within ~2s.

**Mock contract for dependents (WS-08 commit-review, WS-09 dispatcher):** The staging payload shape is fixed by WS-00. Ship `src/lib/staging.fixtures.ts` with 5 canned staged-call arrays keyed by salmon-script turn, so WS-08 and WS-09 can develop commit/dispatch logic without running Cactus.

---

### WS-07 — Inference proxy + desktop STT

**Scope:**
- R-13: `/infer/llm` FastAPI endpoint wrapping `cactus_init/complete` — accepts the exact `{messages, options, tools}` shape `CactusLM.complete` takes on iOS, returns the exact `CactusLMCompleteResult` shape. Warm at lifespan startup. Global `asyncio.Lock`. Fallback: Claude via `ClaudeBackend`.
- R-04: `POST /infer/stt` endpoint, same session-key convention.
- R-25: `/infer/stt/ws` WebSocket streaming path. Same `{call_id, speaker, stream_id, sample_rate}` session open. Returns `{confirmed, pending, confidence}` per chunk; finalizes into `utterance` events (appended directly into WS-01's event log server-side when a segment finalizes, *or* echoed back to desktop for client-side append — pick one: server-side append is simpler and ensures parity with iOS).

**Inputs from other workstreams:**
- WS-00 → `UtterancePayload`. Day 0.
- WS-01 → append hook (same as WS-06). Day 0.5 stub.

**Outputs to other workstreams:**
- Endpoints `POST /infer/stt`, `WS /infer/stt/ws`, `POST /infer/llm`.
- `packages/api-types/src/infer.ts` exports:
```ts
export const InferLlmRequest = z.object({
  messages: z.array(z.any()), options: z.any(), tools: z.array(z.any()).optional(),
});
export const InferLlmResponse = z.object({
  response: z.string(), functionCalls: z.array(z.any()).optional(),
  thinking: z.string().optional(), timeToFirstTokenMs: z.number(),
  totalTimeMs: z.number(), confidence: z.number().optional(),
  cloud_handoff: z.any().optional(),
});
```

**Acceptance signal:** `curl -X POST /infer/llm -d '{messages:...}'` returns a completion in <3s on the dev laptop. `websocat /infer/stt/ws` streams back partial transcripts within 300ms of PCM frames.

**Mock contract for dependents (WS-15 desktop client):** Run `POST /infer/stt` against a stub that returns canned "I need 15 pounds of salmon" tokens — available day 1 as `cloud_server/inference/stub.py`.

---

### WS-08 — Commit-review (second Gemma)

**Scope:**
- R-26: Second on-device Gemma (plain 270M base, optionally 1B) loaded alongside FunctionGemma. `src/lib/commitReview.ts` clones `localAnalysis.ts`; `REVIEW_STAGED_CALL_TOOL` with args `{decision: 'commit'|'discard', confidence, reason}`. Reasoning-field-first-then-decision ordering. One-shot negative example. Day-1 benchmark for co-residency; time-slice fallback.
- R-08: Logic that receives a `topic_changed`, walks the staged buffer for the just-ended topic, invokes `commitReview.ts` per staged call, emits `tool_committed` or `tool_discarded` envelopes. Defers carry into next topic's buffer (max 1).

**Inputs from other workstreams:**
- WS-00 → `ToolStagedPayload`, `ToolCommittedPayload`, `ToolDiscardedPayload`. Day 0.
- WS-06 → `stageCalls` output shape (already pinned by WS-00; but WS-08 reuses the same Cactus runtime instance FunctionGemma sits in).
- WS-09 → staged-buffer API — dispatcher exposes `getStagedForTopic(topicId) -> ToolStagedPayload[]`. Needed end of CP2 phase.

**Outputs to other workstreams:**
- `src/lib/commitReview.ts:reviewStagedCall(staged, resolvedTopicLabel) -> {decision, confidence, reason}`. Pure async function.
- `src/agent/commit-loop.ts:runCommitLoop({dispatcher, eventSink})` — subscribes to `topic_changed`, walks staged, emits `tool_committed`/`tool_discarded`.

**Acceptance signal:** Given the salmon-→-tuna contradiction fixture, the commit loop emits `tool_discarded{staging_id: <salmon>}` and `tool_committed{staging_id: <tuna>}` at topic end.

**Mock contract for dependents (WS-09 commit handler, WS-10 local tools, WS-11/12 cloud tools):** The output shape is fixed by WS-00. WS-09 can unit-test its commit handling by feeding hand-authored `tool_committed` envelopes without running WS-08 at all.

---

### WS-09 — Shared dispatcher (TS package)

**Scope:**
- R-06: `packages/dispatcher` — framework-free pure TS. Consumes the event stream + locally-produced staged calls from WS-06; dedup by `(tool, canonical_args_hash)`; commit idempotency via `staging_id` from WS-00. Surfaces render state via `useSyncExternalStore` wrapper on both RN and web. Exposes `getStagedForTopic(topicId)` for WS-08.

**Inputs from other workstreams:**
- WS-00 → all event payload types + `staging_id` derivation.
- WS-01 → `GET /calls/{id}/events/ws` WebSocket subscription.
- WS-06 → `ToolStagedPayload[]` (client-side; same shape as wire).
- WS-08 → publishes `tool_committed`/`tool_discarded` which dispatcher renders.
- WS-10, WS-11, WS-12 → tool execution backends (injected via interface — see below).

**Outputs to other workstreams:**
- `@cactus/dispatcher` exports `Dispatcher`, `DispatcherState`, `useDispatcher(dispatcher)` hook, `ToolExecutor` interface:
```ts
export interface ToolExecutor {
  execute(tool: string, args: unknown, ctx: ExecCtx): Promise<ToolResultPayload>;
}
export interface LocalStore { get<T>(key: string): Promise<T|undefined>; set<T>(key: string, value: T): Promise<void>; }
```
- Render state shape (consumed by WS-14 + WS-15):
```ts
interface DispatcherState {
  utterances: UtterancePayload[];
  topic: TopicChangedPayload | null;
  staged: ToolStagedPayload[];
  committed: Array<ToolCommittedPayload & {result?: ToolResultPayload}>;
  discarded: ToolDiscardedPayload[];
}
```

**Acceptance signal:** Unit test: replay the salmon fixture event-by-event through a `Dispatcher` instance with a mock `ToolExecutor`; assert final state matches expected (staged → committed transitions, result payloads present).

**Mock contract for dependents (WS-14, WS-15):** Ship `@cactus/dispatcher/test-utils` with `createMockDispatcher(initialState)` returning a hand-constructed `DispatcherState` — UIs can render without any wiring.

---

### WS-10 — On-device tools (local-state only)

**Scope:**
- R-09: `update_local_todo`, `check_local_inventory`. Storage: `expo-file-system` on iOS, `idb-keyval` on desktop — both implement `LocalStore` from WS-09. Tool registry shape: `{name, kind:"local", default_description, args_schema, execute(ctx, args): Promise<ToolResultPayload>}`.

**Inputs from other workstreams:**
- WS-00 → `ToolResultPayload`.
- WS-09 → `ToolExecutor` + `LocalStore` interfaces.

**Outputs to other workstreams:**
- `apps/mobile/src/tools/local.ts` + `apps/desktop/src/tools/local.ts` (or one shared module with platform-injected `LocalStore`). Each exports `localTools: Record<string, LocalTool>`.
- Platform storage adapters: `apps/mobile/src/tools/store.ts` (expo-file-system-backed), `apps/desktop/src/tools/store.ts` (idb-keyval-backed).

**Acceptance signal:** Call `localTools.update_local_todo.execute({item:"salmon", status:"done"})` and verify persistence across simulated restart (new `LocalStore` instance reads the same value).

**Mock contract for dependents (WS-13, WS-14, WS-15):** Tool metadata (name, kind, description, args_schema) is published at day 1 even before `execute` works — so WS-13's catalog and WS-14/WS-15's Tools-screen render can develop in parallel.

---

### WS-11 — Cloud direct-API tools + OAuth

**Scope:**
- R-10 (direct API half): `log_purchase_to_sheet`, `add_to_google_tasks`, `create_google_calendar_event`. Each is a plain FastAPI handler under `cloud_server/tools/direct/` with Pydantic args model → Google client call → `ToolResultPayload`.
- OAuth plumbing (TL-owned slice): dashboard redirect `/oauth/google/start` + `/oauth/google/callback` writing `user_google_tokens(user_id, refresh_token, scopes)` into SQLite. `google-auth` mints a fresh access token per invocation. Service account for Sheets.

**Inputs from other workstreams:**
- WS-00 → `ToolResultPayload`.
- WS-04 → `user_google_tokens` table (WS-04 owns the SQLite schema; WS-11 adds this one table).

**Outputs to other workstreams:**
- Endpoint `POST /tools/{tool_name}/invoke` with `{call_id, user_id, args, conversation_context}` → `{status, result, summary}`. Dispatch table routes by tool name. Shared with WS-12 — see merged endpoint below.
- Tool metadata registered in `cloud_server/tools/registry.py` for WS-13.

**Acceptance signal:** `curl -X POST /tools/log_purchase_to_sheet/invoke -d '{args:{item:"salmon",qty:15,unit_price:7},...}'` appends a row to the demo Sheet within 3s.

**Mock contract for dependents (WS-09 dispatcher, WS-15 desktop):** From day 1 publish a stub at `POST /tools/{tool_name}/invoke` that returns `{status: "ok", result: {mocked: true}, summary: "stub"}` so dispatcher + UI can wire the commit-execute flow before Google creds land.

---

### WS-12 — Cloud LLM-reasoning tool + runtime

**Scope:**
- R-22: `vendor_paths.ensure_repo_paths()` extended to add `iriai-build-v2/src`. Import `ClaudeAgentRuntime`, `CodexAgentRuntime`. Instantiate fresh `DefaultWorkflowRunner(runtimes={"agent.claude": ..., "agent.codex": ..., "auto": AutoApproveRuntime()})` — do not modify `python-iriai-compose`.
- R-10 (LLM-reasoning half): `debug_oncall_issue(error_text, hypothesis?)` — phases Triage → Investigate → parallel Validation → DraftRCA, wrapped into an `iriai_compose.Workflow` under `cloud_server/tools/reasoning/`.
- Shares `POST /tools/{tool_name}/invoke` endpoint with WS-11 — handler dispatch table routes LLM-reasoning tool names to the runner, direct-API tool names to WS-11 handlers. Coordinate endpoint ownership by having WS-11 own the router and WS-12 register its handler.

**Inputs from other workstreams:**
- WS-00 → `ToolResultPayload`.
- WS-11 → shared `POST /tools/{tool_name}/invoke` router (publishes `register_handler(name, handler)` for WS-12 to call).

**Outputs to other workstreams:**
- `cloud_server/tools/reasoning/debug_oncall_issue.py:DebugOncallIssueWorkflow` (the `iriai_compose.Workflow`).
- Registered handler in the shared router.
- Tool metadata in `cloud_server/tools/registry.py` for WS-13.

**Acceptance signal:** `curl -X POST /tools/debug_oncall_issue/invoke -d '{args:{error_text:"foo",...},...}'` returns an RCA draft mentioning the error within 5s.

**Mock contract for dependents:** Same stub as WS-11 covers this tool too; WS-12 just slots its real handler in when ready.

---

### WS-13 — Tool catalog + per-user config

**Scope:**
- R-11: Six tools (two local from WS-10, four cloud from WS-11+WS-12) registered in two registries with uniform metadata. `UserToolConfig` table stores per-user enabled flags + trigger-override text. App fetches `GET /users/{id}/tools` at call start; dashboard mutates via `PUT /users/{id}/tool-config`.

**Inputs from other workstreams:**
- WS-00 → REST request/response shapes.
- WS-04 → `user_tool_configs` SQLite table + `GET /users/{id}/tool-config` / `PUT /users/{id}/tool-config` endpoints. (WS-13 owns the merged view endpoint `GET /users/{id}/tools` that joins registry + config.)
- WS-10 → local tool metadata.
- WS-11, WS-12 → cloud tool metadata.

**Outputs to other workstreams:**
- `GET /users/{id}/tools` returning:
```json
{ "tools": [ {"name":"...", "kind":"local"|"cloud", "description":"...", "args_schema":{...}, "enabled":true} ] }
```
- Consumed by WS-14 (iOS Tools screen + agent-prompt building), WS-15 (desktop Tools screen), WS-16 (dashboard tool-config page).

**Acceptance signal:** Toggle `log_purchase_to_sheet` off via `PUT /users/alice/tool-config`; `GET /users/alice/tools` reflects it; agent pipeline (WS-06) excludes it from the FunctionGemma prompt on next call.

**Mock contract for dependents:** Ship `GET /users/{id}/tools` with a hardcoded default set on day 1 — the six tool metadatas are fixed by PRD MVP, so the shape is trivially stubbable before real backends land.

---

### WS-14 — iOS app screens

**Scope:**
- R-15: Contacts screen (Expo Router `(tabs)/contacts`) — FlatList from `GET /users/:id/contacts`, add-contact modal, tap → in-call screen.
- R-16: Tools screen (`(tabs)/tools`) — read-only FlatList from `GET /users/:id/tools`.
- R-17: In-call screen — full-screen modal with header (peer name, duration, hang-up), transcript FlatList (`maintainVisibleContentPosition`, reads `DispatcherState.utterances`), staged/committed panel. `useKeepAwake()`. `RTCAudioSessionConfiguration` + `InCallManager.start({media:'video'})`.

**Inputs from other workstreams:**
- WS-00 → REST + event types.
- WS-03 → `createPeer(...)` for WebRTC.
- WS-04 → `GET /users/:id/contacts`, `POST /users/:id/contacts`.
- WS-06 → `startAgentPipeline(...)` to kick off on-device STT + staging.
- WS-09 → `useDispatcher()` hook for render state.
- WS-13 → `GET /users/:id/tools`.

**Outputs to other workstreams:** None (leaf).

**Acceptance signal:** On a physical iPhone with mock signaling/dispatcher, all three screens render; tap a contact lands on in-call screen; hang-up returns to contacts.

**Mock contract for dependents:** N/A (leaf).

---

### WS-15 — Desktop parity client

**Scope:**
- R-18: Next.js 15 App Router, client-side only, three routes mirroring iOS. `"use client"` everywhere WebRTC touches. `idb-keyval` for local tool state. `MediaStreamAudioSourceNode` → `AudioWorkletNode` → Int16 PCM @ 16kHz → WebSocket to `/infer/stt/ws` (WS-07). `fetch` POST to `/infer/llm` (WS-07). Imports `@cactus/dispatcher` (WS-09). Same-origin deployment with dashboard if possible.

**Inputs from other workstreams:**
- WS-00 → all types.
- WS-03 → browser `createPeer(...)`.
- WS-04 → REST endpoints for contacts.
- WS-07 → `/infer/stt/ws`, `/infer/llm`.
- WS-09 → `@cactus/dispatcher` + `useDispatcher`.
- WS-13 → `GET /users/:id/tools`.

**Outputs to other workstreams:** None (leaf).

**Acceptance signal:** Open two tabs at `localhost:3000/call/test` with different `user_id`s; full demo dry-run runs end-to-end.

---

### WS-16 — Dashboard pages

**Scope:**
- R-19: Tool config page at `/dashboard/users/[userId]/tools`. Fork `Kiranism/next-shadcn-dashboard-starter`. shadcn Switch + Textarea per tool; single Save button `PUT /users/:id/tool-config`. TanStack Query.
- R-20: Contacts page at `/dashboard/users/[userId]/contacts`. shadcn DataTable + Dialog.
- R-21: Call history at `/dashboard/users/[userId]/calls` (list) + `/calls/[callId]` (detail). Flat `parts[]` model sorted by `(ts, seq)` — `utterance | topic_changed | tool_staged | tool_committed | tool_discarded`. Correlate staged↔committed/discarded via `staging_id`.

**Inputs from other workstreams:**
- WS-00 → all types.
- WS-04 → REST for users/contacts/calls/tool-config.
- WS-13 → `GET /users/:id/tools`.
- WS-01 → `GET /calls/{id}` returns projections built from the event log.

**Outputs to other workstreams:** None (leaf).

**Acceptance signal:** After a demo run, the call-detail page shows the full interleaved parts[] view; toggling a tool in tool-config page removes it from the next call's prompt.

---

## Critical path analysis

```
                               ┌──────────────────────────────────────┐
                               │              WS-00 (R-27)            │  day 0 half-day
                               └──────────────────────────────────────┘
                                                │
           ┌────────────────────┬───────────────┼───────────────┬──────────────────┐
           ▼                    ▼               ▼               ▼                  ▼
         WS-01               WS-04            WS-07           WS-06              WS-09
      (event log)         (REST/DB)       (infer proxy)   (iOS STT+tick)      (dispatcher)
           │                    │               │               │                  │
           │                    │               │               │                  │
     ┌─────┴─────┐              │               │               │                  │
     ▼           ▼              │               │               │                  │
   WS-02       WS-05            │               │               │                  │
 (signaling) (topic proj)       │               │               │                  │
     │           │              │               │               │                  │
     ▼           │              │               │               │                  │
   WS-03 ────────┤              │               │               │                  │
 (WebRTC)        │              │               │               │                  │
     │           │              │               │               │                  │
     └───┬───────┴──────────────┴───────────────┴───────────────┴──────────────────┘
         │
         │                   ╔════════════ CP1 merge point ════════════╗
         │                   ║ WS-00, WS-01, WS-02, WS-03, WS-04,      ║
         │                   ║ (leaf UI: WS-14 header+contacts,        ║
         │                   ║  WS-15 contacts+call shell,             ║
         │                   ║  WS-16 contacts page)                   ║
         │                   ╚═════════════════════════════════════════╝
         │
         │   parallel:
         │       WS-10 (local tools) ── needs WS-00, WS-09 iface
         │       WS-11 (cloud direct) ─ needs WS-00, WS-04 (token table)
         │       WS-12 (cloud LLM) ──── needs WS-00
         │       WS-13 (tool catalog) ─ needs WS-00, WS-04, metadata from WS-10/11/12
         │
         │                   ╔════════════ CP2 merge point ════════════╗
         │                   ║ WS-00, WS-01, WS-02, WS-03,             ║
         │                   ║ WS-05 (topic events flowing),           ║
         │                   ║ WS-06 (iOS STT+tick),                   ║
         │                   ║ WS-07 (desktop STT+LLM proxy),          ║
         │                   ║ WS-09 (dispatcher staging),             ║
         │                   ║ WS-14/15 transcript+staged render,      ║
         │                   ║ WS-13 tool catalog feeding prompt.      ║
         │                   ╚═════════════════════════════════════════╝
         │
         ▼
       WS-08 (commit-review) ── needs WS-00 + WS-06 runtime + WS-09 buffer API
         │
         │                   ╔════════════ CP3 merge point ════════════╗
         │                   ║ All WS-00 through WS-16.                ║
         │                   ║ Specifically gates WS-08 (commit), and  ║
         │                   ║ WS-10/11/12 all executing (not just     ║
         │                   ║ registered), plus WS-16 call-history.   ║
         │                   ╚═════════════════════════════════════════╝
```

**Longest chain to CP1:** WS-00 → WS-01 → WS-02 → WS-03 → WS-14/WS-15 in-call shell. ~5 steps. WS-00 can land in half a day, WS-01 in a day (with the stub available day 0.5 unblocking WS-02/WS-05/WS-07 immediately), WS-02 in a day, WS-03 in ~2 days (the iOS Expo-dev-client lift is the slowest bit), WS-14/WS-15 shell in ~1 day once WS-03 is real.

**Longest chain to CP2:** WS-00 → WS-07 (inference proxy — desktop `AudioWorklet` + Cactus wrap is day-2-ish work) → WS-09 (dispatcher) → WS-15 in-call render. Parallel chain: WS-00 → WS-06 (iOS STT + FunctionGemma prompt engineering is the risky bit — benchmarking co-residency is its own day) → WS-09. Longest single chain: WS-00 → WS-06 → WS-09 → WS-14 render.

**Longest chain to CP3:** WS-00 → WS-06 → WS-09 → WS-08 (commit-review — depends on WS-06 having the second Gemma loaded and WS-09 exposing `getStagedForTopic`). Parallel: WS-00 → WS-11/WS-12 → WS-09 execution wiring → WS-14/WS-15 commit render.

**Merge-point warnings:**
- **CP1 merge is tight on WS-03.** The iOS Expo-dev-client + `react-native-webrtc` install is the first serious integration on iOS; it's the one step that can't be faked well. Mitigate by sending WS-03's iOS slice to day 1 directly — the implementer can start on the iOS native-module install even before WS-02's signaling server is real (point at a dummy `ws://localhost:8080/signaling/test` that the implementer runs locally while WS-02 is being built).
- **CP2 merge needs WS-06 + WS-07 + WS-09 all reaching their acceptance signals independently.** The day the three meet is the real CP2 integration day — every hour WS-09's mock `ToolExecutor` + WS-06/07's fixture replay stay exercised before that meeting reduces CP2 integration surprise.
- **CP3 merge needs WS-08 benchmark day-1 green.** The two-Gemma co-residency question is the one risk that can force a re-plan (time-slice fallback). Don't let WS-08's day-1 go past day 2.

## Notes for synthesis lead

**Aggressive cuts (where this draft leans hardest on parallelism):**
- **Split R-10 into two workstreams (WS-11 + WS-12).** The PRD already distinguishes direct-API from LLM-reasoning tools internally; treating them as one ticket forces one person to context-switch between Google API plumbing and iriai-compose runtime work. Splitting buys real parallel hours at the cost of one coordination point (who owns the `POST /tools/{tool_name}/invoke` router — answered: WS-11 owns router, WS-12 registers handler).
- **WS-13 (tool catalog) is a separate workstream rather than a subtask of WS-04.** It has a specific merge dependency (metadata from WS-10/11/12) that's cleaner to name explicitly. If the synthesis lead merges it into WS-04 that's fine — the scope is small.
- **WS-06 bundles R-24 and R-05 together.** They're two separate PRD requirements but one code path on iOS: the STT emit is an input to the agent tick, and both live in the same Cactus runtime. Splitting them would mean two RN/Cactus specialists on the same file.
- **WS-05 (topic projection) is carved out from WS-01** even though MAD owns both — because the topic projection is the single most demo-risky server-side component (sensitivity tuning) and deserves its own owner + its own presenter-override backstop deliverable.
- **Treat WS-03 (WebRTC) as one workstream across iOS and desktop** rather than splitting. The client API surface is shared (`createPeer`), the iOS-specific Expo-dev-client lift is coupled to the browser-pc pair-up learning, and one implementer owning both halves guarantees the two peers actually interoperate at CP1.

**Conservative cuts (where this draft did NOT split):**
- **WS-14 keeps R-15 + R-16 + R-17 together.** Splitting iOS screens into three workstreams produces three owners touching the same Expo Router config, same Zustand store, same navigation stack — the integration cost would exceed the parallelism win. Same reasoning for WS-16.
- **WS-08 keeps R-08 + R-26 together.** R-08 is the logic and R-26 is the second Gemma; R-26 is literally how R-08 runs, so they're one deliverable in practice.
- **WS-11 keeps all three direct Google tools together.** They share OAuth plumbing + service-account creds; splitting by tool would duplicate that plumbing three times.

**Things I couldn't fully decide:**
- **Who owns the `POST /tools/{tool_name}/invoke` router.** I assigned it to WS-11 with WS-12 registering a handler; the synthesis lead may prefer a third infra workstream that owns just the router. My call: avoid the extra workstream.
- **Server-side finalize-utterance write vs client-side.** WS-07's acceptance says server finalizes a streaming segment into an `utterance` event. WS-06 also emits `utterance` events from iOS. There's a small consistency question: does desktop's finalize path go through the same REST append hook that iOS uses, or does the WebSocket handler write directly? I picked "server-side direct write from the WebSocket handler, same envelope shape as iOS." If the synthesis lead prefers to unify on the client-posts-append-hook path, that's a WS-07 internal change, no other workstream affected.
- **WS-13's merge-view endpoint `GET /users/:id/tools` ownership.** It sits between WS-04 (REST) and the tool backends. I gave it to WS-13; synthesis lead could fold it into WS-04 with a "register your metadata here" hook exported to WS-10/11/12. Either is fine.
- **How heavy the fixture replay path is.** Plan §0.6 has VAH ship `salmon.jsonl` + a `--replay` flag on the server. This is the single thing that unblocks the most frontend/dispatcher/dashboard work during phase-1 backend blockers. I didn't give it its own WS-ID because it's ~a half-day of work, but if the synthesis lead wants it more visible it should probably be a deliverable explicitly named under WS-01 or WS-06.
