# Test plan review — Coverage + autonomy

Reviewer 1 focus: coverage-matrix completeness, producer↔consumer contract symmetry, autonomy-rule violations, LLM determinism soundness, and likely-to-fail risks.

## R-ID coverage matrix

Walking PRD §5 R-01 through R-27, matching to WS-nn test files.

| R-ID | Description | Primary test file(s) | Test names | Status |
|---|---|---|---|---|
| R-01 | P2P WebRTC audio | test-plan-design-ws-03.md | U-1..U-4, C-1..C-4, I-1..I-3, A-CP1 two-tabs-30s Playwright | covered |
| R-02 | Cloud signaling endpoint | test-plan-design-ws-02.md | U-1 state-machine, U-3 relay, I-1..I-3 (eventlog/schemas), `test_two_peer_acceptance` | covered |
| R-03 | ~~dual-stream STT iOS~~ (superseded) | — | N/A — PRD marks superseded by R-24 | skipped correctly |
| R-04 | Dual-stream STT desktop (cloud-backed POST) | test-plan-design-ws-07.md | `test_llm_accepts_exact_ios_request_shape`, `test_full_wav_produces_expected_confirmed_transcript`, `test_curl_equivalent` | covered |
| R-05 | Agent inference tick | test-plan-design-ws-06.md | U-2 (extractLocalAnalysis), U-3 (heuristic), U-4 (produceStagedCalls), I-1..I-5, A-1 fixture replay | covered |
| R-06 | Tool dispatcher + staging buffer | test-plan-design-ws-09.md | U1 dedup, U2 idempotency, U3 hook, U4 getStagedForTopic, I1 salmon, A salmon-replay | covered |
| R-07 | Topic projection | test-plan-design-ws-05.md | U-1 reconcile, U-2 shift detect, U-3 debounce, U-4 percentile gate, U-6 dwell, I-1 salmon, A-1 | covered |
| R-08 | Topic-boundary commit | test-plan-design-ws-08.md | U-7 commit-loop, U-8 idempotency, I-1 contradiction, A-1 | covered |
| R-09 | On-device tool execution | test-plan-design-ws-10.md | update_local_todo tests, check_local_inventory tests, acceptance restart round-trip | covered |
| R-10 (direct API half) | Cloud tool direct-API | test-plan-design-ws-11.md | Sheets/Tasks/Calendar mapping tests, test_oauth_flow.py, I-1/I-2 | covered |
| R-10 (LLM-reasoning half) | debug_oncall_issue | test-plan-design-ws-12.md | unit phase routing, §5 context seeding, A-1 fake, A-2 slow real Claude | covered |
| R-11 | Tool catalog + per-user config | test-plan-design-ws-13.md | U1..U6 merge, C1..C5 endpoint, I1..I4, acceptance | covered |
| R-12 | Event store + projections | test-plan-design-ws-01.md | event log unit, persistent log, projections, contracts | covered |
| R-13 | `/infer/stt`, `/infer/llm` proxy | test-plan-design-ws-07.md | LLM request/response unit + contract + integration | covered |
| R-14 | Dashboard REST + SQLite schema | test-plan-design-ws-04.md | U-1 models, U-2 queries, C-1..C-12 endpoints, I-1..I-3 | covered |
| R-15 | Contacts screen iOS | test-plan-design-ws-14.md | test_contacts_* unit + I-1 CP1 | covered |
| R-16 | Tools screen iOS | test-plan-design-ws-14.md | test_tools_* unit + I-1 CP1 | covered |
| R-17 | In-call screen iOS | test-plan-design-ws-14.md | header/transcript/panel unit + I-1..I-3 | covered |
| R-18 | Desktop parity client | test-plan-design-ws-15.md | U-1..U-6 components, C-1..C-5 contracts, I-1..I-6, A-CP1..A-CP3 | covered |
| R-19 | Tool config page | test-plan-design-ws-16.md | `toolConfig.page.test.tsx`, acceptance `toolConfig.spec.ts` | covered |
| R-20 | Contacts page | test-plan-design-ws-16.md | `contacts.page.test.tsx`, acceptance `contacts.spec.ts` | covered |
| R-21 | Call history page | test-plan-design-ws-16.md | `callDetail.page.test.tsx` + integration #3 + acceptance `callHistory.spec.ts` | covered |
| R-22 | Cloud `AgentRuntime` wiring | test-plan-design-ws-12.md | §1 vendor_paths, §3 logs route through `agent.claude`, §4 router reachable | covered |
| R-23 | Persistent SQLite event log | test-plan-design-ws-01.md | SQLite schema tests, seq monotonicity, `test_kill_mid_call_restart_get_returns_all_events_in_seq_order` acceptance | covered |
| R-24 | Each-side-transcribes-itself | test-plan-design-ws-06.md | U-1 makeStreamProcessor, C-2 utterance POST, I-1 pipeline replay | covered |
| R-25 | Streaming `/infer/stt/ws` | test-plan-design-ws-07.md | `test_ws_first_frame_schema`, `test_partial_transcript_within_300ms`, `test_finalization_appends_event` | covered |
| R-26 | Commit-review on second Gemma | test-plan-design-ws-08.md | U-1..U-10, I-1 contradiction, I-4 time-slice, I-5 on-device smoke | covered (partial — see defects) |
| R-27 | Event envelope + payload schemas v1 | test-plan-design-ws-00.md | staging_id determinism, envelope kind literal, 8 payload unit + contract, cross-language round-trip | covered |

**Coverage gaps flagged:**

- **None of the R-IDs is wholly uncovered.** R-03 is correctly skipped as PRD-superseded.
- **R-26 partial:** WS-08 covers the commit-review *logic* but the dual-Gemma co-residency benchmark is explicitly carved out as "manual day-1 smoke, not CI" (see Defect D-3 below). The benchmark **is in the correct place** (there is no way to measure iPhone thermal throttling in CI), but it is listed in the test plan as "not automatable" rather than being explicitly scheduled somewhere with an owner + pass-criterion. Mild coverage gap.
- **R-22 partial, skippable:** integration test I-1 in WS-12 skips if `~/src/iriai/iriai-build-v2/` isn't checked out on the CI host. WS-12's plan addresses this ("integration tests skip with pytest.skip; demo-box asserts presence"), but the demo-box assertion only runs in the `slow` tier. If CI ever becomes the only verifier, R-22 wiring drift would go undetected. See Defect D-2.

## Contract completeness audit

Walking every contract declared in workstreams.md's "Outputs to other workstreams" sections for producer↔consumer symmetry.

| Contract | Producer test | Consumer test | Status |
|---|---|---|---|
| `EventEnvelope` + 8 payload schemas (WS-00) | ws-00 §contract `test_envelope_producer.py`, `test_payloads_*.py` | ws-01 Contract-1 `test_event_log_protocol.py`, ws-02 C-5, ws-05 C-1, ws-06 C-1..C-3, ws-07 C-1..C-3, ws-08 C-1..C-3, ws-09 C4, ws-10 `result-payload.contract`, ws-11 `test_schema_coupling.py`, ws-14 `test_consumes_*`, ws-15 C-1..C-5, ws-16 contracts 1-5 | covered (both sides) |
| `staging_id` helper (WS-00) | ws-00 C-5 `staging_id.producer.test.ts` + `test_staging_id_parity` | ws-09 C5, ws-06 U-4.4/4.5 + C-3.1, ws-08 C-7, ws-16 #4 `makeStagingId.test.ts` | covered (both sides) |
| `PersistentEventLog` / `EventLogProtocol` (WS-01) | ws-01 Contract 1..5 | ws-02 R-4 (mypy + spy), ws-05 mock-contract note, ws-06 I-1 in-memory sink, ws-07 `test_finalization_writes_real_utterance_row`, ws-11 §M stub | covered (both sides) |
| WS `/calls/{id}/events/ws` stream (WS-01) | ws-01 Contract 4 `test_ws_events_stream.py` | ws-09 I1 (real stream replay), ws-14 via mock dispatcher, ws-15 `stub WS /calls/:id/events/ws` I-3/I-4, ws-16 via `GET /calls/:id` | covered (both sides) |
| `POST /calls/{id}/events` (WS-01) | ws-01 Contract 3 `test_rest_events_post.py` | ws-06 C-2.1 (mock fetch), ws-09 I2, ws-15 stub usage | covered (both sides) |
| `SignalingMsg` union (WS-02) | ws-02 C-1 producer + C-2 consumer-reads | ws-03 C-4 signaling-msg-regression + unit U-3 router + integration real server | covered (both sides) |
| `/signaling/{call_id}` WebSocket URL (WS-02) | ws-02 Acceptance `test_two_peer_acceptance` | ws-03 integration #1 two-peer loopback uses real WS-02 server | covered (both sides) |
| `createPeer(...)` package interface (WS-03) | ws-03 C-1 signature + C-2 observable + C-3 consumer-imports | ws-14 `test_consumes_createPeer_signature`, ws-15 C-3 | covered (both sides) |
| `createPeerMock` test-utils (WS-03) | ws-03 §Mock contract | ws-14 `test_consumes_createPeerMock_signature`, ws-15 U-3 uses it | covered (both sides) |
| REST `UserOut/ContactOut/...` (WS-04) | ws-04 C-1..C-12 producer tests emit fixtures | ws-13 C (imports), ws-14 `test_consumes_ContactOut_shape`, ws-15 C-5 rest.contract, ws-16 C-1..4 | covered (both sides) |
| `/oauth/google/start`+`callback` + `user_google_tokens` schema (WS-04) | ws-04 C-11 producer + `test_callback_writes_refresh_token` | ws-11 Integration test_user_google_tokens_integration (consumer of the table) | covered (both sides) |
| `MSW handlers @cactus/api-types/msw/*` (WS-04) | ws-04 §Mock contract defines handlers | ws-14 jest setup consumes, ws-15 msw consumes, ws-16 msw consumes | covered |
| `TopicChangedPayload` emission + manual-advance endpoint (WS-05) | ws-05 C-1/C-2/C-5 | ws-08 C-3 (receives topic_changed), ws-09 C4 (ingests), ws-14 test_consumes_TopicChangedPayload, ws-15 A-CP2 topic-label | covered |
| `salmon.jsonl` fixture (WS-06 owns) | ws-06 R-3.1 fixture-authenticity CI hook regenerator | ws-05 I-1 consumes, ws-09 I1/Acceptance replays, ws-14 via dispatcher fixtures, ws-15 stub replay, ws-16 `call_detail.json` parallel | covered (both sides) |
| `staging.fixtures.ts` (WS-06) | ws-06 C-4.1/4.2 | ws-08 §Mock-contract usage pattern, ws-09 U4 (imports) | covered |
| `produceStagedCalls` staging API (WS-06) | ws-06 U-4 unit, I-5 replay | ws-13 I-3 pipeline subprocess consumes | covered |
| `/infer/llm` + `/infer/stt/ws` (WS-07) | ws-07 C-1..C-3 + acceptance | ws-15 C-1/C-2 consumer contracts + A-CP2 inspect frames | covered (both sides) |
| WS-07 stub `cloud_server/inference/stub.py` | ws-07 §Mock contract stub | ws-15 uses in I-2..I-5, A-CP2/A-CP3 | covered |
| `commit_review_fixtures.json` (WS-08) | ws-08 fixture-validation test | ws-10/11/12 "Downstream usage pattern" — but no named consumer test found in ws-10/11/12 plans | **partial — see D-1 below** |
| `reviewStagedCall` / `runCommitLoop` (WS-08) | ws-08 U-1..U-10, A-1 | WS-09 gets `getStagedForTopic` called — C-4/C-5 in ws-08 pin WS-09 side | covered |
| `Dispatcher` + `DispatcherState` + `useDispatcherState` (WS-09) | ws-09 C1..C5, A salmon-replay | ws-14 test_consumes_DispatcherState_type + I-1..I-3, ws-15 C-4 + U-3/U-5/U-6 + A-CP tests | covered (both sides) |
| `ToolExecutor` / `LocalStore` interfaces (WS-09) | ws-09 C1 types + consumer fixtures in `__tests__/consumer-fixtures/` | ws-10 §3 `local-executor.contract.test.ts`, ws-15 desktop local tools consume | covered (both sides) |
| `@cactus/dispatcher/test-utils` `createMockDispatcher` (WS-09) | ws-09 §Mock contract defines | ws-14 every unit + integration uses, ws-15 U-3/U-5/U-6 + A-CP tests use | covered |
| Local tool manifest (`localToolManifest`) (WS-10) | ws-10 C-3 `manifest.contract.test.ts` + §Mock contract | ws-13 "consumer side owned by WS-13" — but WS-13 plan's U-6 asserts the *six tools* set, doesn't directly import WS-10's manifest file. Bridge script `scripts/export-local-manifest.ts` is noted but **no consumer contract test in WS-13 explicitly imports the exported JSON**. **Partial — see D-4 below** | partial |
| Cloud tool router `POST /tools/{name}/invoke` (WS-11) | ws-11 `test_tools_invoke_contract.py` + acceptance | ws-12 Contract §3 registration + §4 handler reachable, ws-15 `POST /tools/{name}/invoke` stub usage in A-CP3, ws-14 reads committed results via dispatcher. Also WS-11 has `test_consumer_fixtures.py` parameterized for WS-09/WS-14/WS-15 fixture bodies | covered (both sides) |
| WS-11 stub `POST /tools/{tool_name}/invoke` (WS-11) | ws-11 `test_tool_stub_contract.py` | ws-09 dispatcher commit path, ws-14 staged→committed render, ws-15 A-CP3 | covered |
| `register_handler(name, handler)` router seam (WS-11→WS-12) | ws-12 Contract §1/§2/§7 | ws-11 producer side — `TestRouterDispatch::test_debug_oncall_issue_routes_to_registered_WS12_handler` | covered (both sides) |
| `vendor_paths.ensure_repo_paths()` adds iriai-build-v2 (WS-12) | ws-12 Integration §1 | no consumer tests (internal to WS-12); WS-07 has its own `vendor_paths` extension story — independent | covered (producer only, no direct consumers) |
| `GET /users/:id/tools` merged view (WS-13) | ws-13 C-1..C-5 producer + `tools_response_alice_default.json` | ws-06 consumes via pipeline.ts (no explicit consumer test referenced — but I-3 in WS-13 subprocesses WS-06), ws-14 `test_consumes_ToolCatalogEntry_shape` + MSW handler consumes, ws-15 U-2 + C-5 + A-CP1/2, ws-16 C-3 `tools.contract.test.ts` | covered (both sides) |
| Stub `GET /users/:id/tools` day-1 file (WS-13) | ws-13 §Mock contract | ws-14 msw-imports fixture, ws-15 route handler mock, ws-16 fixture consumer | covered |

**Contract symmetry defects flagged (numbered in Defects summary):**

- **D-1:** WS-08's `commit_review_fixtures.json` has a producer test (fixture-validation in WS-08 itself) but **no named consumer test** in any of WS-10 / WS-11 / WS-12's plans actually imports and parses that fixture. WS-10's plan mentions it in prose ("Downstream usage pattern") but no concrete test file lists the fixture as an input. Fix: add a consumer-side test in WS-10's `packages/dispatcher/.../integration/local-tools.test.ts` (or in WS-11's contract suite) that loads `commit_review_fixtures.json` and feeds its `expected_envelope` into the SUT.
- **D-4:** WS-10's `localToolManifest` is producer-tested but WS-13's consumer-side test U-6 only asserts the *six-tool name set*, not that each entry *parses against the WS-10-exported shape*. The bridge script is optional. Fix: WS-13 should include a contract test that loads WS-10's manifest (via the bridge JSON or a direct TS import in a smoke CLI) and Zod-parses each entry against `ToolMetadataEntrySchema`.

All other contracts have both producer and consumer sides — strong symmetry overall.

## Autonomy audit

Walking every "Autonomy notes" section for red flags. Format: file:test_name — concern — suggested fix.

Flagged items (ordered by severity):

1. **test-plan-design-ws-03.md:acceptance test §2(a) "Module-load smoke" + §2(b) "Build smoke in CI"** — iOS physical-device UI test explicitly deferred as manual CP1-morning check per plan.md §CP1 step 4. *This is flagged as manual per the plan spec.* No action — the plan is correct that physical-iPhone audio-session testing is unautomatable at hackathon scale. Compliant: correctly labelled as manual smoke, not regression.

2. **test-plan-design-ws-06.md:A-2 Manual smoke (physical iPhone)** — "say: 'I need 15 pounds of salmon'" is a mic-in-mouth check. *Correctly labelled as "demo-morning gate, not a regression test".* Compliant.

3. **test-plan-design-ws-08.md:I-5 on-device critic integration** — "Real `CactusLM` + real Gemma-3 270M base weights" — but the plan gates it behind `RUN_DEVICE_TESTS=true` env var and sets tolerant assertions (`decision ∈ {commit, discard}`, "at least one of {salmon→discard, tuna→commit}"). Compliant — tolerant + `temperature:0, topK:1, forceTools:true`. The tolerant assertion on "at least one" side acknowledges 270M critic BFCL accuracy; this is the right call.

4. **test-plan-design-ws-08.md:§Autonomy notes — "Day-1 dual-Gemma benchmark"** — "cannot be simulated in CI — iOS process memory limits, thermal throttling, and Cactus dylib behavior on-device are all hardware-bound." *Correctly identified as manual owned by VAH.* But: no pass-criterion is wired into any written CI gate or PR checklist item — only in prose. **Defect D-3: add an explicit demo-day-morning checklist item (tracked in the infra-test plan's §Demo-morning ritual) that runs the dual-Gemma benchmark script + records thermal state, with a named owner.**

5. **test-plan-design-ws-11.md:Tier 2 slow acceptance `test_sheets_real_slow.py`** — touches live Sheets + real refresh tokens. Correctly `@pytest.mark.slow` + `skipif` gated. Compliant. But: it's marked as "opt-in" and the demo-morning ritual is prose-documented only. See D-3.

6. **test-plan-design-ws-12.md:A-2 slow real Claude** — real Claude call, tolerant assertions (`"kafka" in body.lower()`, `len(body) > 100`). Compliant — tolerant keyword check plus length floor is the right shape. `@pytest.mark.slow` gating confirmed.

7. **test-plan-design-ws-15.md:Integration I-6 two Playwright pages + real ICE** — uses `chromium.launch({args: ["--use-fake-device-for-media-stream", "--use-file-for-fake-audio-capture=..."]})`. Deterministic. Compliant.

8. **test-plan-design-ws-14.md** — "bugs that require a real device — audio session collision, WebRTC negotiation, Cactus memory pressure — are WS-03 / WS-06 / WS-08's responsibility". Correctly delegates. Compliant.

9. **test-plan-design-ws-05.md:I-3 sensitivity knob COARSE vs FINE** — assertions "COARSE emits ≥3 but ≤5 topic changes. FINE emits strictly more... COARSE set is a positional subset of FINE." This is a **tolerant assertion over a real LLM call** (analyzer Claude Haiku via VCR cassette). The cassette replay is what makes it deterministic in CI. Compliant.

10. **test-plan-design-ws-06.md:U-3.5 on-call follow-up schedules calendar** — asserts `create_google_calendar_event({title: "Post-mortem", start: <tomorrow 3pm>, end: <tomorrow 4pm>})`. Uses Jest fake timers to freeze `Date.now`. Compliant.

11. **test-plan-design-ws-04.md:U-4 `make_state` — "monkeypatch `secrets.token_urlsafe`"** — pure determinism via monkeypatch. Compliant.

12. **test-plan-design-ws-07.md:`test_partial_transcript_within_300ms`** — wall-clock latency assertion "elapsed_ms < 300" with `SLOW_CI=1` adding 150ms tolerance. Compliant but **mildly flaky in practice** on shared CI hardware. See D-6 below.

13. **test-plan-design-ws-12.md:§Integration 3 "Server logs route through `agent.claude` key"** — relies on log-string matching. This is brittle to logging-format changes but is pragmatic; a structured log event emission would be cleaner. Minor; not a blocker. Noted.

14. **test-plan-design-ws-11.md:§Autonomy audit checklist — `pytest-socket` with `--disable-socket`** — good pattern; enforced via CI. Compliant.

No violations of "listen by ear", "speak into mic for regression", "click OAuth consent for regression", or "physical device for regression" are present. All such items are correctly marked as manual/demo-morning/nightly/opt-in. The plan is autonomy-compliant modulo D-3 (wire up the manual smokes into a written checklist with owners).

## LLM determinism critique

### WS-05 (topic projection — Claude Haiku via VCR)

**Strategy:** Unit + contract replay recorded `AnalyzerReply` JSON — fully deterministic. Integration uses `temperature=0, top_p=1, seed=42` against VCR cassette `cassettes/salmon_analyzer.vcr.yaml`. Acceptance uses cassette only.

**Assessment:** Sound. Tolerant label-keyword assertion absorbs model-version drift. **Minor concern:** the cassette "re-record ritual" is a manual step. If the prompt changes without a re-record, tests silently pass against stale cassettes. Recommend adding a hash in the cassette header that pins the prompt template; mismatch = test failure. Call this out in D-5.

### WS-06 (FunctionGemma staging + heuristic primary)

**Strategy:** Heuristic `analyzeTranscriptHeuristically` is the **primary** demo path; FunctionGemma is decorator only. Unit tests hit heuristic only (no LLM). Contract tests use recorded `functiongemma.replay.json` keyed by message-content hash. Integration I-4 bypasses FunctionGemma via `{skipModel: true}`; I-5 uses replay.

**Assessment:** Strong. The heuristic-primary architectural decision makes 61.6% BFCL Simple accuracy irrelevant to demo correctness. Recording-replay + `temperature:0, topK:1, forceTools:true` is the correct determinism pattern. The replay-miss fallback ("throw with 'no replay entry' message") prevents silent coverage holes.

**Minor concern:** The replay file carries a `_generatedWith` version header (R-4.2) — good. But no test asserts replay-miss is distinguishable from replay-hit. Recommend adding a negative test that deliberately sends an un-recorded prompt and asserts the error message.

### WS-07 (FunctionGemma via Cactus dylib + Moonshine STT)

**Strategy:** Two modes — stub `StubLlmEngine` / `StubSttEngine` (default, deterministic) and real-dylib mode behind `@pytest.mark.dylib`. Real mode asserts `functionCalls[0].name` and `arguments.tool` (pinned) but not `rationale` text (acknowledged non-deterministic). Moonshine uses `difflib.SequenceMatcher.ratio() > 0.92` — tolerant fuzzy assertion.

**Assessment:** Sound. The ratio-based Moonshine tolerance is the correct call — STT at temp=0 isn't bit-exact across dylib rebuilds. Documented tradeoff. Mode-gating via `CACTUS_DYLIB_PRESENT=1` is correct.

**Concern:** The 300ms latency assertion (`test_partial_transcript_within_300ms`) is a wall-clock test. Even with `SLOW_CI=1` tolerance, it'll flake on under-provisioned CI runners. See D-6.

### WS-08 (second Gemma critic)

**Strategy:** Unit tests inject a `lm.complete` fake returning recorded fixtures. Integration uses `MockCactusLM` keyed by staging_id. On-device I-5 is tolerant-gated and opt-in.

**Assessment:** Sound. Deterministic-by-construction fakes. Tolerant on-device assertion ("decision in {commit,discard}, at least one of {salmon→discard, tuna→commit}") is honest about 270M critic limits.

**Concern:** Dual-Gemma benchmark has no scheduled automation — only prose. See D-3.

### WS-12 (Claude via iriai_build_v2 `ClaudeAgentRuntime`)

**Strategy:** Default tests use `FakeClaudeAgentRuntime` returning phase-keyed fixture JSON. Real Claude path is exactly one `@pytest.mark.slow` test with tolerant assertions (`status=="ok"`, `"kafka" in body.lower()`, `len(body)>100`).

**Assessment:** Sound. The `FakeClaudeAgentRuntime.from_fixture_dir(...)` pattern is clean. Re-recording script (`rerecord_claude_workflow.py`) is documented with a human-review step — keeps fixtures honest.

**Minor:** Fixture-upgrade ritual depends on human vigilance. Recommend the re-recording script also compute + commit a SHA of the prompt template used, similar to WS-05 recommendation.

**Overall LLM determinism verdict:** All five workstreams use sound strategies (replay-fixture primary, tolerant-only for real-model smoke, `temperature=0 + forceTools + seed` when live). The recurring gap is **cassette/replay staleness detection** — no workstream enforces "if the prompt changed, the fixture MUST be regenerated." D-5 covers this.

## Top 5 most likely test-plan failures

Ranked by likelihood × impact during the 8-day hackathon.

1. **R-27 schema lands late or drifts mid-sprint** — plan.md Phase 0.5 flags R-27 as the day-0 blocker. If MAD's schemas miss day 0 or if WS-00 lands a field rename after day 2, the cascading fixture-drift failures across all 16 downstream test suites will consume a full day to untangle. **Mitigation (in-plan):** WS-00's `no-inline-events.sh` CI grep, `scripts/check-schema-parity.py`, and fixture-round-trip tests are all designed for this. **Additional mitigation (suggested):** Freeze `SCHEMA_VERSION = "1"` and forbid bumps until all CP gates green; require any WS-00 PR to auto-regenerate every fixture in the same commit (single-PR schema change).

2. **Fixture drift: `salmon.jsonl` / `salmon.wav` regenerated without updating dependent golden hashes** — WS-15's PCM golden SHA-256 hashes, WS-16's `call_detail.json`, WS-09's acceptance snapshot, WS-14's dispatcher fixtures, and WS-06's `staging.fixtures.ts` all derive from the same salmon demo but are regenerated via different scripts. A single-point change that updates `salmon.wav` without re-running every downstream regenerator will leave half the suite green and half red. **Mitigation (in-plan):** WS-06's `scripts/regen-salmon-fixtures.ts` CI check ("regenerate in-memory, compare byte-for-byte; fail on drift"). **Suggested strengthening:** Single `make fixtures-record` in the infra test plan runs every regenerator in topological order — ensure that's the *only* sanctioned path.

3. **Google OAuth refresh-token 7-day expiry on demo morning** (plan.md Risk 6, ws-11 §Autonomy). Testing-mode tokens expire 7 days after consent. If demo prep is complete 8 days before the demo, the `slow` Google tests and the actual demo both fail. **Mitigation (in-plan):** ws-11's demo-morning re-consent ritual. **Suggested strengthening:** Test infra plan should add a `pytest-mark` that deliberately fails `test_sheets_real_slow.py` if the stored refresh token is older than 5 days — forcing re-consent on day 6 rather than demo morning.

4. **Playwright flakiness in WS-15 acceptance + WS-07 300ms latency assertion on shared CI** — WS-07's `test_partial_transcript_within_300ms` has a tight wall-clock bound; WS-15's CP1 `pc.getStats()` packet-flow assertions assume UDP works on the runner. Both will flake on Apple Silicon runners with Docker overhead. **Mitigation (in-plan):** `SLOW_CI=1` tolerance adjustment. **Suggested strengthening:** Run WS-15 acceptance tests with Playwright retry count ≥ 2; tag WS-07 latency assertion as a separate `perf`-marker that is not a merge gate.

5. **Dual-Gemma OOM on iPhone 13 (R-26 / WS-08 day-1 benchmark) with no fallback pre-wired** — plan.md Risk 1 + WS-08 §Autonomy. If day-1 benchmark shows OOM/thermal throttling, the commit-review path has to pivot to time-slice fallback. Integration test I-4 covers the fallback, but the *pivot decision* itself has no scheduled gate. **Mitigation (in-plan):** CI flag `CACTUS_DUAL_RESIDENT=false` toggles the whole suite. **Suggested strengthening:** Make the day-1 benchmark script emit a machine-readable pass/fail + memory-headroom number, committed as a test artifact, so the `CACTUS_DUAL_RESIDENT` default flips automatically based on the recorded benchmark output.

Secondary risks (not in top 5 but worth flagging):
- `libcactus.dylib` build failures if dev machines differ (WS-07 gating via `CACTUS_DYLIB_PRESENT=1` covers this, but demo machine is single-point-of-failure).
- VCR cassette staleness when prompts change (see D-5).
- Maestro / Playwright audio-quality assertions if fake-media flags change across Chromium versions (WS-15 pinned Playwright `1.48.2` — compliant).

## Defects summary

Concrete defects for the synthesis lead to address, ranked by severity:

1. **D-1 [contract symmetry, high]** WS-08's `commit_review_fixtures.json` lacks a named consumer-side test in WS-10/11/12's plans. *Fix:* add a consumer-parse test in WS-10's `integration/local-tools.test.ts` that loads the fixture and feeds `expected_envelope.payload` through the `ToolExecutor`, asserting a valid `ToolResultPayload` result. Optionally mirror in WS-11 and WS-12.

2. **D-2 [coverage, medium]** R-22 integration test (WS-12 §Integration #1) skips if `iriai-build-v2` checkout is absent. CI that never enters the `slow` tier can merge R-22-breaking changes. *Fix:* make `~/src/iriai/iriai-build-v2/src` presence a checkout invariant in CI (git submodule or vendored) so the skip path is reserved for demo-only edge cases; fail-closed in default CI.

3. **D-3 [autonomy coverage, medium]** R-26 dual-Gemma iPhone benchmark + WS-11 demo-morning OAuth re-consent + WS-14 physical-iPhone smoke + WS-06 A-2 mic smoke are *correctly* marked manual, but live only in prose across multiple files. *Fix:* consolidate into a single `DEMO_DAY_CHECKLIST.md` (or test-plan-design-infra.md §Demo-morning ritual) with named owners, pass criteria, and a "run this command" line per item. Infra test plan already has this section — just needs to cross-reference each WS plan's manual items concretely.

4. **D-4 [contract symmetry, medium]** WS-13's consumer test for WS-10's `localToolManifest` asserts tool-name set but not the per-entry WS-10-owned manifest shape. *Fix:* WS-13 should import (via `scripts/export-local-manifest.ts` bridge OR a TS subprocess) WS-10's manifest and Zod-parse each entry against `ToolMetadataEntrySchema` from `@cactus/api-types`.

5. **D-5 [LLM determinism, medium]** No workstream enforces "if the prompt template changes, the recorded fixture MUST be regenerated." *Fix:* WS-05, WS-06, WS-08, WS-12 fixture headers should carry a `prompt_sha256` field. Contract tests recompute the current prompt template's SHA; mismatch forces re-record + human review in the same PR.

6. **D-6 [flakiness, medium]** WS-07 `test_partial_transcript_within_300ms` is a wall-clock latency assertion that will flake on shared CI. *Fix:* mark as `perf` not `regression`; run in a separate budget-tracker job; tighten tolerance ladder (`SLOW_CI=1` → 600ms; `PERF_CI=1` → 300ms).

7. **D-7 [coverage, low]** WS-06's replay-miss path throws a clear error but no negative test asserts the message. *Fix:* add a unit test that sends an un-recorded prompt and asserts the "no replay entry for this request; re-capture needed" error message surfaces verbatim.

8. **D-8 [fixture coordination, low]** Salmon fixtures regenerated across WS-06 / WS-09 / WS-14 / WS-15 / WS-16 via separate scripts. *Fix:* infra test plan's `make fixtures-record` should be the sanctioned single path; each workstream's docs should cross-reference it instead of documenting per-lane regeneration commands.

9. **D-9 [R-22, low]** WS-12 §Integration #3 asserts "log captures a message containing `agent.claude`" — brittle to logging format changes. *Fix:* emit a structured log event (JSON) or an OpenTelemetry span at resolver time so tests assert on a typed value rather than a string substring.

Overall assessment: the test plan is **comprehensive on coverage** (every non-R-03 R-ID is tested), **autonomy-compliant** (no "speak into mic" or "listen by ear" regressions), and **LLM-determinism-sound** (recorded-replay primary, tolerant-only for live smokes). The defects above are tightening rather than structural — 5–8 hours of synthesis-lead work to address.
