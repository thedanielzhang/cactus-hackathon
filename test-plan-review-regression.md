# Test plan review — Regression usability

Reviewer: REVIEWER 2 (regression usability). Scope: the infra plan plus all 17 per-workstream designs (WS-00 … WS-16).

## Runtime budget analysis

Infra file claims `make test-regression` completes in ~4:45 on a dev laptop. Summed per-workstream budgets tell a different story.

### Per-workstream declared / inferred runtimes

| WS | Declared/inferred budget | Notes |
|---|---|---|
| WS-00 | "<3s total" for round-trip suite; I-2 "~2s ceiling" | Optimistic only if `tsx` subprocess is warm; first-run is slower. |
| WS-01 | "<60s on dev laptop, <3min in CI" | Dev-laptop target already burns 1/5 of the total budget. |
| WS-02 | Acceptance "<10s"; I-1.4 runs 10 concurrent calls / 20 peers ~5s | Reasonable. |
| WS-03 | Node integration <15s (flagged "move to slow if >30s"); Playwright acceptance ~45s | Acceptance alone consumes 1/6 of the 5-min budget. **Flagged — see below.** |
| WS-04 | Acceptance "<5s" | Reasonable. |
| WS-05 | I-1 uses real salmon.jsonl replay + LLM cassette; unstated total | Likely 10–30s with VCR cassette. Should be declared. |
| WS-06 | Unstated; heuristic primary path is fast, but integration I-5 replays FunctionGemma fixtures | Integration I-1..I-4 plausibly 5–15s; no budget declared. **Flagged — see below.** |
| WS-07 | "~3s" for /infer/llm under stub; `test_partial_within_300ms`; full WS-07 suite unstated | With stub engines: 10–20s plausible. With real dylib (even marked `device`): 60+s. **Flagged — see below.** |
| WS-08 | Unstated; fixture-replay harness; all tests node | Plausibly 5–10s. |
| WS-09 | Unstated; acceptance replays ~20-event jsonl in-process | Plausibly <5s. |
| WS-10 | Unstated; pure logic + `fake-indexeddb` | Plausibly <5s. |
| WS-11 | Unstated; `responses`-mocked Google; SQLite `:memory:` | Plausibly 5–10s. |
| WS-12 | "<2s for the full WS-12 suite target" (stated) | Reasonable. |
| WS-13 | "<10s on a dev laptop" (stated); includes cross-language subprocess | Includes a `pnpm vitest --run` subprocess — non-trivial tax. |
| WS-14 | "<15s total" (stated) for RNTL + typecheck | Reasonable. |
| WS-15 | Unit+contract unstated; integration+acceptance via Playwright; "~2 min/CP" for acceptance | **3 CP Playwright specs × ~120s = 6 min** on its own. **Flagged — blows the budget.** |
| WS-16 | Unit "<5s"; integration + Playwright e2e declared but unstated | Playwright + next build + Storybook test-runner. Plausibly 60–120s. |

### Total estimate vs. 4:45 claim

Infra file breakdown:
- `test-py`: ~60s (pytest -n auto across 9 Python lanes)
- `test-ts`: ~90s (vitest + jest across TS lanes)
- `test-desktop-e2e`: ~45s (3 Playwright specs)
- `test-mobile-maestro`: ~90s (3 Maestro YAMLs on iOS Simulator)

**Contradictions with per-WS designs:**

1. **WS-15 acceptance says "~2 min/CP" but infra allots 45s total for all 3 CP Playwright specs.** Either the per-CP number is wrong or the infra total is wrong. At 2 min × 3 CPs = 6 minutes just for WS-15 acceptance. The infra `--reporter=line` run is not going to compress this to 45s. **Budget-breaking defect.**

2. **WS-03 integration with `@roamhq/wrtc` two-peer loopback** runs real Opus + ICE on localhost with 1s of audio + 500ms drain = ~15s per test; WS-03 integration has three tests (two-peer-loopback, hangup, early-ice). **Minimum 30s of Node integration** that infra doesn't explicitly account for in `test-ts`. Combined with WS-03's Playwright acceptance (~45s for the 30-second audio test — `test_partial_within_300ms` plus the fixed 30s capture window plus startup is more like 60–90s), WS-03 alone is 60–120s.

3. **WS-07 `test_partial_within_300ms` + `test_full_wav_produces_expected_confirmed_transcript`** — even with stub engines, streaming a salmon WAV through a WebSocket chunk-by-chunk at 500ms frame cadence and then the stub's 30ms-per-chunk delay is ~2–5s for the salmon WAV's ~20s of audio (chunks sent as fast as the client can, so the bottleneck is the stub's simulated latency, not wall-clock audio length — still ~1s). Not budget-breaking individually, but per-test timeouts of `timeout=0.35s` × N chunks add up.

4. **WS-08 Cactus unit tests** — the plan says fixture-replay (`MockCactusLM`) for Unit/Contract/Integration, and I-5 is device-gated and excluded from CI. So the default regression is fast (~5–10s). **Not over-budget**, as long as the `CACTUS_DUAL_RESIDENT` parametrization doesn't explode the matrix.

5. **WS-06 integration I-5 "FunctionGemma-replay integration"** — replay fixture lookup is O(1); this adds <1s. But the WAV streaming harness (I-1 through I-5) is a real 20s WAV replayed in chunks; even with fast-forwarded timing, pipeline debouncing and `ts_ended` waits add up. Plausibly 10–20s.

6. **Mobile jest suite is not `-n auto` by default** — jest-expo preset's native-module mocks historically preclude parallel workers unless explicitly configured. Infra file doesn't mention this. If jest runs single-threaded, mobile tests (WS-06, WS-08, WS-10, WS-13, WS-14) serialize, pushing `test-ts` past 90s.

### Recalculated realistic total

| Stage | Realistic | Infra claim |
|---|---|---|
| `test-py` | 90–120s (WS-01 alone claims <3min CI) | 60s |
| `test-ts` | 120–180s (WS-15 unit+contract + mobile serial) | 90s |
| `test-desktop-e2e` | 180–360s (WS-15's own "~2 min/CP" × 3) | 45s |
| `test-mobile-maestro` | 90s (simulator boot included?) | 90s |
| **Total** | **8–12 minutes** | **4:45** |

**The 4:45 claim is not defensible against the WS designs as written.** Either the infra budget is wrong or several WS designs are budget-violating. Most likely: Playwright acceptance must be split out or dramatically trimmed, and jest-expo must be configured for parallelism.

### Over-budget workstreams (flagged)

- **WS-15** — "~2 min/CP" is a 6-min line item all by itself. Must either (a) move acceptance to `test-slow`, (b) strip 30s sustained-audio assertion from CP1, or (c) run the 3 CPs in parallel Playwright workers (only saves ~2x on single simulator/browser).
- **WS-03** — 30s audio test (explicit "Sleep 30s; re-check `packetsSent` increased monotonically") is a hard wall clock. Either trim to 5s or move to slow.
- **WS-06** — integration fixture replay via WAV chunks is not budgeted. Declare it explicitly.
- **WS-07** — WebSocket streaming integration not budgeted; `test_partial_within_300ms` assertion has a real 300ms upper bound which means a real 300ms wall-clock wait per frame worst case.
- **WS-01** — "<3min in CI" self-declaration is already 2/3 of the total budget. The concurrent-append + acceptance restart-persistence test is the cost driver.

---

## Regression coupling spot-checks

### Pair A: WS-00 → WS-09

**Scenario:** WS-00 adds a field to `ToolStagedPayload` (e.g., `priority: int`).

**Trace:**
1. WS-00's `packages/api-types/src/events.ts` Zod schema is updated. WS-00's own round-trip test (`test_payloads_tool_staged`) regenerates `packages/api-types/fixtures/events.json` via `--emit-fixtures`. **Caught at WS-00 authoring time.**
2. WS-09 unit+integration+acceptance tests replay `server/tests/fixtures/salmon.jsonl` through the dispatcher. WS-09's C4 explicitly runs `events.json` through `Dispatcher.apply`. If Zod is configured `.strict()` (which WS-00 plan U-14 `test_no_extra_fields_allowed` confirms — `.strict()` on Zod, `extra="forbid"` on Pydantic), any fixture **missing** the new field fails parse. If the new field is **optional** with a default, the fixture might pass silently. **Gap:** when a new optional field is added, WS-09 tests may continue to pass without exercising the new field, because no consumer asserts it.
3. The dispatcher's `DispatcherState.staged` is typed as `ToolStagedPayload[]`. If `priority` is a new required field on the type, `tsc --noEmit` in WS-09 will fail against the updated `@cactus/api-types` import. **Caught at compile time.**
4. WS-09's `ws09-salmon-state.json` fixture (and the acceptance snapshot `salmon.expected.json`) is hand-generated. If it's not regenerated alongside the WS-00 change, the snapshot comparison fails. **Caught at runtime, but only if WS-09's acceptance test is run.**

**Verdict: STRONG for required field additions + renames. WEAK for optional field additions** — an optional field on `ToolStagedPayload` can be added, WS-00's own tests pass, and WS-09's tests continue to pass (because Zod `.strict()` rejects *unknown* fields but accepts *missing optional* fields). No consumer explicitly asserts the new optional field is propagated. If WS-09 silently drops the field, this goes undetected in the current suite.

**Defect D1 (minor):** add a consumer-side test in WS-09 that snapshots `DispatcherState.staged[*]` **including all optional fields** from WS-00's schema, so additions bubble up.

### Pair B: WS-09 → WS-14

**Scenario:** WS-09 renames `DispatcherState.staged` → `DispatcherState.stagedTools`.

**Trace:**
1. WS-09's own C1 type-test uses `expectTypeOf<DispatcherState>().toEqualTypeOf<{staged: ToolStagedPayload[], ...}>()`. The rename makes this test file's own assertion stale; WS-09 author must update it, revealing the change.
2. WS-14 imports `DispatcherState` via `@cactus/dispatcher`. WS-14's `test_consumes_DispatcherState_type` uses `expectTypeOf<DispatcherState["staged"]>`. **tsc --noEmit fails immediately — compile-time break.** (Very loud.)
3. WS-14 integration tests I-2, I-3 construct `createMockDispatcher(state)` where `state` includes a `staged:` field. Passing the old shape to the new mock builder either:
   - Is rejected by the mock's type signature (if mock is strict) → compile error.
   - Is accepted silently and `DispatcherState.stagedTools` stays `undefined` at runtime → **silent failure in the renderer**, panel shows 0 staged cards, integration assertion `test_panel_renders_staged_card_muted` fails at runtime when it can't find the `testID="staged-card"`.
4. WS-14's unit tests that pass state directly to components also fail at compile time.
5. WS-15 mirror: C-4, U-5, U-6 all have `expectTypeOf` assertions that break at compile.
6. Fixture file `ws09-salmon-state.json` (owned by WS-09, consumed by WS-14/15) still contains `staged: [...]`; WS-09's acceptance regenerates it with `stagedTools`; diff visible in PR.

**Verdict: STRONG.** Both compile-time (typecheck) and runtime (integration) fail loudly. Multiple independent detection sites. This is the pair that works best.

**No defect.**

### Pair C: WS-07 → WS-15

**Scenario:** WS-07 changes the `/infer/stt/ws` first-frame schema from `{sample_rate}` to `{sampleRate}`.

**Trace:**
1. WS-00 owns the shared Zod schema `InferSttOpenFrame` at `packages/api-types/src/infer.ts`. WS-07 must coordinate with WS-00 to update this — if they do, WS-00's round-trip test flags the change (fixture regenerated).
2. WS-07's own contract test C1 `test_ws_first_frame_schema` uses the Pydantic model and asserts against `{"sample_rate":16000}` string literals. Would fail if WS-07 renames Pydantic field but forgets the test. **Caught loudly if WS-07 tests run.**
3. **Gap:** WS-07's contract-check bash script `scripts/check-ws00-drift.sh` regenerates Pydantic from Zod. This is a good forcing function, but only runs when someone touches the schema file. A field rename in `packages/api-types/src/infer.ts` followed by a manual rename in `cloud_server/inference/schemas.py` (without running the script) would pass both sides' tests independently but break the **wire** shape.
4. WS-15's C-1 `test_ws_first_frame_schema` uses Zod-parsed `InferSttOpenFrame` and constructs the outbound frame. If WS-00 updated the Zod schema, WS-15's test sends `{sampleRate:16000}` — good. But WS-15's C-1 is a **consumer-side** test: it validates its own client-constructed frame against the schema. It does NOT cross-check against what WS-07's server actually accepts.
5. **Critical seam:** WS-15 integration I-2 uses a **stub STT server** (`cloud_server/inference/stub.py`) — not the real WS-07 server. The stub is declared in WS-07's plan as a day-1 deliverable under `cloud_server/inference/stub.py`, keyed by the WS-00 schema. If the stub follows the schema update but WS-07's real handler doesn't, **integration tests pass against the stub and the real server silently rejects the new frame.** This is the exact failure mode the "stub-vs-production drift" risk flagged in WS-02.
6. WS-15 acceptance A-CP2 runs against "the WS-07 inference-proxy stub" — still not the real server.
7. WS-07's own integration test `test_finalization_writes_real_utterance_row` exercises the real server end-to-end. If WS-07's real handler uses the old field, this test fails. So there IS a catch point — but it's inside WS-07, not in the WS-15 → WS-07 coupling.
8. **The cross-workstream CI gate** (`.github/workflows/schema-contract.yml` per WS-07 plan) explicitly runs "WS-15's consumer spec against the WS-07 fixture" — this is where the real catch happens, IF the workflow is wired and the "WS-07 fixture" is the actual server output, not the stub's output.

**Verdict: STRONG if the cross-workstream CI gate runs and the fixture represents the real WS-07 server output. SILENT/WEAK if WS-15 only ever runs against `cloud_server/inference/stub.py`.**

**Defect D2 (major):** WS-15 acceptance tests use the stub, not the real WS-07 server. The stub-vs-production drift is a silent failure mode. Two mitigations:
- (a) Add to WS-07 a contract test that runs the stub's `open_request` fixture through the **real** handler and asserts it accepts. (Currently, stub contract is tested against itself.)
- (b) Promote one WS-15 CP2 acceptance spec to run against `uvicorn`-served real handler (not the stub) as a `slow`-marked backstop.

Additionally: **defect D3 (medium):** `scripts/check-ws00-drift.sh` described in WS-07 is not cross-referenced in the infra plan's CI pipeline. If it's not actually run on every PR, the "WS-00 Zod ↔ WS-07 Pydantic" parity guard isn't real.

### Additional spot checks

**Pair D: WS-13 → WS-06 (merged-view shape).** WS-13 changes `GET /users/:id/tools` response to rename `description` → `trigger_description`. WS-06's agent pipeline consumes this for prompt building. WS-13's C7 TS compile-time assertion catches Zod schema changes. WS-06's I-3 integration (via the subprocess CLI at `apps/mobile/scripts/produce_staged_cli.ts`) parses the response; if it expects `description`, it fails. **Verdict: STRONG.** However, WS-13's own U1 pins "every entry has keys exactly `{name,kind,description,args_schema,enabled}`" — a rename here would cause WS-13's own tests to regenerate the assertion, then a coordinated fixture regeneration cascades. Good.

**Pair E: WS-01 → WS-16 (projection shape).** WS-01 drops `seq` from `tool_timeline`. WS-16's `partsSorter.test.ts` sorts by `(ts, seq)`; runtime failure on `undefined.seq`. `callDetail.contract.test.ts` asserts `parts.every(p => typeof p.seq === "number")`. **Verdict: STRONG.**

---

## Implementation agent workflow review

The infra file's "Implementation agent workflow" section is mostly literal, but has a few ambiguities that require judgment.

### Ambiguities found

1. **Step 2 (contract-change workflow): "Notify the owners of every dependent workstream."** How does an agent "notify"? Is this a file edit, a comment on a ticket, a PR comment? In an autonomous agent context, this step is a no-op unless operationalized. **Suggested rewrite:** "Add the dependent workstream IDs to the PR description under a `## Dependent workstreams` heading; CI will post these as PR check summaries." Or drop this step entirely — the CI "failing consumer tests block the PR" mechanism already accomplishes the goal.

2. **Step 3 (feature-add workflow): "For agent-LLM features: record the new fixture via `make fixtures-record`; review the diff on the JSON files as part of the PR."** "Review the diff" is a human-judgment step; an agent can't literally "review" a fixture diff for correctness. **Suggested rewrite:** "Run `make fixtures-record`; commit the fixture changes with a message documenting the scenarios covered. Include at least one round-trip integration test that asserts each new fixture produces the expected staged/committed/discarded outcome."

3. **Step 4 (bug workflow): "Name the test after the bug's symptom (e.g., `test_staging_id_collides_when_args_key_order_differs`), not the fix."** Clear enough, but "symptom vs fix" requires judgment for ambiguous bugs. **Acceptable as written.**

4. **Step 5 ("There is no CI gate at hackathon scale — the agent is the gate").** This is a philosophical guideline, not a literal instruction. An agent reading this might not know what "being the gate" entails. **Suggested rewrite:** "Before opening a PR, run `make test-regression`. Do not open the PR until it exits 0." Literal and actionable.

5. **Step 6 ("When the shared `fixtures/events/salmon.jsonl` or `fixtures/audio/salmon_script.wav` changes: re-run `make fixtures-record` end-to-end").** Cross-reference clarity problem: WS-06 plan says the owner of `salmon.jsonl` is WS-06, and it's regenerated by `scripts/regen-salmon-fixtures.ts`. WS-15 plan says regeneration is at `scripts/regen-salmon-fixtures.sh`. Infra says `make fixtures-record`. **Three different paths.** **Suggested rewrite:** pick one canonical regen command in the infra file, and delete the other two. Likely: `make fixtures-record` is the umbrella; it calls the subproject scripts.

### Overall verdict on the workflow

The workflow is ~80% literal and ~20% judgment-requiring. The judgment-requiring parts are defensibly minor for a hackathon — an agent can make reasonable calls on most of them. But they should be tightened before the workflow is used as a literal runbook.

### Missing from the workflow

- **Failure-triage instructions.** If `make test-regression` fails, what does the agent do? There's no "if X, then Y" decision tree. Suggested addition: "On failure, run `make test-ws-<XX>` for each failing test's workstream to localize; post the output in the PR description."
- **Fixture-freshness check.** No literal step says "check that fixtures haven't drifted from schemas" — the `no-inline-events.sh` grep is mentioned but not invoked by the workflow. Should be: "Run `scripts/no-inline-events.sh` before declaring done."

---

## Flaky test patterns

### Timing-dependent tests

- **WS-07 `test_partial_within_300ms`** (infra / autonomy notes) — asserts `elapsed_ms < 300` with `SLOW_CI=1` bumping to 450ms. This is a real wall-clock assertion against a streaming WebSocket response. On a loaded CI machine (or a laptop with `make -j16`), this will flake. **Concern:** false negatives under load. **Fix:** make the assertion a p95 over 10 invocations, or move to `slow`; keep a shape-only assertion in the default lane.
- **WS-03 `test_partial_transcript_within_300ms`** (if mirrored) — same concern.
- **WS-03 two-peer-loopback** — "Wait for ICE `connected` on both sides (timeout 10s)". 10s is generous, but the loopback test is over `@roamhq/wrtc` which uses real UDP on localhost. On a restrictive CI sandbox (some Docker configurations block localhost UDP), this will hang to timeout and fail. **Fix:** explicit UDP-availability precheck in `beforeAll`; skip the test with a visible message, don't hang.
- **WS-05 U-3 Debounce window** — uses `asyncio.sleep(0.05)` between events. Flaky under load (0.05s ≠ actual event loop delay under contention). **Fix:** use fake-time (`freezegun` or `asyncio` virtual time) instead of real sleeps.
- **WS-01 `test_ws09_dispatcher_can_build_state_from_ws_stream`** — "subscriber receives it within 500ms". Flaky at CI load. **Fix:** use event-driven wait (await the event), not bounded real-time.
- **WS-02 I-3 three-peer rejection** — "concurrent" three connects race; "exactly 2 succeed". At very fast CI this could serialize and hide a bug; at very slow CI it could race and fail. **Fix:** use `asyncio.Barrier` to gate concurrency deterministically.
- **WS-11 `test_invoke_log_purchase_happy_path_mocked_google`** — mocks return in microseconds; test probably fine. But if any real Google call slips through (auth misconfig), the test goes to network and becomes flaky. The `pytest-socket` `--disable-socket --allow-unix-socket` guard mentioned in WS-11 autonomy is the right fix; must be enforced, not advisory.

### Real-network tests

- **WS-12 `@pytest.mark.slow` real-Claude acceptance** — correctly marked; not a default-regression concern. ✓
- **WS-11 `test_sheets_real_slow`** — correctly marked `slow`. ✓
- **WS-05 Integration `INTEGRATION_LIVE=1`** — correctly gated; default is cassette. ✓
- **Risk:** any test that calls `requests.get`/`httpx.AsyncClient` without `responses.activate` would slip to real network. WS-11 plan calls for a `pytest-socket` guard; this must be enabled repo-wide, not just in WS-11.

### LLM output without determinism controls

- **WS-05 integration I-1** — uses real analyzer call with `temperature=0, seed=42, max_tokens` bounded. Good. Tolerant label match against fuzzy whitelist. Good. Cassette-backed by default. ✓
- **WS-06 heuristic-primary path** — pure TS, deterministic. ✓
- **WS-07 `test_llm_temp0_force_tools_matches_recorded_function_calls`** — asserts `functionCalls[0].name` exactly. Claims determinism at `temp=0,topK=1,forceTools=true` on same weights. Moonshine and FunctionGemma are **not perfectly deterministic across dylib rebuilds** (acknowledged in WS-07 autonomy notes with `SequenceMatcher.ratio() > 0.92` tolerance for transcripts). The `functionCalls[0].name` exact-match may flake across weight versions. **Flagged** — mitigate by making the assertion tolerant (arg structure, not exact rationale) — which WS-07 already does for `rationale` but NOT for `name`. Acceptable given scope-limited weight pinning.
- **WS-08 I-5 on-device critic test** — `RUN_DEVICE_TESTS=true`, tolerant assertions only. ✓ Default regression is fixture-replay.
- **WS-12 default regression** — FakeClaudeAgentRuntime; deterministic. ✓

### Floating-point exact comparison

- **WS-03 FFT bin check** — "FFT peak bin is within ±1 bin" — tolerant, good. ✓
- **WS-03 cross-correlation ≥0.85** / ≥0.80 — tolerant, good. ✓
- **WS-07 `SequenceMatcher.ratio() > 0.92`** — tolerant. ✓
- No floating-point-exact issues flagged. The designs are notably careful here.

### Flaky pattern summary

| File:test_name | Concern | Fix |
|---|---|---|
| `cloud_server/tests/test_stt_ws.py::test_partial_within_300ms` | 300ms real-clock bound | Convert to p95 over N samples or move to `slow` |
| `packages/rtc/test/integration/two-peer-loopback.test.ts` | 10s ICE timeout; UDP may be blocked in sandbox | Prep-check UDP availability; skip loudly |
| `cloud_server/tests/unit/test_topic_projection.py::U-3` | `asyncio.sleep(0.05)` real-time dependence | Use fake-time |
| `cloud_server/tests/contract/test_ws_events_stream.py::test_ws09_dispatcher_can_build_state_from_ws_stream` | "within 500ms" | Await event, not bounded real time |
| `cloud_server/tests/integration/test_infer_integration.py::test_llm_temp0_force_tools_matches_recorded_function_calls` | Exact `functionCalls[0].name` across weight rebuilds | Assert structural shape, not exact name |
| `cloud_server/tests/integration/test_signaling_eventlog_integration.py::test_three_peer_rejection` (I-3) | Concurrency race | `asyncio.Barrier` for deterministic timing |

---

## Demo script (CP1/CP2/CP3) coverage

Per the infra file "Demo-morning ritual" and the `acceptance` pytest marker, CP gates are:

1. WS-14 per-CP acceptance specs (iOS RNTL).
2. WS-15 per-CP acceptance specs (desktop Playwright).
3. Maestro per-CP YAML flows (infra `test-mobile-maestro`).
4. Playwright per-CP specs (infra `test-desktop-e2e`).

**Each CP is covered at multiple layers.** CP1 has WS-14 CP1 + WS-15 CP1 + Maestro CP1 + Playwright CP1 = 4 distinct acceptance surfaces. CP2 similar. CP3 similar.

### Is there an end-to-end CP smoke tying multiple workstreams together?

**Partially.** The per-CP tests each exercise "most of the stack for their slice":

- WS-14 CP2/CP3 uses `createMockDispatcher` (WS-09 mock). Real dispatcher logic is only exercised in WS-09's own acceptance, not WS-14's.
- WS-15 CP2/CP3 uses stub STT server, stub `/infer/llm`, stub tool invoker, stub event stream. The full integration (real WS-01 + real WS-07 + real WS-15 + real WS-09 + real WS-11) is **not covered by any single test**.
- Playwright `e2e/cp2.spec.ts` + `e2e/cp3.spec.ts` from the infra file uses salmon WAV against `/infer/stt/ws` stub replaying recorded fixtures. Still stubbed.

**The only "real end-to-end" path is the day-8 demo-morning ritual**, which is a manual smoke. There is no autonomous test that exercises:
- WS-03 WebRTC (real browser-to-browser) →
- WS-07 real STT (real Cactus) →
- WS-05 real topic projection (real analyzer) →
- WS-09 real dispatcher →
- WS-08 real commit-review →
- WS-11/12 real cloud tools →
- WS-01 real event log →
- all at once.

### Is the demo script (plan.md) runnable as a test?

**No.** plan.md's `Demo dry-run checklist` has narrative steps like "On a physical iPhone", "with the presenter-override keyboard shortcut", "visible in Google Calendar". These are human-observation steps. They are NOT codified as a pytest acceptance file. WS-14's A-2 (manual smoke), WS-06's A-2 (manual smoke), and the WS-11 Tier 2 `slow` tests are the closest — but they're manual or opt-in.

### Defects

**Defect D4 (medium):** no autonomous end-to-end CP smoke that exercises the full multi-workstream stack. Per-CP tests are each scoped to 1–2 workstreams' real code + N stubs. The stub-vs-production drift is real (see Pair C above). Suggested mitigation: add one `slow`-marked CP smoke per checkpoint that runs all real services locally (spawn uvicorn with real WS-01/02/04/07/11/12, plus real WS-15 desktop browser via Playwright). Budget separately; don't count toward 5-min regression.

**Defect D5 (minor):** plan.md's Demo dry-run checklist is not in `cloud_server/tests/acceptance/` as a pytest-marked scenario. It exists only as documentation. Suggested: author `test_plan_demo_dryrun.py` with `pytest.mark.acceptance and cp1`, `cp2`, `cp3` that literally replays the checklist steps (via the stubs, not real demo day). This makes the plan.md checklist a CI-verifiable artifact.

---

## Regression speed suggestions

Concrete moves to bring the realistic 8–12 min run back under 5 min:

### Priority 1 — move to `slow`

- **WS-15 CP1 30s sustained-audio assertion.** Cut to 5s or make it a `slow` spec. The assertion `packetsSent > 0` already covers correctness; "sustained for 30s" is a demo concern, not a regression one. **Saves ~90s.**
- **WS-03 integration `two-peer-loopback.test.ts` with 1s audio + 500ms drain.** Cut to 200ms audio + cross-correlation still works. **Saves ~10s.** Or mark `slow` if `@roamhq/wrtc` setup is the real cost.
- **WS-11 full OAuth refresh round-trip happy path** — keep in default; but the `test_callback_*` integration tests that spin up real FastAPI app can be consolidated. **Minor saves.**
- **WS-01 acceptance restart-persistence** — involves uvicorn subprocess + SIGKILL + fresh uvicorn. This is 5–10s on a laptop. Defensible to keep, but consider moving to a `slow` nightly if budget is tight.

### Priority 2 — parallel execution

- **`pytest-xdist -n auto`** is set for the Python lane. Confirmed. ✓
- **`vitest` is parallel by default** across test files. ✓
- **`jest-expo` (mobile) needs explicit parallelism config.** Add `maxWorkers: '50%'` to `apps/mobile/jest.config.js`. **Saves ~30–60s** on mobile suite.
- **Playwright `fullyParallel: true`** mentioned in infra. Confirmed. ✓ But `test-mobile-maestro` runs 3 YAMLs on a single iOS Simulator — **unparallelizable on single simulator**. Infra file acknowledges this as the tallest pole.
- **Run `test-py` and `test-ts` in parallel at Makefile level.** The infra's `test-regression: test-py test-ts test-desktop-e2e test-mobile-maestro` is sequential. Add `make -j4` or GNU parallel. **Saves ~60–90s** if Python and TS can actually run concurrently (they don't share state).

### Priority 3 — slack in the budget

- **WS-00 I-2 TS subprocess** — 2s ceiling via `tsx`. Warm the `tsx` cache in a `beforeAll`. Can save ~1s per test.
- **WS-01 SQLite `:memory:` everywhere in unit** — already the case. ✓
- **WS-13 cross-language subprocess for I-3 / acceptance** — the `pnpm vitest --run` subprocess is ~300ms. If there are 10 tests that do this, batch them into one subprocess call. **Saves ~2s.**
- **WS-12 FastAPI TestClient + httpx.AsyncClient ASGITransport** — no network. Already optimized. ✓

### Priority 4 — test consolidation

- **WS-05 contract tests** have overlap between C-1 / C-3 / C-4. Could be consolidated into a single parametrized test. Minor.
- **WS-06 U-3 has 8 subcases**; each constructs a transcript and calls heuristic. Could be table-driven in one test. Minor.

### Estimated savings

Moving WS-15 30s audio test to `slow` alone saves ~90s. Adding jest parallelism saves ~30s. Running `test-py` + `test-ts` parallel at Makefile level saves ~60s. **Total: ~3 min saved**, bringing realistic run to ~5–8 min — still over budget, but closer.

---

## Defects summary

Numbered for the synthesis lead.

1. **D-BUDGET (critical):** The 4:45 `make test-regression` claim is not defensible. WS-15 acceptance alone is ~6 minutes by its own self-declaration ("~2 min/CP"). Realistic total is 8–12 minutes. Either cut WS-15 acceptance (move to `slow`), or bump the claim to 8 minutes, or parallelize aggressively. Priority 1 from Speed Suggestions addresses this.

2. **D-WS15-BUDGET (critical, subset of D-BUDGET):** WS-15's 30s sustained-audio assertion in A-CP1 is a hard 30s wall clock. Trim to 5s (correctness bar is `packetsSent > 0`, not duration) or move to `slow`.

3. **D-WS07-WS15-DRIFT (major):** WS-15 acceptance runs against `cloud_server/inference/stub.py`, not the real WS-07 handler. A field rename in WS-07's real handler that the stub doesn't mirror would not be caught. Mitigation options: (a) add a WS-07 test that parses the stub's fixtures through the real handler; (b) promote at least one WS-15 CP2 acceptance to use a real uvicorn-served WS-07 as a `slow` backstop.

4. **D-OPT-FIELD (minor, Pair A coupling gap):** Optional field additions to WS-00 `ToolStagedPayload` are not detected by WS-09 consumer tests because Zod `.strict()` rejects unknown but accepts missing. Add a WS-09 test that snapshots the full field set (including optional) so additions bubble up.

5. **D-REGEN-DIVERGENCE (minor):** Three different commands claim to regenerate salmon fixtures: `make fixtures-record` (infra), `scripts/regen-salmon-fixtures.ts` (WS-06), `scripts/regen-salmon-fixtures.sh` (WS-15). Consolidate to one canonical command.

6. **D-CP-E2E (medium):** No autonomous end-to-end CP smoke exercises all real services at once. Per-CP tests are each stub-heavy. Add one `slow`-marked CP smoke per checkpoint that runs real WS-01/02/04/07/11 + real WS-15 browser (no stubs).

7. **D-DEMO-SCRIPT (minor):** plan.md's Demo dry-run checklist is documentation only, not CI-verifiable. Author `test_plan_demo_dryrun.py` with `acceptance+cpN` markers that literally runs the checklist via stubs.

8. **D-FLAKY-300MS (minor):** `test_partial_within_300ms` in WS-07 (and WS-03 mirrors) is real-clock-bounded. Convert to p95 over N invocations or move to `slow`.

9. **D-FLAKY-SLEEPS (minor):** `asyncio.sleep(0.05)` in WS-05 unit U-3, and `within 500ms` bound in WS-01 ws-subscriber tests, are real-time dependent. Use fake-time or event-driven waits.

10. **D-FLAKY-WEIGHTS (minor):** WS-07 `test_llm_temp0_force_tools_matches_recorded_function_calls` asserts `functionCalls[0].name` exactly across dylib rebuilds. FunctionGemma at `temp=0` is only deterministic on the same weights; any weight update silently invalidates the test's exact-match. Use structural shape check, not exact name.

11. **D-JEST-PARALLEL (minor):** Infra file claims `test-ts` budget of ~90s but doesn't mention jest-expo parallelism configuration. Default jest-expo runs single-worker on RN mocks. Add `maxWorkers: '50%'` to `apps/mobile/jest.config.js`.

12. **D-MAKEFILE-SEQUENTIAL (minor):** `make test-regression: test-py test-ts test-desktop-e2e test-mobile-maestro` runs sequentially. Add `make -j4` or equivalent to parallelize the lanes. Saves ~60–90s.

13. **D-WORKFLOW-JUDGMENT (minor):** The "Implementation agent workflow" has ~5 steps requiring human judgment (notify, review, be the gate). Tighten to literal commands per section "Implementation agent workflow review" above.

14. **D-CI-GATE-MISSING (medium):** WS-07 plan references `scripts/check-ws00-drift.sh` that regenerates Pydantic from Zod and diffs. This is not referenced in the infra file's CI pipeline. Add to the Makefile as a pre-`test-regression` step, or wire into `test-ws-07`.

15. **D-TOPIC-FIXTURE-ACCURACY (minor):** WS-05 I-1 asserts "≥3 `topic_changed` events at roughly expected positions." The "roughly" (±2 utterances) plus fuzzy label whitelist plus cassette-pinned LLM creates a test that's deterministic **today** but whose reference is a cassette recorded against a specific LLM version. Re-recording the cassette when the model drifts is documented but not automated; the agent must remember. Consider making cassette age a test fixture assertion.

