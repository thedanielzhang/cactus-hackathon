# Workstreams draft — Tight cohesion

## Optimization target

Fewer, larger workstreams, each drawn so one owner sees one coherent subsystem end-to-end and can land it as a single PR with a single acceptance test. I accept the tradeoff that some parallelism surface is smaller — e.g. cloud infra (event store + signaling + inference proxies + REST) lives in one lane rather than three — because at ~3–4 person scale the integration cost of shared files and ambiguous handoffs exceeds the throughput gain from splitting them.

## Workstream table

| WS-ID | Name | R-IDs covered | Owner profile | Depends on | CP unlocked |
|---|---|---|---|---|---|
| WS-00 | Contracts & workspace scaffolding (day-0 prereq) | R-27 | Backend/typed-schemas lead (MAD-leaning, familiar with Pydantic + Zod) | — | Prereq to all CPs |
| WS-01 | Cloud server (signaling, event store, inference proxies, dashboard REST) | R-02, R-07, R-10 (server handlers), R-12, R-13, R-14, R-22, R-23, R-25 | Python/FastAPI backend owner, comfortable porting from `multi-agent-demo` and vendoring `iriai-build-v2` | WS-00 | CP1 (signaling + call lifecycle + REST skeleton), CP2 (topic projection + STT/LLM proxies + streaming WS), CP3 (cloud tool handlers + full event history) |
| WS-02 | On-device agent brain (iOS Cactus: STT, staging LLM, commit critic) | R-05, R-08, R-24, R-26 | Mobile/ML owner comfortable with RN + Cactus bindings + FunctionGemma | WS-00 (payload shapes), WS-01 (event POST endpoint + `/infer/stt` parity shape) | CP2 (self-STT + staged-call emission), CP3 (commit-review decisions) |
| WS-03 | Client runtime (dispatcher, iOS + desktop clients, WebRTC, in-call/contacts/tools screens, on-device tools) | R-01, R-04, R-06, R-09, R-11 (client side of catalog), R-15, R-16, R-17, R-18 | Full-stack frontend lead, RN + Next.js + TS monorepo | WS-00, WS-01 (REST, signaling WS, event-stream WS, `/infer/stt/ws`), WS-02 (staging adapter output) | CP1 (call shell, contacts, hang-up), CP2 (transcript + staged panel + desktop STT capture), CP3 (commit render + local tool exec) |
| WS-04 | Dashboard web app + Google OAuth plumbing | R-11 (config page surface), R-19, R-20, R-21 | Frontend owner, Next.js + shadcn | WS-00, WS-01 (REST + event log + OAuth callback route) | CP1 (contacts page backing iOS), CP3 (tool config, call history, OAuth pre-run) |

R-03 is superseded (not assigned, per PRD). Every other R-ID in §5 (R-01, R-02, R-04..R-27) is assigned to exactly one workstream.

## Per-workstream detail

### WS-00 — Contracts & workspace scaffolding (day-0)

**Scope:**
- **R-27** — Single canonical typed-payload set shared between Python (`cloud_server/events/schemas.py` — Pydantic) and TypeScript (`packages/api-types/src/events.ts` — Zod), plus the `EventEnvelope` with required `call_id`. Includes `UtterancePayload`, `TopicChangedPayload`, `ToolStagedPayload`, `ToolCommittedPayload`, `ToolDiscardedPayload`, `ToolResultPayload`, `CallStartedPayload`, `CallEndedPayload`, and the `staging_id = sha256(call_id + topic_id + tool + canonical_args_json)[:12]` definition.
- Also owns the pnpm-workspace skeleton (`apps/mobile`, `apps/desktop`, `apps/dashboard`, `packages/dispatcher`, `packages/api-types`) and the version pins (`react-native-webrtc@124.0.7`, Expo SDK 55, Next 15, `websockets>=12`, `uvicorn[standard]>=0.30`) — this is logistically the same PR as R-27, and without it the other workstreams can't import anything.

**Inputs from other workstreams:** none (this is the root of the DAG).

**Outputs to other workstreams (concrete contract):**
- **Python module** `cloud_server/events/schemas.py` exporting:
  ```python
  class EventEnvelope(BaseModel):
      event_id: str
      call_id: str
      subject: str
      kind: Literal["utterance","topic_changed","tool_staged","tool_committed","tool_discarded","tool_result","call_started","call_ended"]
      ts: datetime
      seq: int
      correlation_id: str | None
      causation_id: str | None
      payload: UtterancePayload | TopicChangedPayload | ToolStagedPayload | ToolCommittedPayload | ToolDiscardedPayload | ToolResultPayload | CallStartedPayload | CallEndedPayload

  class UtterancePayload(BaseModel):
      speaker: Literal["self","peer"]
      text: str
      confirmed: bool
      ts_started: datetime
      ts_ended: datetime

  # ... ToolStagedPayload{staging_id, tool, args, rationale, kind}, ToolCommittedPayload{staging_id, tool, args},
  # ToolDiscardedPayload{staging_id, reason}, ToolResultPayload{staging_id, status, result, summary},
  # TopicChangedPayload{topic_id, label, prev_topic_id?, confidence},
  # CallStartedPayload{caller_id, callee_id}, CallEndedPayload{reason}
  ```
- **TypeScript module** `packages/api-types/src/events.ts` exporting Zod schemas + inferred types with the same shapes and the same field names.
- **Helper** `packages/api-types/src/stagingId.ts`: `makeStagingId(call_id, topic_id, tool, args) -> string` (same SHA-256 truncated hash as the Python side).

**Acceptance signal (no other WS running):** `pytest server/tests/test_schemas.py` round-trips a Pydantic envelope → JSON → Zod `parse` → back to Pydantic. `tsc --noEmit` on `packages/api-types` passes. A CI grep (committed in `scripts/no-inline-events.sh`) fails on any match of `kind: "utterance"` outside the two schema files — guards against inline literals.

**Mock contract for dependents:** example JSON payload blobs committed under `packages/api-types/fixtures/`:
```json
// fixtures/tool_staged.json
{"event_id":"evt_01","call_id":"call_demo","subject":"call_demo","kind":"tool_staged","ts":"2026-04-18T12:00:00Z","seq":4,
 "payload":{"staging_id":"a1b2c3d4e5f6","tool":"check_local_inventory","args":{"item":"salmon"},"rationale":"user asked how much","kind":"local"}}
```
WS-01, -02, -03, -04 all consume these fixtures to unit-test their own surfaces before integration.

---

### WS-01 — Cloud server

**Scope:**
- **R-02** — FastAPI WebSocket signaling relay at `/signaling/{call_id}`; first-join emits `call_started`, second → `connected`, disconnect → `call_ended`.
- **R-07** — Topic projection ported from MAD (`AnalyzerInputSnapshot`/`AnalyzerReply`/`TopicSummary`/`TopicShift`/`reconcile_topics` + `PromptPolicy.analyzer_prompt`), keyed by `call_id`, subscribing to `utterance` events, broadcasting `topic_changed` events.
- **R-12** — Event store + projections (utterance, topic, tool events, call lifecycle).
- **R-23** — `PersistentEventLog(EventLog)` subclass writing to SQLite with schema `events(call_id, seq, event_id PRIMARY KEY, subject, ts, correlation_id, causation_id, payload JSON, UNIQUE(call_id, seq))`. Per-call asyncio lock for monotonic `seq`.
- **R-13** — `POST /infer/stt` and `POST /infer/llm` with exact iOS parity: `/infer/llm` takes `{messages, options, tools}` and returns `{response, functionCalls?, thinking?, timeToFirstTokenMs, totalTimeMs, confidence?, cloud_handoff?}`. Lifespan-warmed Cactus models; `uvicorn --workers 1`; global asyncio lock per LLM.
- **R-25** — `/infer/stt/ws` streaming WebSocket; Int16 PCM 16 kHz mono; first frame `{call_id, speaker, stream_id, sample_rate}`; partials `{confirmed, pending, confidence}` per chunk; shared stream-handle table with POST path.
- **R-14** — REST APIs: `users`, `contacts`, `user_tool_configs`, `calls`. SQLite schema per plan.md R-14.
- **R-22** — Vendor-path extension for `iriai-build-v2`; `DefaultWorkflowRunner(runtimes={"agent.claude": ClaudeAgentRuntime(...), "agent.codex": CodexAgentRuntime(...), "auto": AutoApproveRuntime()})`.
- **R-10 (server-side handlers)** — `POST /tools/{tool_name}/invoke` dispatch table routing to:
  - direct handlers (`log_purchase_to_sheet` via service account, `add_to_google_tasks` + `create_google_calendar_event` via per-user refresh token);
  - reasoning handler (`debug_oncall_issue` via `DebugOncallIssueWorkflow` on `ClaudeAgentRuntime`).
  Includes the `/oauth/google/start` + `/oauth/google/callback` routes that write `user_google_tokens(user_id, refresh_token, scopes)`. (The OAuth redirect UI itself is WS-04; the server endpoints are WS-01.)
- Replay flag `--replay=<path>` (unblocks WS-03 when WS-02 is blocked on Cactus dylib).

**Inputs from other workstreams:**
- **WS-00** — imports `EventEnvelope` + payload Pydantic models from `cloud_server/events/schemas.py` (day 0).
- **WS-02** — none at runtime; WS-02 is a consumer of `/infer/*` parity endpoints but does not feed anything back into WS-01 except `utterance` events via the standard event-publish POST.
- **WS-03** — publishes `utterance`, `tool_staged`, `tool_committed`, `tool_discarded`, `tool_result` events via `POST /events/{call_id}` (contract below).
- **WS-04** — consumes REST read endpoints and the OAuth callback writes.

**Outputs to other workstreams (concrete contracts):**
- `GET /health` → `200 {"ok": true}` (CP1 smoke).
- `WS /signaling/{call_id}` — blind relay for `{type: "offer"|"answer"|"ice", sdp?|candidate?}`. Triggers `CallStartedPayload` / `CallEndedPayload` side events.
- `POST /events/{call_id}` body `EventEnvelope` (WS-00 type) → `200 {seq}`. Used by clients to emit any event other than lifecycle (which comes from signaling).
- `WS /calls/{call_id}/stream` — subscription WebSocket sending each `EventEnvelope` in append order; supports `?from_seq=N` for reconnect.
- `POST /infer/stt` body `{call_id, speaker, stream_id, pcm_b64, sample_rate}` → `{confirmed, pending, confidence}`. Fallback path.
- `WS /infer/stt/ws` — first frame `{call_id, speaker, stream_id, sample_rate}`, then Int16 PCM binary frames; partials sent back as `{confirmed, pending, confidence}`; finalized segments emit `UtterancePayload` onto the event log server-side.
- `POST /infer/llm` body `{messages, options, tools}` → `CactusLMCompleteResult` shape.
- `POST /tools/{tool_name}/invoke` body `{call_id, user_id, args, conversation_context}` → `ToolResultPayload`. Dispatch table internal to WS-01.
- REST: `GET /users`, `GET /users/:id/contacts`, `POST /users/:id/contacts`, `GET /users/:id/tools`, `PUT /users/:id/tool-config`, `GET /calls`, `GET /calls/:id` (rebuilt from event log).
- `topic_changed` events appear in the event stream (no separate channel).

**Acceptance signal (no other WS running):**
- CP1 slice: spin server up, use `wscat` to connect two fake peers to `/signaling/test-call`, exchange SDP blobs, observe `call_started` + `call_ended` rows in SQLite.
- CP2 slice: replay `server/tests/fixtures/salmon.jsonl` via `--replay`, subscribe to `/calls/test/stream`, observe `topic_changed` events with sensible labels; `curl` `/infer/llm` with a canned prompt returns a non-empty `response`; `wscat` onto `/infer/stt/ws` with a WAV-from-disk streamer returns partials.
- CP3 slice: `curl POST /tools/log_purchase_to_sheet/invoke` writes a Sheets row; `curl POST /tools/debug_oncall_issue/invoke` returns an RCA string within 10s; kill+restart uvicorn, `GET /calls/:id` rebuilds identically.

**Mock contract for dependents:**
- Until WS-01 is up, WS-03/04 run against `server/fixtures/` files served by a trivial `python -m http.server` stub, plus a WS echo server that replays `salmon.jsonl` events on connection.
- Example `/calls/:id` response payload committed at `server/fixtures/call_detail.json` (array of EventEnvelopes for the full salmon script). WS-04 renders the call-history page directly off this fixture.
- Example `POST /tools/log_purchase_to_sheet/invoke` response committed at `server/fixtures/tool_result_sheets.json`:
  ```json
  {"staging_id":"a1b2c3d4e5f6","status":"ok","result":{"sheet_row":12},"summary":"logged 15 lb salmon @ $7"}
  ```

---

### WS-02 — On-device agent brain

**Scope:**
- **R-24** — "Each side transcribes itself" — one `CactusSTT` instance on mic only, emits `UtterancePayload{speaker:"self"}` via `POST /events/{call_id}`; peer utterances arrive via event-stream subscription (handled rendering-side in WS-03, but the emit half is WS-02). Factor into `makeStreamProcessor({sttRef, speakerLabel, onConfirmedDelta})`.
- **R-05** — Agent inference tick on FunctionGemma-270M-IT with `STAGE_CALLS_TOOL`, 3-tier `extractLocalAnalysis` pipeline, `temperature:0, topK:1, forceTools:true, enableThinking:false, /no_think` prefix, heuristic (`analyzeTranscriptHeuristically`) as primary demo path with FunctionGemma as decorator/tiebreaker.
- **R-08 + R-26** — Commit-review pass on a **second on-device Gemma** (plain Gemma-3 270M base, step up to 1B if memory allows) loaded alongside FunctionGemma in the same Cactus runtime. `src/lib/commitReview.ts` cloned from `localAnalysis.ts`. `REVIEW_STAGED_CALL_TOOL` args `{decision: 'commit'|'discard', confidence, reason}`. Time-slice fallback if OOM.
- Owns the staging adapter: `src/lib/staging.ts` exports a function whose output is exactly `ToolStagedPayload` per R-27 (WS-00). Dispatcher (WS-03) consumes only that.

**Inputs from other workstreams:**
- **WS-00** — `UtterancePayload`, `ToolStagedPayload`, `TopicChangedPayload` types (static types; no runtime dependency).
- **WS-01** — `POST /events/{call_id}` endpoint to publish utterances and staged-call events; `WS /calls/{call_id}/stream` to subscribe to `topic_changed` (so the agent tick can re-fire on topic boundary) and to peer `utterance` events (so the rolling transcript prompt sees both sides).

**Outputs to other workstreams (concrete contract):**
- The `staging.ts` adapter export signature:
  ```ts
  export async function produceStagedCalls(input: {
    transcript: UtterancePayload[];
    currentTopic: TopicChangedPayload | null;
    enabledTools: ToolCatalogEntry[];
  }): Promise<{ topic_guess: string; staged: ToolStagedPayload[] }>;
  ```
- The `commitReview.ts` adapter export signature:
  ```ts
  export async function reviewStaged(input: {
    staged: ToolStagedPayload;
    resolvedTopic: TopicChangedPayload;
    transcript: UtterancePayload[];
  }): Promise<{ decision: "commit" | "discard"; confidence: number; reason: string }>;
  ```
- Behaviour contract: WS-02 publishes `utterance` events to the cloud event log but does **not** publish `tool_staged` / `tool_committed` / `tool_discarded` itself — that's WS-03's dispatcher. WS-02 only returns candidate data to WS-03 in-process.

**Acceptance signal (no other WS running):**
- Unit test harness (`App.tsx` scratch screen) feeds hardcoded `salmon.jsonl` transcript into `produceStagedCalls` and asserts `staged[0].tool === "check_local_inventory"`.
- Second harness feeds a staged `{item:"salmon"}` + resolved "actually, tuna" topic into `reviewStaged` and asserts `decision === "discard"`.
- Day-1 memory/thermal benchmark of two-Gemma co-residency on the target iPhone; outputs a go/no-go on the dual-model config vs time-slice fallback.

**Mock contract for dependents:**
- Before WS-02 is merged, WS-03 wires a stub `produceStagedCalls` that returns hardcoded salmon-script staged calls keyed off regex (`analyzeTranscriptHeuristically`-style). Same signature as above, so swapping in the real one is a single-import change. Committed at `apps/mobile/src/lib/staging.stub.ts`.
- Example `ToolStagedPayload` output fixture:
  ```json
  {"staging_id":"a1b2c3d4e5f6","tool":"check_local_inventory","args":{"item":"salmon"},"rationale":"Alice asked about salmon","kind":"local"}
  ```

---

### WS-03 — Client runtime (iOS + desktop + dispatcher + on-device tools + WebRTC + UI)

**Scope:**
- **R-01** — `react-native-webrtc@124.0.7` via `@config-plugins/react-native-webrtc` on iOS; browser-native `RTCPeerConnection` on desktop. Unified Plan only. `stun:stun.l.google.com:19302`. `UIBackgroundModes = [audio, voip]`. `RTCAudioSessionConfiguration` in `AppDelegate`. `InCallManager.start({media:'video'})`.
- **R-04** — Desktop STT capture: `MediaStreamAudioSourceNode` + `AudioWorkletNode` at 16 kHz Int16 PCM, streamed over the WS-01 `/infer/stt/ws` WebSocket; POST fallback. (WS-01 owns the server, WS-03 owns the browser-side audio pipeline.)
- **R-06** — `packages/dispatcher`: framework-free TS `Dispatcher` with staging buffer; dedup on `(tool, canonical_args_hash)`; commit idempotency on `staging_id`. Uses `useSyncExternalStore` on both RN and desktop. Receives `topic_changed` events, invokes WS-02's `reviewStaged` per staged call, then publishes `tool_committed` / `tool_discarded` via `POST /events/{call_id}` and invokes local tool (R-09) or cloud tool (R-10 via `POST /tools/.../invoke`), then publishes `tool_result`.
- **R-09** — On-device tools `update_local_todo`, `check_local_inventory`. RN: `expo-file-system`. Desktop: `idb-keyval`. Platform-specific `LocalStore` injected.
- **R-11 (client side)** — Client-side tool registry under `apps/mobile/src/tools` (and the parallel desktop one). Fetches merged config at call start via `GET /users/:id/tools`.
- **R-15** — Contacts screen (iOS): Expo Router tabs + modal; FlatList + Zustand + TanStack Query.
- **R-16** — Tools screen (iOS): read-only FlatList from `GET /users/:id/tools`.
- **R-17** — In-call screen (iOS): three stacked regions; `FlatList` transcript with `maintainVisibleContentPosition`; staged/committed/discarded tool panel. Transcript pane subscribes to the WS-01 `/calls/:id/stream` WebSocket and renders utterances filtered on `kind=="utterance"` sorted by `(ts_started, seq)`.
- **R-18** — Desktop parity client (Next.js 15 App Router, `"use client"` everywhere WebRTC touches, three routes mirroring iOS).

**Inputs from other workstreams:**
- **WS-00** — all event/payload types; `makeStagingId` helper.
- **WS-01** — `/signaling/{call_id}` WS, `/calls/:id/stream` WS, `POST /events/{call_id}`, `POST /tools/{name}/invoke`, `GET /users/:id/tools`, `GET /users/:id/contacts`, `POST /users/:id/contacts`, `/infer/stt/ws`, `/infer/llm` (desktop only).
- **WS-02** — `produceStagedCalls` and `reviewStaged` function exports (in-process import via the monorepo).

**Outputs to other workstreams (concrete contract):**
- Dispatcher publishes via `POST /events/{call_id}` with body shape exactly `EventEnvelope` (WS-00). Event kinds emitted by this WS: `utterance` (pass-through from WS-02's STT), `tool_staged`, `tool_committed`, `tool_discarded`, `tool_result`.
- Dispatcher invokes `POST /tools/{tool_name}/invoke` with body `{call_id, user_id, args, conversation_context}` on cloud-kind staged calls at commit time.
- Local-tool registry exports the uniform `{name, kind:"local", default_description, args_schema, execute(ctx, args): Promise<ToolResultPayload>}` shape — WS-04's Tool Config page (`GET /users/:id/tools`) relies on these metadata entries being discoverable via a tool-manifest file WS-03 publishes at `apps/mobile/src/tools/manifest.ts` (and the desktop equivalent), served to the server at build time or committed into the registry.

**Acceptance signal (no other WS running):**
- CP1 slice: two desktop tabs open at `/contacts`, pick different users, place a call via a mocked signaling WebSocket (echo server), hear clean two-way audio for 30s via `stun.l.google.com`. Hang-up tears down.
- CP2 slice: feed `salmon.jsonl` into a local echo server mimicking `/calls/:id/stream`; verify transcript pane fills and staged panel lights up via the stub `produceStagedCalls`.
- CP3 slice: mock `POST /tools/.../invoke` to return canned `ToolResultPayload`; verify commit-render path shows the "lit-up" committed card with result text inline. `update_local_todo` round-trips through `expo-file-system` and survives app reload.

**Mock contract for dependents:**
- Dispatcher emits to a `EventSink` interface; the prod binding POSTs to WS-01, but the test binding writes to an in-memory array. WS-04 (dashboard call-history testing) and WS-01 (integration) can bind a shared `InMemoryEventSink` and read the exact same events.
- Example `tool_committed` event written by the dispatcher:
  ```json
  {"event_id":"evt_07","call_id":"call_demo","kind":"tool_committed","ts":"2026-04-18T12:01:30Z","seq":12,
   "payload":{"staging_id":"a1b2c3d4e5f6","tool":"check_local_inventory","args":{"item":"salmon"}}}
  ```

---

### WS-04 — Dashboard + Google OAuth UI

**Scope:**
- **R-19** — `/dashboard/users/[userId]/tools` with shadcn `<Switch>` + `<Textarea>` per tool; PUT `/users/:id/tool-config` on save.
- **R-20** — `/dashboard/users/[userId]/contacts` with shadcn `<DataTable>` + `<Dialog>`; CRUD against WS-01 REST.
- **R-21** — `/dashboard/users/[userId]/calls/[callId]` parts-array view (`utterance | topic_changed | tool_staged | tool_committed | tool_discarded`), sorted by `(ts, seq)`, staged↔committed/discarded correlated by `staging_id`.
- **R-11 (dashboard surface)** — the UI half of the per-user tool config. (Server half — the `UserToolConfig` table and merge endpoints — is WS-01.)
- OAuth user-facing flow: the dashboard button that kicks off `/oauth/google/start` and shows success on return to `/oauth/google/callback`. (WS-01 owns the server routes; WS-04 owns the button + success banner.)

**Inputs from other workstreams:**
- **WS-00** — event payload types for the call-history parts array.
- **WS-01** — `GET /users`, `GET /users/:id/tools`, `PUT /users/:id/tool-config`, `GET /users/:id/contacts` + POST/PUT/DELETE, `GET /calls`, `GET /calls/:id`, `/oauth/google/start` redirect, `/oauth/google/callback` landing.
- **WS-03** — the client tool-manifest output (`apps/mobile/src/tools/manifest.ts` and the desktop equivalent). Strictly speaking, WS-04 reads this via WS-01's `GET /users/:id/tools` endpoint — no direct import — but the contract chain flows WS-03 manifest → WS-01 registry → WS-04 UI.

**Outputs to other workstreams (concrete contract):**
- None runtime. WS-04 is a leaf consumer.
- Operationally: WS-04 completing means `UserToolConfig` rows can be mutated, which is what makes R-11 acceptance (toggling a tool off removes it from the next call's prompt) testable end-to-end. But that test is owned by WS-03/WS-01 at call start — WS-04 merely produces the input state.

**Acceptance signal (no other WS running):**
- Point WS-04 at `server/fixtures/call_detail.json` + `server/fixtures/users.json` served by `python -m http.server`; verify the call history page renders the full salmon-script timeline with staged/committed cards visually correlated by `staging_id`.
- Storybook screens for each of the three dashboard pages using fixture data.
- OAuth success page renders correctly from a query-param-only simulated callback.

**Mock contract for dependents:** WS-04 has no dependents at runtime. No mock needed.

---

## Critical path analysis

```
                    Day 0
                    -----
                    WS-00 (R-27 schemas + workspace)
                      │
         ┌────────────┼────────────┬──────────────────┐
         ▼            ▼            ▼                  ▼
       WS-01        WS-02        WS-03              WS-04
      (cloud)    (iOS brain)  (clients+dispatch)  (dashboard)
         │            │            │                  │
         │            │            │                  │
---------│------------│------------│------------------│---------- CP1
  needs: │signaling   │(not used   │WebRTC + iOS      │contacts
         │+ REST      │ at CP1)    │shell + desktop   │page
         │contacts    │            │shell + hang-up   │(reads WS-01
         │+ /health   │            │+ contacts UI     │contacts API)
         │            │            │
---------│------------│------------│-------------------------- CP2
  needs: │topic proj  │self-mic    │transcript render │(not required
         │+ /infer/*  │STT emit    │+ staged panel    │ for CP2)
         │+ event     │+ staging   │+ desktop STT     │
         │stream WS   │adapter     │capture + disp    │
         │+ WS R-25   │(R-05+R-24) │(R-06 staging)    │
---------│------------│------------│------------------│----- CP3
  needs: │tool        │commit      │commit render     │tool config
         │handlers    │critic      │+ local tool exec │+ call history
         │+ R-22+R-23 │(R-08+R-26) │+ cloud tool call │+ OAuth UI
         │+ OAuth     │            │(R-09)            │
         │endpoints   │            │                  │
```

**Longest chain to CP1:** WS-00 → WS-01 (signaling + REST contacts + /health) → WS-03 (WebRTC + iOS shell + desktop shell). Three links; WS-04 runs in parallel on the contacts page backed by the same REST.

**Longest chain to CP2:** WS-00 → WS-01 (topic proj + /infer endpoints + event-stream WS + R-25) AND WS-02 (STT emit + staging adapter) in parallel → WS-03 (render transcript + staged panel, integrating both). The CP2 merge point is at WS-03 — it needs WS-01's event stream AND WS-02's staging adapter simultaneously. **Flag:** WS-01 and WS-02 must both be CP2-ready before WS-03 can integrate; WS-03's stub `staging.stub.ts` plus WS-01's `--replay` fixture flag keep WS-03 unblocked while the other two are in flight.

**Longest chain to CP3:** WS-00 → WS-01 (tool handlers + R-22 runtime + R-23 full event persistence + OAuth endpoints) AND WS-02 (commit critic) in parallel → WS-03 (commit-render + local tool exec + cloud tool invoke wiring). WS-04 joins late, consuming the completed REST + event history.

**Merge points:**
- **CP2 integration day** requires WS-00 merged + WS-01's topic/STT/LLM/event-stream surfaces live + WS-02's staging adapter live + WS-03's transcript/staging UI. Four-way merge.
- **CP3 integration day** requires all of the above + WS-01's tool handlers + WS-02's critic + WS-03's commit-render + WS-04's dashboard call history for the verification step. Five-way merge.

## Notes for synthesis lead

**Aggressive cuts I made:**
- **Collapsed all cloud-server concerns into WS-01.** The alternative would split signaling/event-store, inference proxies, topic projection, dashboard REST, and tool handlers into 3–4 separate workstreams. I kept them together because they all live in the same FastAPI `create_app` factory, share the same SQLite connection, share the same `uvicorn --workers 1` process, and share the same `EventEnvelope`. The review radius is one PR to `cloud_server/`. Cost: WS-01 is the biggest workstream, roughly 2 of the 3–4 person budget for the week, and it's on the critical path for every CP. Mitigation: the replay-flag + fixtures contract (WS-00 fixtures + WS-01's `--replay` flag) lets WS-03/04 progress against stubs while WS-01's owner ladders through CP1→CP3.
- **Kept all client-side work (RN + Next.js + dispatcher + on-device tools + WebRTC + all iOS/desktop screens) in WS-03.** This is the other big workstream. Alternative decomposition would split iOS from desktop, or dispatcher from UI, or transport from app. I kept them together because (a) the dispatcher is consumed by both iOS and desktop in the same monorepo, (b) the transcript rendering and staged-panel UI are identical logic on both platforms — the React hook is shared — and (c) WebRTC quirks (audio session on iOS, AudioWorklet on desktop) are the same owner's concern. A split would create tight coupling across workstreams with no code-review win. Cost: single owner needs RN + Next + TS monorepo comfort.
- **Put R-11 (tool catalog + per-user config) partly in WS-01, partly in WS-03, partly in WS-04.** I bent my own rule here: R-11 is split across three workstreams. The reason: the registry interface lives in the client (WS-03, since that's where tool execution happens for local tools and where the catalog manifest originates), the config merge + storage live in the server (WS-01, since that's the database), and the UI lives in the dashboard (WS-04). A purist "R-11 lives in one workstream" answer would force one owner to edit all three surfaces. The natural cohesion boundary here is the surface, not the feature. I labeled this explicitly in the workstream table ("R-11 (server side)" / "R-11 (client side)" / "R-11 (dashboard surface)"). If the synthesis lead prefers strict one-workstream-per-R-ID, the resolution I'd recommend is collapsing all three into WS-01 (make the server owner also own the registry manifest + a trivial dashboard toggle page), but that bloats WS-01 further. I chose surface-cohesion over R-ID-purity.

**Conservative cuts I made:**
- **Dashboard stayed separate as WS-04** rather than folding into WS-03. Rationale: Next.js App Router dashboard work is shadcn/DataTable/form-heavy and can be picked up by a frontend delegate who isn't comfortable with RN or WebRTC. This matches plan.md's "pull in a frontend delegate" note. The tradeoff is one extra merge point at CP3, which is small because WS-04 is a leaf consumer.
- **WS-02 stayed separate as on-device brain** rather than folding into WS-03. Rationale: Cactus + FunctionGemma + second Gemma critic is a distinct skill from React Native app shell + WebRTC + UI. The in-process contract between WS-02 and WS-03 is clean (two function exports: `produceStagedCalls`, `reviewStaged`), both typed against WS-00. The tradeoff is one integration point inside the iOS app; acceptable.

**Things I couldn't decide:**
- **Should WS-02's staged-event emission (i.e. the dispatcher publishing `tool_staged` on the cloud event log) live in WS-02 or WS-03?** I put it in WS-03 (dispatcher publishes all tool events; WS-02 only returns candidate data in-process). This keeps WS-02 free of any cloud-server coupling — WS-02 can be developed with no network at all, just unit tests against fixtures. But an alternative reading is that "WS-02 owns the agent lifecycle end-to-end including emission." Either is defensible; mine is slightly more testable.
- **Server-side OAuth flow — WS-01 vs WS-04.** The server routes (`/oauth/google/start`, `/oauth/google/callback`) are WS-01; the dashboard button is WS-04. This is a minor cross-workstream handoff. Could be cleaner to put both in WS-01 (making WS-04 pure read/write against REST), but a dashboard "Connect Google" button feels like dashboard work. Flagged for synthesis.
- **R-25 vs R-04 split.** Both are "desktop STT" and I kept them together in WS-01 (server side) + WS-03 (client side). Plan.md lists both as TL+VAH. I did not split the WS into a separate R-25-only lane because the streaming and POST paths share a session-handle table on the server and an identical session-key shape — any split introduces a contract handoff for no throughput gain.
