# Test plan

## Approach

**Layering.** Every workstream is tested at six layers: unit (pure functions, no I/O), contract (producer-side asserts the published shape; consumer-side asserts a dependent parses it), mock (the fixtures/stubs this workstream ships so others can develop in parallel), integration (pairs/triples composed with fixture replay), acceptance (one runnable command per workstream that maps to its `acceptance signal` in `workstreams.md`), and regression hooks (subset wired into the global command). Contract tests are bidirectional by design — WS-00's `EventEnvelope` has a producer test in `test-plan-design-ws-00.md` AND a consumer test in every dependent workstream's file. This is how parallel workstream changes surface as loud failures instead of silent drift.

**Autonomy.** No default-run test requires a human. Audio inputs are WAV fixtures (TTS-generated via macOS `say`, regenerable by `scripts/record_fixtures.py`); LLM outputs are either recorded-replay JSON fixtures or run with `temperature=0, topK=1, forceTools=true` plus a tolerant assertion (keyword match, confidence floor, or structural shape). Physical-iPhone audio, OAuth consent, dual-Gemma iPhone benchmark, and "listen by ear" checks are all explicitly labelled as demo-morning manual smokes — never as regression gates. Reviewer 1 confirmed zero autonomy violations in the default regression suite. (Noted: the iOS simulator can record audio, so `device`-marked Maestro/Jest tests remain an avenue if we want to promote any simulator smoke into the regression tier later — not load-bearing for the current plan.)

**Regression command.** A single repo-root `Makefile` exposes `make test-regression` (default), `make test-ws-<XX>` (per-lane), `make test-integration`, `make test-slow`, `make test-device`, `make fixtures-record`. Full Makefile is in §Test infrastructure below. **Budget reality check:** Reviewer 2 flagged the infra-plan's 4:45 claim as indefensible against the WS-15 acceptance budget (~2 min/CP × 3 = ~6 min). Synthesis decision: **two of the three WS-15 CP Playwright specs move to `slow`, keeping CP2 in default** (it exercises the STT/dispatcher seam that most consumer workstreams need green); WS-03's 30 s sustained-audio assertion trims to 3 s (correctness bar is `packetsSent > 0` + PCM cross-correlation, not duration); `apps/mobile/jest.config.js` sets `maxWorkers: "50%"`; Makefile parallelizes lanes via `$(MAKE) -j4`. These four changes bring realistic wall-clock to 5–7 min — still close to the line; the plan is explicit that if post-change budget slips past 6 min, WS-15 CP3 also moves to `slow`.

---

## Test infrastructure

**Source of truth: [`test-plan-design-infra.md`](./test-plan-design-infra.md).** Summary below; amendments from reviewer synthesis are flagged.

### Runners per platform

- **Python (cloud_server, iriai tools):** `pytest==8.3.3` + `pytest-asyncio==0.24.0` + `pytest-xdist==3.6.1` + `pytest-timeout==2.3.1` + `pytest-cov==5.0.0`. `asyncio_mode = "auto"`. Markers: `slow`, `device`, `network`, `integration`, `acceptance`. Default run excludes `slow`/`device`/`network`. **Amendment (reviewer-driven):** add `pytest-socket` with `--disable-socket --allow-unix-socket` to every non-`slow`-non-`network` invocation so a stray `requests.get` can't silently hit the internet.
- **TypeScript:** `vitest@2.1.4` for `packages/*` + `apps/desktop` + `apps/dashboard`; `jest@29.7.0` with `jest-expo` preset for `apps/mobile` only. Test filename convention selects marker equivalence: `*.test.ts` (default), `*.integration.test.ts` (integration), `*.slow.test.ts` (excluded by default), `*.device.test.ts` (device-only). **Amendment:** `apps/mobile/jest.config.js` → `maxWorkers: "50%"` (reviewer D-JEST-PARALLEL).
- **iOS simulator:** Maestro, scoped to exactly 3 YAML flows (`cp1_call_flow.yaml`, `cp2_transcript_flow.yaml`, `cp3_commit_flow.yaml`). Bulk iOS coverage lives at the Jest+RTL layer.
- **Browser:** Playwright `1.48.2`, Chromium only, with `--use-fake-device-for-media-stream` + `--use-file-for-fake-audio-capture=<abs path to salmon_script.wav>` for deterministic audio.

### Fixture catalog

All under `fixtures/` at repo root; <5 MB total.

- **Audio:** `fixtures/audio/salmon_script.wav` (TTS, 16 kHz mono, ~45 s), `oncall_script.wav` (~40 s), `salmon_tuna_discard.wav` (~25 s); per-chunk PCM files `chunk_{0..9}_salmon.pcm` for unit-level streaming tests.
- **LLM replay:** `fixtures/llm/functiongemma_staging_{salmon,oncall}_turn_NN.json` (one per utterance, shape = `CactusLMCompleteResult`); `fixtures/llm/second_gemma_commit_{salmon_commit,tuna_discard,oncall_commit}.json`; `fixtures/llm/claude_agent_debug_oncall.jsonl` (WS-12).
- **Event payloads:** `packages/api-types/fixtures/events.json` (one per R-27 kind, owned by WS-00); `packages/api-types/fixtures/staging_ids.json` (makeStagingId parity); `fixtures/events/{salmon,oncall,salmon_tuna_discard}.jsonl` (owned by WS-06, day-1 deliverable); `fixtures/events/call_detail_full.json` (WS-16 dashboard).
- **Google API responses:** mocked via `responses` (Python) + `msw` (TS). Fixtures at `fixtures/google/*.json` — `sheets_append_ok.json`, `tasks_insert_ok.json`, `calendar_events_insert_ok.json`, `oauth_token_refresh_ok.json`, error-path `sheets_append_403.json`.

**Single regeneration command: `make fixtures-record`** shells into `scripts/record_fixtures.py` with `--mode={audio,llm,events}`. Per-workstream regen scripts (WS-06's `regen-salmon-fixtures.ts`, WS-15's `regen-salmon-fixtures.sh`) are called by `fixtures-record`, not invoked directly. **Amendment (reviewer D-REGEN-DIVERGENCE):** workstream docs that currently reference direct invocations are updated to point at `make fixtures-record`.

### LLM determinism strategy

| Layer | Approach |
|---|---|
| Unit | contract-only (shape) OR heuristic path (no LLM) |
| Contract | recorded-replay fixtures (byte-for-byte) |
| Integration | recorded-replay default; `slow`-marked real-model variants with `temperature=0, topK=1, forceTools=true` + tolerant assertions |
| Acceptance (CP1/2/3) | recorded-replay only; real-model parallel acceptance is `slow` nightly |

**Amendment (reviewer D-5):** every recorded LLM fixture carries a `prompt_sha256` field in its header; the contract test that loads the fixture recomputes the current prompt template's SHA and fails if it drifts. Forces re-record + human review in the same PR.

### Regression command (`Makefile`)

Single top-level `Makefile` (see `test-plan-design-infra.md` for the full listing). **Amendments:**

- `test-regression: ; $(MAKE) -j4 test-py test-ts test-desktop-e2e test-mobile-maestro` (parallelizes lanes; saves ~60–90 s).
- `test-py` gains `--disable-socket --allow-unix-socket` via `pytest-socket`.
- `test-desktop-e2e` excludes `ws-15/cp1.slow.spec.ts` and `ws-15/cp3.slow.spec.ts`; both are promoted to `test-slow`.
- Per-workstream targets `test-ws-00` … `test-ws-16` unchanged.

**Budget ladder (reviewer-adjusted):**

| Stage | Realistic (post-amendments) |
|---|---|
| `test-py` (parallel lane) | ~90 s |
| `test-ts` (parallel lane) | ~120 s |
| `test-desktop-e2e` (CP2 only in default) | ~75 s |
| `test-mobile-maestro` | ~90 s |
| **Total** (parallelized, `-j4`) | **~2:00 wall-clock** (longest lane) |

**If the budget actually slips past 6 min on real hardware:** WS-15 CP2 also moves to `slow`, leaving the default lane on stub-only correctness (reviewer's D-CP-E2E flag becomes partially accepted).

---

## Per-workstream test plans

Summaries; full design lives in each `test-plan-design-ws-XX.md`.

### WS-00 — Schema & contract backbone
Covers R-27. 14 pure-function unit tests (`makeStagingId` determinism/canonicalization/cross-language parity, envelope/payload enum + discriminator validation, extra-field rejection). Contract: producer + consumer on Python AND TS sides for envelope, 8 payloads, 14 REST twins. Mock: `packages/api-types/fixtures/events.json`, `staging_ids.json`, `salmon.events.jsonl`. Acceptance command: `pytest cloud_server/tests/test_schemas_round_trip.py && pnpm --filter api-types test` + `scripts/no-inline-events.sh`. Full: [`test-plan-design-ws-00.md`](./test-plan-design-ws-00.md).

### WS-01 — Event store + persistence
Covers R-12, R-23. Unit: `PersistentEventLog.append` write-before-notify, per-`call_id` `seq` monotonicity (incl. concurrent), `wait_for_events` replay semantics, `SubjectBus`, three projections. Contract: `EventLogProtocol`, `GET/POST/WS /calls/{id}/events*`, `seq` invariants. Mock: `InMemoryEventLog` day-0.5 stub + parametrized parity tests against the real log. Acceptance: `pytest cloud_server/tests/acceptance/test_ws01_restart_persistence.py` (SIGKILL mid-call, restart, `GET` returns all events in seq order). Full: [`test-plan-design-ws-01.md`](./test-plan-design-ws-01.md).

### WS-02 — Signaling + call lifecycle
Covers R-02. Unit: pure `CallStateMachine` + `peer_count` + blind-relay pinning. Contract: cross-language `SignalingMsg` parse via Node subprocess Zod; envelope emission. Mock: `cloud_server/signaling/fixture_server.py` standalone app for WS-03. Acceptance: `pytest cloud_server/tests/acceptance/test_ws02_two_peer.py` using `TestClient.websocket_connect` driven from a `ThreadPoolExecutor` (no `wscat` subprocess). Full: [`test-plan-design-ws-02.md`](./test-plan-design-ws-02.md).

### WS-03 — WebRTC transport
Covers R-01. Unit: four extracted pure helpers (opts validation, teardown ordering, signaling routing, ICE candidate queue). Contract: `createPeer` `tsc` type-equality + consumer stubs for WS-14/15. Mock: `@cactus/rtc/test-utils/createPeerMock` — env-branched (`OscillatorNode` in browser/Playwright; `@roamhq/wrtc` `nonstandard.RTCAudioSource` in Node). Integration: two real peers over real WS-02 signaling with PCM cross-correlation + 440 Hz Goertzel bin check. Acceptance (desktop): Playwright with `--use-file-for-fake-audio-capture=<salmon.wav>`, callee taps remote via `AudioWorkletNode`, xcorr ≥ 0.80. **Amendment:** sustained-audio window trimmed from 30 s → 3 s. iOS: build-succeeds + Jest module-load smoke; physical-device audio stays a manual demo-morning check. Full: [`test-plan-design-ws-03.md`](./test-plan-design-ws-03.md).

### WS-04 — Dashboard REST + SQLite
Covers R-14. Unit: Pydantic validation (JSON-schema snapshots), SQL builders against `:memory:`, seed idempotency, OAuth state-param helpers. Contract: 12 endpoint tests C-1..C-12 with producer (FastAPI `TestClient`) + consumer (Zod parse of stored fixtures). Mock: `packages/api-types/fixtures/rest/*.json` + `msw/rest.ts` handler bundle. Acceptance: `pytest cloud_server/tests/test_rest.py -v`. OAuth handled via `responses` library, pre-baked refresh-token fixture. Full: [`test-plan-design-ws-04.md`](./test-plan-design-ws-04.md).

### WS-05 — Topic projection
Covers R-07. Unit: `reconcile_topics`, shift detection, debounce, percentile gate, short-utterance filter, dwell rail, manual-advance handler. Contract: `TopicChangedPayload` emission + manual-advance endpoint. Mock: `packages/api-types/fixtures/topic_changed_fixtures.json` (5 entries incl. adversarial-superset for Zod-strict). Integration: salmon.jsonl replay + VCR cassette for analyzer LLM (fallback `temperature=0, seed=42` tolerant-whitelist in `slow`). Acceptance: `pytest cloud_server/tests/acceptance/test_ws05_acceptance.py -q`. **Amendment (reviewer D-FLAKY-SLEEPS):** `asyncio.sleep(0.05)` in U-3 replaced with `freezegun`-style fake time. Full: [`test-plan-design-ws-05.md`](./test-plan-design-ws-05.md).

### WS-06 — On-device STT + agent tick (iOS)
Covers R-24, R-05. Unit: `makeStreamProcessor`, 3-tier `extractLocalAnalysis`, `analyzeTranscriptHeuristically` (hardcoded salmon/on-call triggers), `produceStagedCalls` — heuristic-primary per plan.md §Phase 2.5, FunctionGemma stubbed null by default. Contract: `produceStagedCalls` return shape + utterance POST body. Mock: `src/lib/staging.fixtures.ts` (5 arrays); `fixtures/events/salmon.jsonl` (WS-06 owns). Integration: WAV fed through pipeline, FunctionGemma replay fixture keyed by content SHA. Acceptance: `pnpm --filter @cactus/mobile test -- --testPathPattern="ws-06"` (autonomous, no mic). Physical-iPhone A-2 = manual demo-morning smoke. Full: [`test-plan-design-ws-06.md`](./test-plan-design-ws-06.md).

### WS-07 — Inference proxy + desktop STT
Covers R-04, R-13, R-25. Unit: `/infer/llm` validators, session-map, WAV→Int16 PCM chunker, per-session + global-LLM locks (all monkey-patched). Contract: exact `CactusLMCompleteRequest`/`Result` shape + `/infer/stt/ws` first-frame + per-chunk reply. Mock: `cloud_server/inference/stub.py` with canned salmon transcript + `CactusLMCompleteResult` fixture. Acceptance: `pytest cloud_server/tests/ws_07_acceptance.py` via FastAPI `TestClient` + `httpx-ws`. **Amendment (reviewer D-FLAKY-300MS):** `test_partial_within_300ms` promoted to `perf` marker (p95 over 10 samples), NOT a default regression gate; a shape-only `test_partial_frame_within_2s` replaces it in default. Full: [`test-plan-design-ws-07.md`](./test-plan-design-ws-07.md).

### WS-08 — Commit-review (second Gemma)
Covers R-08, R-26. Unit: `reviewStagedCall` decision/reasoning ordering, salmon→tuna negative-example prompting, defer-carry rules (gated behind `ENABLE_DEFER`). Contract: `reviewStagedCall` return + envelope emission via WS-09. Mock: `commit_review_fixtures.json` (salmon-commit + tuna-discard entries). Integration: WS-08+WS-09+WS-01 with `MockCactusLM` keyed by staging_id; time-slice fallback behind `CACTUS_DUAL_RESIDENT`. Acceptance: `pnpm --filter @cactus/mobile test -- --testPathPattern="ws-08/acceptance"` (salmon→tuna contradiction, replayed Gemma). Day-1 dual-Gemma iPhone benchmark = manual, NOT CI. Full: [`test-plan-design-ws-08.md`](./test-plan-design-ws-08.md).

### WS-09 — Shared dispatcher
Covers R-06. Unit: `(tool, canonical_args_hash)` dedup, `staging_id` commit idempotency, `useSyncExternalStore` wrapper incl. SSR `getServerSnapshot`, `getStagedForTopic`. Contract: full `DispatcherState` surface (`expectTypeOf` + fixture round-trip). Mock: `@cactus/dispatcher/test-utils` with `createMockDispatcher`, `MockToolExecutor`, `MemoryLocalStore` — fixtures generated by the acceptance test (not hand-authored) so WS-14/15 mocks stay byte-identical to real dispatcher output. Acceptance: `pnpm --filter @cactus/dispatcher test -- tests/acceptance/salmon-replay.test.ts`. Full: [`test-plan-design-ws-09.md`](./test-plan-design-ws-09.md).

### WS-10 — On-device tools (local)
Covers R-09. Unit: `update_local_todo`, `check_local_inventory`, `LocalStore` adapter round-trips (in-memory for test speed; `fake-indexeddb/auto` for desktop path, hand-rolled `InMemoryFsStore` for iOS). Contract: `ToolExecutor` + manifest shape. Mock: `apps/mobile/src/tools/manifest.ts` with `localToolManifest` as `as const` (no `execute`), day-1. Integration: WS-10+WS-09 tool_committed → tool_result envelope. Acceptance: `pnpm --filter @cactus/mobile test -- --testPathPattern="ws-10/acceptance"` + desktop variant. Full: [`test-plan-design-ws-10.md`](./test-plan-design-ws-10.md).

### WS-11 — Cloud direct-API tools + OAuth
Covers R-10 (direct half). Unit: Pydantic args models, Google-response→`ToolResultPayload` mappers, OAuth token-exchange with `responses`-mocked `oauth2.googleapis.com/token`. Contract: `POST /tools/{tool_name}/invoke` + OAuth start/callback. Mock: `cloud_server/tools/stub.py` day-1 stub, gated by `CACTUS_USE_TOOL_STUBS=1`. Acceptance (Tier 1): `pytest cloud_server/tests/test_oauth_flow.py` — full consent→refresh→call round-trip with `responses` mocks. Acceptance (Tier 2, `slow`): real Sheets append, skipped by default. Full: [`test-plan-design-ws-11.md`](./test-plan-design-ws-11.md).

### WS-12 — Cloud LLM-reasoning + iriai
Covers R-10 (LLM half), R-22. Unit: `DebugOncallIssueWorkflow` phase routing with `FakeClaudeAgentRuntime` (subclass of `iriai_compose.runner.AgentRuntime` dispatching phase-keyed fixtures via a context var). Contract: `register_handler(name, handler)` signature with WS-11 router, `ToolResultPayload` field set. Mock: shared stub from WS-11 + fake-runtime fixture. Integration: real `iriai-build-v2` `sys.path` + `FakeClaudeAgentRuntime`; asserts logs route through `agent.claude` key, never `CLIWorkflowRuntime`. Acceptance: `@pytest.mark.slow` real-Claude test with tolerant keyword-and-length assertions (not exact text). **Amendment (reviewer D-2):** `iriai-build-v2` checkout becomes a CI invariant (git submodule or vendored); the previous skip-when-absent path stays only for demo-box edge cases. Full: [`test-plan-design-ws-12.md`](./test-plan-design-ws-12.md).

### WS-13 — Tool catalog + per-user config
Covers R-11. Unit: registry merge, `trigger_override` precedence, `enabled` application. Contract: `GET /users/{id}/tools` response shape. Mock: day-1 hardcoded six-tool default. Integration: WS-13+WS-04 toggle round-trip with stubbed registries. Acceptance: `pytest cloud_server/tests/ws_13_acceptance.py`. **Amendment (reviewer D-4):** WS-13 contract test also imports WS-10's `localToolManifest` (via bridge-JSON or direct TS subprocess) and Zod-parses each entry against `ToolMetadataEntrySchema`. Full: [`test-plan-design-ws-13.md`](./test-plan-design-ws-13.md).

### WS-14 — iOS app screens
Covers R-15, R-16, R-17. Unit: screen components via RNTL (Contacts FlatList, in-call header, staged panel). Contract (consumer-only): imports from `@cactus/api-types` + `@cactus/dispatcher` validated via `expectTypeOf` and fixture parse. Integration: `createMockDispatcher` + msw + `createPeerMock`, per CP. Acceptance (per CP): `pnpm --filter mobile test --run src/integration/cp{1,2,3}.acceptance.test.tsx` — no device. Physical iPhone = manual demo-morning. Full: [`test-plan-design-ws-14.md`](./test-plan-design-ws-14.md).

### WS-15 — Desktop parity client
Covers R-18. Unit: RTL component tests + pure PCM chunker with golden SHA-256 + transcript rendering. Contract (consumer-only): `/infer/stt/ws`, `/infer/llm`, `createPeer`, `DispatcherState`, REST via Zod `.strict()` + `expectTypeOf`. Integration: Playwright with Chromium fake-media + in-process stub signaling/STT/LLM/tool-invoker/event-stream. Acceptance: 3 Playwright specs (CP1, CP2, CP3) — WebSocket frame inspection + `pc.getStats()` + confirmed-transcript string equality. **Amendments:** CP1 30 s audio window → 3 s (reviewer D-WS15-BUDGET); CP1 and CP3 specs move to `ws-15/cp{1,3}.slow.spec.ts` (only CP2 runs in default). **Stub-vs-production backstop (reviewer D-WS07-WS15-DRIFT):** one `slow`-marked CP2 variant runs WS-15 against a real `uvicorn`-served WS-07 handler (not the stub) — catches stub/handler field-name drift. Full: [`test-plan-design-ws-15.md`](./test-plan-design-ws-15.md).

### WS-16 — Dashboard pages
Covers R-19, R-20, R-21. Unit: shadcn DataTable column renderers, parts[] sorter `(ts, seq)`, staging_id correlation logic. Contract (consumer): `GET /users/:id/contacts|tool-config|tools|calls|calls/{id}` via Zod. Integration: RTL + msw + jsdom with DOM-attribute `data-staging-id` correlation check. Acceptance: Playwright against `python -m http.server` + Storybook test-runner. Full: [`test-plan-design-ws-16.md`](./test-plan-design-ws-16.md).

---

## Integration test matrix

| Pair/Triple | Real | Mocked | What's asserted | Budget |
|---|---|---|---|---|
| WS-00 ↔ WS-01 | schemas, `PersistentEventLog` | — | Python↔TS round-trip of every payload kind via Node subprocess | <3 s |
| WS-01 + WS-02 | event log, signaling server | — | `CallStartedPayload`/`CallEndedPayload` land in log; `seq` monotonic | <5 s |
| WS-02 + WS-03 | WS-02 fixture server | real UDP loopback | Two `@roamhq/wrtc` peers exchange PCM via real signaling; xcorr + 440 Hz Goertzel | <15 s |
| WS-01 + WS-05 | event log, topic worker | analyzer LLM (VCR cassette) | ≥3 `topic_changed` events at expected salmon positions | <15 s |
| WS-06 pipeline + WS-01 | agent pipeline + event log | Cactus STT (replay), FunctionGemma (replay) | `utterance`/`tool_staged` envelopes match fixture expectations | <10 s |
| WS-07 + WS-01 | inference proxy + event log | Cactus dylib (`StubLlmEngine`) | `/infer/stt/ws` finalization writes `UtterancePayload{peer}` row | <10 s |
| WS-08 + WS-09 + WS-01 | commit-loop + dispatcher + event log | `MockCactusLM` | salmon→tuna contradiction: discard salmon staging_id, commit tuna staging_id | <5 s |
| WS-09 + WS-01 | dispatcher + event log | mock `ToolExecutor` | salmon fixture replayed event-by-event; final `DispatcherState` snapshot | <3 s |
| WS-10 + WS-09 | local tools + dispatcher | — | `tool_committed` → `tool_result` via in-memory `LocalStore` | <2 s |
| WS-11 + WS-04 | tool handlers + SQLite | Google endpoints (`responses`) | `user_google_tokens` refresh round-trip | <5 s |
| WS-12 + WS-11 router | iriai runtime + FastAPI router | real Claude (→ `FakeClaudeAgentRuntime`) | log routes through `agent.claude` key, not `CLIWorkflowRuntime` | <10 s |
| WS-13 + WS-04 + WS-10 manifest | catalog endpoint + SQLite | WS-11/12 metadata (stubbed) | toggle off `log_purchase_to_sheet` → `GET /users/:id/tools` reflects; manifest Zod-parses | <5 s |
| WS-14 + WS-09 mock + WS-04 msw + WS-03 mock | screens | dispatcher, REST, peer | per-CP screen interactions in RNTL | <15 s |
| WS-15 + stubs (CP2 default) | Next.js + Playwright | signaling, STT, LLM, tools, event stream | transcript + staged panel populate from salmon fixture | ~75 s |
| WS-15 + real WS-07 (CP2 slow) | Next.js + real uvicorn | — | stub/handler field-name drift catch | ~45 s (slow) |
| WS-16 + msw WS-04 + fixture JSON | dashboard pages | REST, event projections | call-history DOM `data-staging-id` correlation visible | <10 s |

---

## Demo script tests (CP1, CP2, CP3)

Each checkpoint is verified at four layers: per-screen RNTL (WS-14), Playwright browser (WS-15), Maestro simulator YAML, and pytest `acceptance` mark. Default-regression includes the first three; `slow` nightly adds real-service end-to-end (reviewer D-CP-E2E partial mitigation).

### CP1 — Call lifecycle + contacts slice
**Setup:** msw-stubbed REST; `cloud_server/signaling/fixture_server.py` on loopback; `createPeerMock` in RN; Chromium fake-media on desktop.
**Fixtures used:** `packages/api-types/fixtures/rest/contacts.json`, `users.json`; `@roamhq/wrtc` silent-tone PCM.
**Commands:**
- `pnpm --filter mobile test --run src/integration/cp1.acceptance.test.tsx`
- `pnpm --filter @cactus/desktop exec playwright test tests/e2e/cp1.spec.ts` (default regression; 3 s audio window after amendment)
- `cd apps/mobile && maestro test tests/maestro/cp1_call_flow.yaml`
- `pytest -m "acceptance and cp1"` (covers WS-02 two-peer signaling + WS-04 contacts REST)

**Pass criteria:** `iceConnectionState === "connected"`; `packetsSent > 0`; call-header visible; hang-up returns to contacts; `call_started` and `call_ended` envelopes in event log in order. All autonomous.

### CP2 — Transcript + staged panel
**Setup:** `cloud_server/inference/stub.py` serving recorded Moonshine + FunctionGemma replays; WS-15 acceptance runs against `--use-file-for-fake-audio-capture=fixtures/audio/salmon_script.wav`; WS-14 uses `createMockDispatcher(cp2State)` fed from salmon.jsonl.
**Fixtures used:** `fixtures/audio/salmon_script.wav`, `fixtures/events/salmon.jsonl`, `fixtures/llm/functiongemma_staging_salmon_turn_*.json`, `apps/mobile/src/lib/__tests__/fixtures/functiongemma.replay.json`.
**Commands:**
- `pnpm --filter mobile test --run src/integration/cp2.acceptance.test.tsx`
- `pnpm --filter @cactus/desktop exec playwright test tests/e2e/cp2.spec.ts` (default regression)
- `cd apps/mobile && maestro test tests/maestro/cp2_transcript_flow.yaml`
- `pytest -m "acceptance and cp2"`
- **Slow backstop:** `pnpm --filter @cactus/desktop exec playwright test tests/e2e/ws-15/cp2.slow.spec.ts` (real WS-07 uvicorn; gates against stub drift)

**Pass criteria:** ≥7 transcript rows populated in expected order; ≥3 `topic_changed` events (manual-advance used for determinism on the integration side, real topic projection in slow backstop); staged panel shows `log_purchase_to_sheet` card muted. Autonomous.

### CP3 — Commit + tool execution + call history
**Setup:** CP2 stack + `cloud_server/tools/stub.py` tool invoker + WS-08 replay; WS-16 fed `fixtures/events/call_detail_full.json`.
**Fixtures used:** CP2 set + `fixtures/events/salmon_tuna_discard.jsonl`, `fixtures/llm/second_gemma_commit_{salmon,tuna}.json`, `fixtures/google/sheets_append_ok.json`, `fixtures/events/call_detail_full.json`.
**Commands:**
- `pnpm --filter mobile test --run src/integration/cp3.acceptance.test.tsx`
- `pnpm --filter @cactus/desktop exec playwright test tests/e2e/ws-15/cp3.slow.spec.ts` (moved to slow per budget amendment)
- `cd apps/mobile && maestro test tests/maestro/cp3_commit_flow.yaml`
- `pytest -m "acceptance and cp3"` (default; exercises commit-loop + tool router + event log via stubs)
- `pnpm --filter @cactus/dashboard test -- tests/acceptance/call-history.spec.ts`

**Pass criteria:** staged cards transition to committed with inline `ToolResultPayload` renders; `update_local_todo` persists across page reload (idb-keyval round-trip); dashboard call-history shows `data-staging-id` DOM correlation for at least one staged/committed pair; `fixtures/events/salmon_tuna_discard.jsonl` replay yields `tool_discarded{salmon}` + `tool_committed{tuna}`.

**Demo-morning additional (manual, not regression):** physical iPhone audio smoke, Google OAuth re-consent, live Sheet append verification. Consolidated in a `DEMO_DAY_CHECKLIST.md` (see §Open conflicts below, item 3, for ownership).

---

## Implementation agent workflow

Literal, no judgment calls required.

1. **Before declaring WS-X done:**
   - `make test-ws-<XX>` — must exit 0.
   - `make test-integration` — must exit 0.
   - The acceptance test for your WS's current CP target must pass.
2. **When changing a published contract (anything in `packages/api-types/` or `cloud_server/events/schemas.py`):**
   - Identify consumers via `workstreams.md` "Depends on" column (reverse lookup).
   - Update consumer-side contract tests in each dependent WS in the same PR.
   - Add the dependent workstream IDs under a `## Dependent workstreams` heading in the PR description.
3. **When adding an LLM-backed feature:**
   - Run `make fixtures-record`.
   - Commit the fixture diff with a message enumerating scenarios covered.
   - Include at least one replay-integration test that asserts each new fixture produces the expected staged/committed/discarded outcome.
4. **When a bug is found:**
   - Write a failing regression test first, under the responsible WS's directory. Name after the symptom, not the fix.
   - Land test + fix together.
5. **Before opening the PR:**
   - `make test-regression` must exit 0.
   - Run `scripts/no-inline-events.sh` — must exit 0.
6. **On `make test-regression` failure:**
   - Run `make test-ws-<XX>` for each failing test's workstream to localize.
   - Paste the focused output into the PR description.
7. **When `fixtures/events/salmon.jsonl` or `fixtures/audio/salmon_script.wav` changes:**
   - Re-run `make fixtures-record` end-to-end (it calls every per-lane regenerator).
   - Review the resulting diff turn-by-turn before committing.

---

## Verification agent workflow

1. **On each check-in or after a batch lands:**
   - `make test-regression` — must exit 0.
   - If a lane fails: `make test-ws-<XX>` for the failing WS; report the failing test name + file + WS owner.
2. **CP gate verification:**
   - CP1: `pytest -m "acceptance and cp1"` + `playwright test tests/e2e/cp1.spec.ts` + `maestro test tests/maestro/cp1_call_flow.yaml`. All three green.
   - CP2: same with `cp2` suffix. Include the `ws-15/cp2.slow.spec.ts` real-WS-07 backstop in the verification (drift check).
   - CP3: same with `cp3` suffix.
3. **On finding a bug:**
   - Write a failing regression test first (symptom-named) under the responsible WS's directory — must fail on `main`.
   - Cross-reference `workstreams.md` → R-IDs covered column to identify the WS owner and the CP gate it blocks.
   - File the fix request naming (a) failing test file, (b) WS ID + owner, (c) blocked CP gate.
4. **Nightly:**
   - `make test-slow` — real Claude `debug_oncall_issue` + real Sheets append + dual-Gemma iPhone benchmark (if device connected).
   - `make test-device` if an iPhone is attached.
   - Slow-tier failures tag `risk`, not `blocker`; fixture-replay covers the shippable path.
5. **Demo-morning (day 8):**
   - Execute `DEMO_DAY_CHECKLIST.md` (see open conflict #3). All items must pass before the demo.
   - Re-run Google OAuth consent for both demo users (7-day Testing-mode limitation).
   - `make test-slow`.
   - Physical iPhone audio smoke (manual, not automatable).

---

## Open conflicts

Reviewer disagreements or judgment calls the synthesis lead could not resolve without the user. Presented as decisions, not silent picks.

1. **Regression budget realism vs. coverage breadth.** Reviewer 2 flagged the 4:45 claim as indefensible; synthesis moved WS-15 CP1 + CP3 specs to `slow` and kept only CP2 in default. This accepts a real coverage reduction — CP1 and CP3 Playwright coverage only runs nightly. **Decision needed:** if the user prefers CP breadth over budget, restore CP1 + CP3 in default and accept ~8 min wall-clock for `make test-regression`; otherwise leave the `slow` promotion in place.

2. **Stub-vs-production drift (WS-07 ↔ WS-15).** Reviewer 2 flagged that all WS-15 acceptance tests run against `cloud_server/inference/stub.py`, never the real WS-07 handler. Synthesis added one `slow`-marked `ws-15/cp2.slow.spec.ts` that boots real uvicorn as a backstop, and a WS-07 test that feeds the stub's fixtures through the real handler. **Decision needed:** is the single CP2 backstop sufficient, or should all three CPs have a real-handler variant? Adding all three doubles Playwright cost in `slow` tier (~2 min nightly).

3. **Manual-smoke consolidation.** Both reviewers flagged that dual-Gemma iPhone benchmark, OAuth re-consent, physical-iPhone audio smoke, and `slow` Sheets live only in prose across multiple WS files. Synthesis recommends authoring `DEMO_DAY_CHECKLIST.md` with named owners + pass criteria + commands. **Decision needed:** who owns the checklist document? Proposal: VAH owns dual-Gemma benchmark, TL owns OAuth re-consent, VAH owns physical-iPhone smoke, MAD owns Sheets live-write. If different ownership is preferred, user to assign.

4. **Optional-field coupling (Reviewer 2 D-OPT-FIELD).** Zod `.strict()` rejects unknown fields but accepts missing optional fields, so adding an optional field to `ToolStagedPayload` in WS-00 can silently skip WS-09 consumer coverage. Synthesis recommends WS-09 snapshot the full `DispatcherState.staged[*]` including optional keys. **Decision needed:** is snapshot-testing every optional field across every payload too noisy? Alternative: require every WS-00 schema change to bump a `SCHEMA_VERSION` string that all consumer tests assert against. Minor cost, catches adds.

5. **Flakiness vs. coverage for latency bounds (Reviewer 2 D-FLAKY-300MS).** WS-07's 300 ms partial-transcript assertion is load-sensitive. Synthesis moved it to a `perf` marker with p95 over 10 samples and kept a shape-only `<2 s` gate in default. **Decision needed:** accepted as-is or keep the 300 ms bound in default (accepting CI flakes)?

6. **Real-LLM fixture staleness (Reviewer 1 D-5).** Synthesis added a `prompt_sha256` header in every recorded LLM fixture so prompt-template drift forces re-record. **Decision needed:** accept the small tooling cost of hashing prompts, or rely on human vigilance during PR review?

7. **R-22 skip path (Reviewer 1 D-2).** WS-12 integration test skips if `iriai-build-v2` checkout is absent. Synthesis recommends vendoring/submoduling so CI fails closed. **Decision needed:** git submodule (pinned commit, easy to update) or vendor-copy (frozen; no upstream pulls)?
