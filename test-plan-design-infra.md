# Test infrastructure

This document pins the cross-cutting test infrastructure for the cactus-hackathon monorepo (17 workstreams, ~8-day schedule, CP1/CP2/CP3 demo gates). Two non-negotiable constraints drive every choice below:

1. **Agent-autonomous:** every test is runnable by an implementation or verification agent without human interaction. No "speak into the mic," no "click consent." Audio inputs are WAV fixtures; LLM outputs are either replayed from recorded fixtures or deterministic (temperature=0, forceTools, heuristic-primary).
2. **Regression:** a single global command catches breakage across workstreams; per-workstream commands catch breakage within a lane. Full regression target: **<5 min** on a dev laptop.

---

## Test runners per platform

### Python (cloud server, iriai-compose tools)

**Recommend: `pytest` + `pytest-asyncio` + `pytest-cov`.**

Pinned versions (tracked in `cloud_server/pyproject.toml`'s `[project.optional-dependencies].test`):

```toml
pytest = "==8.3.3"
pytest-asyncio = "==0.24.0"
pytest-cov = "==5.0.0"
pytest-mock = "==3.14.0"
pytest-xdist = "==3.6.1"         # parallelism via `-n auto`
pytest-timeout = "==2.3.1"       # cap runaway tests
httpx = "==0.27.2"                # FastAPI TestClient via ASGITransport
respx = "==0.21.1"                # or use `responses`; see Google API section
freezegun = "==1.5.1"
syrupy = "==4.7.2"                # snapshot testing for projections / RCA drafts
```

**Why pytest over unittest:** fixtures + parametrize are load-bearing — WS-01 event-log persistence tests, WS-05 topic-projection tests, and WS-07 inference-proxy tests all parametrize over salmon / tuna-discard / on-call fixtures. `pytest-asyncio` is required because WS-01's `PersistentEventLog`, WS-05's `TopicProjectionWorker`, and WS-07's `/infer/stt/ws` are all `async def`.

**Why `-n auto` via `pytest-xdist`:** WS-01 SQLite tests, WS-04 REST tests, and WS-05 projection tests are independent; running them on 4 cores compresses the Python half of `make test-regression` from ~90s to ~30s. Requires `tmp_path_factory` for DB file isolation — already the default for SQLite test helpers.

**Marker strategy (configured in `cloud_server/pyproject.toml`):**

```toml
[tool.pytest.ini_options]
markers = [
  "slow: tests that take >5s (real Claude, real Gemma benchmark) — excluded from default run",
  "device: requires physical iPhone or Cactus dylib with GPU — excluded from CI",
  "network: touches real external APIs (Google Sheets, Claude API) — excluded from default",
  "integration: spans >1 workstream but still deterministic (fixture replay)",
  "acceptance: named CP1/CP2/CP3 demo-script tests",
]
asyncio_mode = "auto"
addopts = "--strict-markers --strict-config -ra --timeout=30"
```

- **Default run** (`pytest`): everything NOT marked `slow`, `device`, or `network`. This is what `make test-regression` invokes.
- **`slow`:** real dual-Gemma benchmark on-device, real `debug_oncall_issue` against live Claude, real Sheets append. Nightly only, via `make test-slow`.
- **`device`:** anything that needs `libcactus.dylib` built AND loaded with models on disk. Local dev can run; CI (if ever added) skips.
- **`network`:** real Google Sheets / Calendar / Tasks API, real Claude Agent SDK. `make test-slow` includes; `make test-regression` excludes.
- **`integration`:** spans multiple workstreams but is still reproducible (e.g. salmon.jsonl replay through WS-05 + WS-09). Included in `make test-regression`.
- **`acceptance`:** the three CP demo scripts. Included in `make test-regression`.

**Coverage target:** `pytest-cov` with `--cov=cloud_server --cov-fail-under=70`. Not a strict gate (hackathon), but reported in CI output so regressions are visible.

---

### TypeScript (dispatcher, desktop Next.js, iOS RN JS)

**Recommend: `vitest` for `packages/*` and `apps/desktop`; `jest` (with `jest-expo` preset) for `apps/mobile` only. Different runners, shared config is not forced.**

Justification:

- **`packages/dispatcher` is framework-free pure TS** (explicit WS-09 constraint: no React, no RN, no Next imports). Vitest is ~3–5× faster than Jest on pure TS, uses esbuild, and needs no babel config. This is the package with the heaviest test load (fixture-replay-through-dispatcher is the WS-09 acceptance signal AND is reused by WS-14/15 consumer tests).
- **`packages/api-types`** — same story. Zod round-trip tests, `makeStagingId` parity, REST DTO tests. Vitest.
- **`apps/desktop` (Next.js 15 App Router)** — vitest + `@testing-library/react` + `jsdom` for component tests; Playwright for end-to-end. Next.js 15 works with vitest via `vite-tsconfig-paths` — no SWC dance. This is the documented path on the Next.js side as of 2025.
- **`apps/mobile` (Expo SDK 55 + React Native)** — **Jest** via the `jest-expo` preset. RN's Metro transforms, Flipper globals, and `react-native-webrtc`'s native-module mocks are first-class in Jest's RN ecosystem and not in vitest. Fighting vitest into RN parity would eat a day we don't have. RTL (`@testing-library/react-native`) is the component layer.

Pinned versions:

```jsonc
// root package.json devDependencies (pnpm workspace)
{
  "vitest": "2.1.4",
  "@vitest/coverage-v8": "2.1.4",
  "@testing-library/react": "16.0.1",
  "@testing-library/jest-dom": "6.6.2",
  "jsdom": "25.0.1",
  "msw": "2.4.9",
  "zod": "3.23.8",
  "tsx": "4.19.1"
}
// apps/mobile/package.json devDependencies
{
  "jest": "29.7.0",
  "jest-expo": "~52.0.0",
  "@testing-library/react-native": "12.8.1",
  "@testing-library/jest-native": "5.4.3"
}
```

**tsconfig inheritance:**

- Root `tsconfig.base.json` holds `compilerOptions` (target ES2022, moduleResolution bundler, strict, paths for `@cactus/*`).
- Each workspace has a `tsconfig.json` that `extends: "../../tsconfig.base.json"` and only overrides `jsx`, `lib`, `types` as needed.
- Tests use `tsconfig.test.json` that extends the package tsconfig and adds `"types": ["vitest/globals", "@testing-library/jest-dom"]` (or `"jest", "@testing-library/jest-native"` for mobile).
- Vitest's `resolve.alias` and `test.environment` live in `vitest.config.ts` per package; root `vitest.workspace.ts` aggregates so `pnpm -w test` runs the lot in one process (shared cache).

**RN testing — explicit setup:**

- `apps/mobile/jest.config.js` uses `preset: "jest-expo"` + `setupFilesAfterEach: ["@testing-library/jest-native/extend-expect"]`.
- `react-native-webrtc` mocked via `jest.mock("react-native-webrtc", () => require("./__mocks__/react-native-webrtc"))` — the mock returns the `createPeerMock` handle WS-03 exports, so WS-14 screen tests never touch real WebRTC.
- `CactusSTT` and `CactusLM` mocked via `__mocks__/cactus.ts` that yields the WS-06 `staging.fixtures.ts` arrays deterministically.
- No device, no mic, no real Cactus — agent-autonomous.

**Marker equivalent (TS side):** vitest/jest don't have pytest's marker system; we use filename convention:
- `*.test.ts` — unit + contract (default, fast).
- `*.integration.test.ts` — cross-workstream, fixture-replay (still deterministic).
- `*.slow.test.ts` — excluded from default; included by `make test-slow`.
- `*.device.test.ts` — excluded from CI, included only on `make test-device`.

`vitest.config.ts` default `include` excludes `.slow.` and `.device.`; the slow runner flips the flag.

---

### iOS native

**Recommend: Maestro, applied narrowly (CP1 smoke only); everything else tested at the RN JS layer.**

User is iOS-only (no Android, no cross-platform). Hackathon timeline is ~8 days. Three realistic options:

| Option | Effort | Agent-autonomous? | Hackathon fit |
|---|---|---|---|
| Detox | ~1 day setup (greybox, RN-native, flaky simulator config) | Yes, but slow (~30s per flow) | **No** — too much setup for the single CP1 flow that actually needs device-level coverage |
| Maestro | ~1 hour setup (YAML, works on simulator or device) | Yes | **Yes** — single YAML flow per checkpoint, runs on iOS Simulator (no physical device required for CI) |
| No native tests in CI, physical-device smoke | Zero infra | No (manual) | Violates constraint 1 |

**Chosen: Maestro, scoped to 3 YAML flows — one per checkpoint.**

- `tests/maestro/cp1_call_flow.yaml` — launch app, tap contact, verify `call-header` testID visible, tap hang-up, verify contacts screen returns. Runs on iOS Simulator with `expo run:ios`.
- `tests/maestro/cp2_transcript_flow.yaml` — same, plus after entering in-call screen, feed the salmon.jsonl fixture server-side; verify transcript-row testIDs populate in expected order.
- `tests/maestro/cp3_commit_flow.yaml` — same, plus verify staged-card testID transitions to committed-card + result-card at topic boundary (server pushes `topic_changed` via presenter-override endpoint to deterministically trigger).

**Trade-off being explicit:** Maestro on iOS Simulator cannot exercise the real `react-native-webrtc` audio path (CoreAudio + microphone permissions need a physical device with pre-granted permissions). That coverage stays as a **manual checkpoint** on demo-morning — not in the regression suite. The `device`-marked Jest tests cover what can be covered at the RN JS layer with mocked native modules; the irreducible native-audio test is manual, flagged up-front, accepted.

**WS-14 iOS screen tests live at the RN JS layer (Jest + RTL)**, not Maestro — Maestro is for the 3 end-to-end smokes only. This split keeps the Maestro runtime under 90s total and moves the bulk of iOS test coverage into the fast Jest pass.

---

### Browser (desktop Next.js end-to-end)

**Recommend: Playwright, Chromium only, `--use-fake-device-for-media-stream` + `--use-file-for-fake-audio-capture=<path>` for deterministic audio.**

Pinned: `@playwright/test@1.48.2`.

- **Chromium only** — WS-15 explicitly targets Next.js 15 App Router with `AudioWorkletNode` for PCM capture. Chromium's fake-media flags are mature and deterministic; Firefox/WebKit fake-media support is uneven and would add flakes. Skip.
- **Deterministic audio:** Playwright's `launchOptions.args: ["--use-fake-device-for-media-stream", "--use-file-for-fake-audio-capture=/abs/path/to/fixtures/audio/salmon_script.wav"]` lets a Playwright test open `/call/test`, have the page's `getUserMedia` return the WAV fixture as a `MediaStreamTrack`, and exercise the real AudioWorklet → `/infer/stt/ws` path against the WS-07 stub server.
- **Where:** `apps/desktop/tests/e2e/*.spec.ts`. Runs against `next start` on port 3000 + the stub FastAPI server on 8000. Playwright's `webServer` config in `playwright.config.ts` boots both.

**Three acceptance specs (one per checkpoint), same structure as Maestro:**
- `e2e/cp1.spec.ts` — two Playwright browser contexts (simulating two tabs) reach `iceConnectionState === "connected"` against the stub signaling server; verify `call-header` visible; hang-up tears down.
- `e2e/cp2.spec.ts` — one context loads the salmon WAV via `--use-file-for-fake-audio-capture`; AudioWorklet streams to `/infer/stt/ws` stub that replays `fixtures/llm/functiongemma_staging_*.json`; verify transcript + staged panel populate.
- `e2e/cp3.spec.ts` — same, plus trigger presenter-override `topic_changed`; verify staged → committed + result rendering; verify the WS-10 `update_local_todo` idb-keyval round-trip persists across `page.reload()`.

Playwright runs headless by default — agent-autonomous. Total E2E budget: ~45s.

---

## Fixture catalog

All fixtures live under `fixtures/` at the repo root, checked into git. Size budget: <5 MB total (WAV files are the main consumer; keep durations short).

### Audio fixtures

**`fixtures/audio/salmon_script.wav`** — speaker: TTS-generated via macOS `say`, WAV 16 kHz mono 16-bit PCM, duration ~45 s (one voice reading both Alice and Bob's lines consecutively with ~1 s silence between turns). Script matches the salmon demo in `prd.md` §2 Demo A. Stored as plain WAV (not compressed — Moonshine needs raw PCM; re-decoding Opus wastes fixture-replay determinism).

- **Regeneration:** `scripts/record_fixtures.py --mode=tts --scene=salmon`. Uses `/usr/bin/say -v Samantha -o /tmp/salmon_raw.aiff` for each line, `ffmpeg -i /tmp/salmon_raw.aiff -ar 16000 -ac 1 -sample_fmt s16 /tmp/line_N.wav`, concatenates with 1-second `ffmpeg` silence gaps. Checked-in WAV is TTS-generated, not recorded — reproducibility > realism. TTS gives >95 % transcription accuracy from Moonshine-base, which is good enough for the fixture's job.
- **Recorded alternative (NOT used):** a real-voice recording would be more realistic but is (a) not reproducible and (b) can't be re-generated by an agent if the script evolves. Explicitly rejected.

**`fixtures/audio/oncall_script.wav`** — same tool, Demo B on-call script. Duration ~40 s.

**`fixtures/audio/salmon_tuna_discard.wav`** — contradiction variant: "I need salmon… actually, make that tuna." ~25 s. Used by WS-08 commit-review tests.

**Small chunks for unit tests:**

- `fixtures/audio/chunk_0_salmon.pcm` — raw 500 ms Int16 PCM @ 16 kHz, first chunk of `salmon_script.wav` (exactly one `AudioWorkletNode` buffer flush on desktop; exactly one `minChunkSize: 32000` boundary on iOS). Used by WS-07 `/infer/stt/ws` unit tests without re-reading the WAV.
- `fixtures/audio/chunk_1_salmon.pcm` … `chunk_9_salmon.pcm` — rolling 500 ms windows.
- Regenerated by `scripts/record_fixtures.py --mode=chunks --source=salmon_script.wav`.

### LLM response fixtures

**`fixtures/llm/functiongemma_staging_<turn>.json`** — one recorded FunctionGemma completion per salmon-script utterance. File shape matches the `CactusLMCompleteResult` interface pinned in R-13:

```json
{
  "response": "...",
  "functionCalls": [
    { "name": "STAGE_CALLS", "arguments": { "topic_guess": "...", "staged_tool_calls": [ ... ] } }
  ],
  "thinking": null,
  "timeToFirstTokenMs": 234,
  "totalTimeMs": 812,
  "confidence": 0.89
}
```

Naming: `functiongemma_staging_salmon_turn_{00..07}.json`, `functiongemma_staging_oncall_turn_{00..05}.json`.

**`fixtures/llm/second_gemma_commit_<scenario>.json`** — commit-review outputs from the second on-device Gemma (R-26). Scenarios:
- `second_gemma_commit_salmon_commit.json` — `{decision: "commit", confidence: 0.92, reason: "..."}` for the salmon end-of-topic staged `log_purchase_to_sheet`.
- `second_gemma_commit_tuna_discard.json` — `{decision: "discard", confidence: 0.88, reason: "... contradicted in turn 4..."}` for the stale salmon-staged call when the user switches to tuna.
- `second_gemma_commit_oncall_commit.json` — commit decision for `create_google_calendar_event` in Demo B.

**`fixtures/llm/claude_agent_debug_oncall.jsonl`** — Claude Agent SDK session trace for the `DebugOncallIssueWorkflow` (WS-12). JSONL of `AgentSession` events (one per phase: triage, investigate, validate, draft). Format matches `iriai_build_v2.runtimes.claude.ClaudeAgentRuntime`'s session-replay shape. Used by WS-12 contract tests in `recorded-replay` mode — no real Claude call in default regression.

**Regeneration of all LLM fixtures:** a single script, `scripts/record_fixtures.py --mode=llm`, does:

1. Loads `libcactus.dylib` (device mark applies).
2. Warms FunctionGemma-270M-IT and plain Gemma-3 270M.
3. Iterates the salmon and on-call transcripts; for each utterance, runs the R-05 agent tick with `temperature=0, topK=1, forceTools=true`; writes `fixtures/llm/functiongemma_staging_*.json`.
4. For each topic-boundary, runs the R-26 commit-review pass; writes `fixtures/llm/second_gemma_commit_*.json`.
5. For the on-call RCA, runs the real `DebugOncallIssueWorkflow` against live Claude (requires `ANTHROPIC_API_KEY`); writes the JSONL.

**When to re-record:** (a) schema change in `CactusLMCompleteResult` or the `STAGE_CALLS_TOOL` args; (b) FunctionGemma model version bump; (c) prompt change in `localAnalysis.ts` / `commitReview.ts`. Re-recording is a 1-line command AND a deliberate PR — the diff on the JSON files is the review signal that prompt/model behavior changed.

### Event payload fixtures

**`packages/api-types/fixtures/events.json`** — one example envelope per event kind (8 kinds). Owned by WS-00, committed day 0. Python and TS round-trip tests both read this file (WS-00 contract tests). Every other workstream's contract tests reuse the relevant entries to avoid drift.

**`packages/api-types/fixtures/staging_ids.json`** — hardcoded `(call_id, topic_id, tool, args)` tuples → expected 12-hex `staging_id`. Pins cross-language `makeStagingId` parity.

**`fixtures/events/salmon.jsonl`** — pre-recorded utterance sequence for the salmon script. One `EventEnvelope{kind:"utterance", payload: UtterancePayload{...}}` per line, already sequenced and timestamped. Owned by WS-06 (VAH ships day 1 per plan.md §0.6) but reused by WS-05 (topic projection), WS-09 (dispatcher replay), WS-14 + WS-15 (render) and the CP2/CP3 acceptance tests. Server's `--replay=<path>` flag pushes this into the event log on startup.

**`fixtures/events/oncall.jsonl`** — same, on-call script.

**`fixtures/events/salmon_tuna_discard.jsonl`** — same, contradiction script. Used by WS-08 commit-review test.

**`fixtures/events/call_detail_full.json`** — a complete call's worth of events (utterance + topic_changed + tool_staged/committed/discarded/result + call_started/ended) for WS-16 dashboard `call-history` storybook / integration tests. Rebuilt deterministically by `scripts/record_fixtures.py --mode=events --scene=salmon --full` which runs the salmon fixture through the whole pipeline in recorded-replay mode and captures every `POST /calls/:id/events` payload.

### Mock Google API responses

**Recommend: `responses` (Python) paired with `msw` (TS), not `vcr.py`.**

Justification:

- **`responses` for Python:** WS-11 direct-API tools hit 3 distinct Google endpoints (Sheets `values.append`, Tasks `tasks.insert`, Calendar `events.insert`) with well-documented bodies. Endpoint-level mocking with `responses.add(responses.POST, url, json=..., status=200)` keeps tests readable and diffable. `vcr.py`'s cassette files are noisier (full HTTP frames with headers), harder to review in PRs, and prone to cassette-drift when the Google client library bumps minor versions.
- **Against vcr.py:** the `google-auth` library re-issues the OAuth token refresh call on every test run with a slightly different body (timestamp, nonce). vcr.py matchers then either over-match (causing false passes) or under-match (causing flakes). `responses` side-steps this: we mock `oauth2.googleapis.com/token` once with a canned response and move on. Simpler.
- **`msw` for TS:** mirrors `responses` semantics on the browser side. WS-15 tests use `msw` to mock `POST /tools/log_purchase_to_sheet/invoke` at the cloud-server boundary — the test doesn't need a real server, it needs a deterministic response.

**When to re-record:** Google API responses are stable enough that recorded fixtures outlast the hackathon. If the Sheets v4 schema changes, update the single `responses.add(...)` call; no cassette re-record needed.

**Fixture location:**
- `fixtures/google/sheets_append_ok.json` — canned successful `values.append` response.
- `fixtures/google/tasks_insert_ok.json`, `fixtures/google/calendar_events_insert_ok.json`.
- `fixtures/google/oauth_token_refresh_ok.json` — refresh-token round-trip.
- Error-path fixtures: `fixtures/google/sheets_append_403.json` (permission denied — used by WS-11 error-handling tests).

---

## LLM determinism strategy

| Layer | Approach | Why |
|---|---|---|
| **Unit** | Contract-only (shape assertions) OR heuristic-primary path | Unit tests assert that `produceStagedCalls` output shape is a valid `ToolStagedPayload`; the *content* of `staged_tool_calls[0].tool` in WS-06 unit tests comes from `analyzeTranscriptHeuristically` (the primary demo path per plan.md §2.5), which is pure TS and deterministic. No LLM in unit tests. |
| **Contract** | Recorded-replay fixtures | WS-06 contract tests stub `CactusLM.complete` to return `fixtures/llm/functiongemma_staging_*.json` byte-for-byte; WS-08 stubs the second Gemma to return `fixtures/llm/second_gemma_commit_*.json`. The "real" model is exercised only at fixture-regeneration time via `scripts/record_fixtures.py`. |
| **Integration** | Recorded-replay (default) OR real-with-temp=0+forceTools (strict subset, `slow` marked) | WS-05+WS-06 salmon.jsonl → topic_changed → commit loop integration test runs fully in recorded-replay mode for `make test-regression`. A parallel `slow` integration test runs the same scenario against the real dual-Gemma on-device — executed only in `make test-slow` (nightly). Determinism flags (`temperature=0, topK=1, forceTools=true, /no_think`) are load-bearing for the `slow` path to be usefully reproducible even when the real model runs. |
| **Acceptance** (CP1/CP2/CP3) | Recorded-replay | CI must be reproducible. The CP2 and CP3 acceptance tests (Playwright + Maestro + pytest `acceptance` mark) replay fixtures end-to-end: salmon WAV → stubbed `/infer/stt/ws` returns recorded Moonshine output → stubbed `CactusLM.complete` returns recorded FunctionGemma → full pipeline runs. Real-model variants exist under `slow` mark for the occasional end-to-end smoke, not as a CI gate. |

**Why recorded-replay wins over real-with-temp=0 as the default:**

- FunctionGemma-270M's BFCL Simple accuracy is 61.6 % even at `temperature=0` (cited in plan.md §top-risk-3). A deterministic seed doesn't make an inaccurate model accurate — it just makes its inaccuracies reproducible. Recorded-replay skips the "the model changed its mind today" failure mode entirely.
- Moonshine-base STT on a TTS-generated WAV has small chunk-boundary variance across Cactus dylib builds (different ggml versions tokenize slightly differently). Replay of the transcribed output removes this variable.
- `libcactus.dylib` requires `cactus build --python` on the test machine. CI that runs `make test-regression` must not depend on the dylib being present. Replay makes this possible — real-model mode is `device`-marked and opt-in.

**The one exception:** the `slow` nightly run of `debug_oncall_issue` against live Claude is kept because that tool's output is a freeform RCA draft that changes meaningfully across Claude model updates — a recorded fixture would go stale silently. The `slow` test asserts structural properties (contains error text, has numbered steps) via `syrupy` snapshots with a fuzz tolerance, not exact match.

---

## Regression command

**ONE top-level `Makefile` at `/Users/danielzhang/src/cactus-hackathon/Makefile`.** Make is the right pick for this layer: zero dependencies beyond `/usr/bin/make`, every agent already knows it, and it composes across pnpm + pytest + Playwright + Maestro without needing a higher-level orchestrator (Turborepo, Nx). Node-based task runners add a dependency for no benefit at this scale.

```makefile
# /Users/danielzhang/src/cactus-hackathon/Makefile
.PHONY: help test-regression test-integration test-slow test-device fixtures-record \
        test-py test-ts test-desktop-e2e test-mobile-maestro \
        $(foreach ws,00 01 02 03 04 05 06 07 08 09 10 11 12 13 14 15 16,test-ws-$(ws))

PNPM := pnpm
PYTEST := cd cloud_server && uv run pytest
PLAYWRIGHT := cd apps/desktop && $(PNPM) exec playwright test
MAESTRO := cd apps/mobile && maestro test

help:
	@echo "Targets:"
	@echo "  test-regression   - unit + contract + integration + acceptance. <5 min. Default."
	@echo "  test-ws-XX        - one workstream's tests (replace XX with 00..16)."
	@echo "  test-integration  - cross-workstream deterministic tests only."
	@echo "  test-slow         - real Claude, real Sheets, real dual-Gemma benchmark. Nightly."
	@echo "  test-device       - tests that require libcactus.dylib + models on disk."
	@echo "  fixtures-record   - regenerate audio + LLM fixtures from live models."

# =========================================================================
# Primary entry point
# =========================================================================

test-regression: test-py test-ts test-desktop-e2e test-mobile-maestro
	@echo "[regression] all lanes green"

test-py:
	$(PYTEST) -n auto -m "not slow and not device and not network" \
	          --cov=cloud_server --cov-report=term-missing:skip-covered

test-ts:
	$(PNPM) -w run test -- --run

test-desktop-e2e:
	cd apps/desktop && $(PNPM) exec playwright test --reporter=line

test-mobile-maestro:
	$(MAESTRO) tests/maestro/cp1_call_flow.yaml \
	           tests/maestro/cp2_transcript_flow.yaml \
	           tests/maestro/cp3_commit_flow.yaml

# =========================================================================
# Cross-workstream
# =========================================================================

test-integration:
	$(PYTEST) -n auto -m "integration and not slow and not device and not network"
	$(PNPM) -w run test -- --run --grep "integration"

# =========================================================================
# Real-resource tests
# =========================================================================

test-slow:
	$(PYTEST) -m "slow or network"
	$(PNPM) -w run test -- --run --grep "slow"

test-device:
	$(PYTEST) -m "device"
	$(PNPM) --filter @cactus/mobile test -- --testPathPattern=".device.test."

# =========================================================================
# Per-workstream (discovery by naming convention)
# =========================================================================
# Convention (pinned):
#   Python:  cloud_server/tests/ws_{XX}_*.py                 (unit + contract + integration)
#            cloud_server/tests/acceptance/ws_{XX}_*.py      (CP acceptance)
#   TS:      packages/*/tests/ws-{XX}/*.test.ts              (unit + contract)
#            packages/*/tests/ws-{XX}/*.integration.test.ts
#            apps/*/tests/ws-{XX}/*.test.ts{x}
# Every test file is tagged by filename AND by its directory (`ws_{XX}_` prefix
# for Python, `ws-{XX}/` subdir for TS). `describe.skip`/`describe.only` is
# NOT used for selection — convention is filename/path only.

test-ws-00:
	$(PYTEST) -k "test_schemas" -m "not slow and not device and not network"
	$(PNPM) --filter @cactus/api-types test -- --run

test-ws-01:
	$(PYTEST) cloud_server/tests/ws_01_*.py -m "not slow and not device"

test-ws-02:
	$(PYTEST) cloud_server/tests/ws_02_*.py -m "not slow and not device"

test-ws-03:
	$(PNPM) --filter @cactus/rtc test -- --run
	$(PNPM) --filter @cactus/desktop test -- --run tests/ws-03

test-ws-04:
	$(PYTEST) cloud_server/tests/ws_04_*.py -m "not slow and not network"

test-ws-05:
	$(PYTEST) cloud_server/tests/ws_05_*.py -m "not slow and not device"

test-ws-06:
	$(PNPM) --filter @cactus/mobile test -- --testPathPattern="ws-06"

test-ws-07:
	$(PYTEST) cloud_server/tests/ws_07_*.py -m "not slow and not device"

test-ws-08:
	$(PNPM) --filter @cactus/mobile test -- --testPathPattern="ws-08"

test-ws-09:
	$(PNPM) --filter @cactus/dispatcher test -- --run

test-ws-10:
	$(PNPM) --filter @cactus/mobile test -- --testPathPattern="ws-10"
	$(PNPM) --filter @cactus/desktop test -- --run tests/ws-10

test-ws-11:
	$(PYTEST) cloud_server/tests/ws_11_*.py -m "not slow and not network"

test-ws-12:
	$(PYTEST) cloud_server/tests/ws_12_*.py -m "not slow and not network"

test-ws-13:
	$(PYTEST) cloud_server/tests/ws_13_*.py
	$(PNPM) --filter @cactus/mobile test -- --testPathPattern="ws-13"

test-ws-14:
	$(PNPM) --filter @cactus/mobile test -- --testPathPattern="ws-14"
	# Maestro CP smokes relevant to WS-14 run inside test-mobile-maestro

test-ws-15:
	$(PNPM) --filter @cactus/desktop test -- --run tests/ws-15
	cd apps/desktop && $(PNPM) exec playwright test tests/e2e/ws-15

test-ws-16:
	$(PNPM) --filter @cactus/dashboard test -- --run

# =========================================================================
# Fixture regeneration
# =========================================================================

fixtures-record:
	cd cloud_server && uv run python scripts/record_fixtures.py --mode=audio
	cd cloud_server && uv run python scripts/record_fixtures.py --mode=llm
	cd cloud_server && uv run python scripts/record_fixtures.py --mode=events
	@echo "[fixtures] regenerated — inspect git diff before committing"
```

**Wall-clock budget for `make test-regression` (<5 min target):**

| Stage | Work | Budget |
|---|---|---|
| `test-py` | pytest with `-n auto` across WS-00/01/02/04/05/07/11/12/13 (Python lanes). ~120 test files, mostly sub-second. `-n auto` on a 4-core M2 laptop. | ~60 s |
| `test-ts` | vitest across `packages/dispatcher`, `packages/api-types`, `apps/desktop` unit, `apps/dashboard` unit; jest for `apps/mobile` (WS-06/08/10/13/14 unit + contract). | ~90 s |
| `test-desktop-e2e` | 3 Playwright specs (CP1/CP2/CP3). | ~45 s |
| `test-mobile-maestro` | 3 Maestro YAMLs on iOS Simulator. | ~90 s |
| **Total** | | **~4 min 45 s** |

Per-workstream back-of-envelope: unit <10 s, contract <30 s, acceptance <60 s → 17 × ~100 s = ~28 min **if run sequentially**. Parallelism (`-n auto` for pytest + pnpm's natural cross-package parallelism + Playwright `fullyParallel: true`) compresses to ~3 min of wall-clock. Maestro's 90 s is the tallest remaining pole and is unparallelizable on a single simulator — hence the stated ~4:45 total.

**If the budget slips past 5 min:** first tune is `pytest-xdist` `-n` count; second is moving some WS-05 topic-projection tests from integration-replay to unit (drops the salmon.jsonl replay cost); third is splitting Maestro into `make test-maestro` called separately. In that order.

---

## Implementation agent workflow

Crisp checklist. An implementation agent working on WS-X must:

1. **Before declaring WS-X "done":**
   - Run `make test-ws-<XX>` — must exit 0.
   - Run `make test-integration` — must exit 0 (catches cross-workstream regressions you introduced).
   - Read the acceptance-test output for your own workstream's CP target and confirm the relevant CP1/CP2/CP3 `acceptance`-marked tests pass.

2. **When changing a published contract** (anything in `packages/api-types/` or any `cloud_server/events/schemas.py` field):
   - Update consumer-side contract tests in every dependent workstream. The dependency list is at `workstreams.md` §"Workstream table" → Depends on column.
   - Notify the owners of every dependent workstream (WS-00's Depends on is `[]`, so every other workstream depends on it transitively).
   - A contract change that passes `make test-regression` without updating consumers means the consumer tests are under-specified — file a bug against the consumer workstream.

3. **When adding a feature:**
   - Add a unit test AND a contract test in the same PR. "Feature without tests" is a code review red flag.
   - For agent-LLM features: record the new fixture via `make fixtures-record`; review the diff on the JSON files as part of the PR.

4. **When a bug is found:**
   - Add a failing regression test **first** — it must fail on `main` and pass after your fix.
   - Name the test after the bug's symptom (e.g., `test_staging_id_collides_when_args_key_order_differs`), not the fix.
   - Land the test + fix together so future `make test-regression` catches the regression.

5. **Before merging any PR to `main`:** `make test-regression` must be green locally. There is no CI gate at hackathon scale — the agent is the gate.

6. **When the shared `fixtures/events/salmon.jsonl` or `fixtures/audio/salmon_script.wav` changes:** re-run `make fixtures-record` end-to-end (it's idempotent against the audio but re-records all LLM fixtures). Expect a large diff on `fixtures/llm/*.json`. Review turn-by-turn; the diff is the review artifact.

---

## Verification agent workflow

Crisp checklist. A verification agent (runs after implementation agents report done on N workstreams):

1. **On every check-in or after a batch of workstreams land:**
   - `make test-regression` — must exit 0.
   - If any lane fails: isolate with `make test-ws-<XX>` for the failing workstream.

2. **CP gate verification:**
   - `make test-ws-00` (schemas) — prereq for everything.
   - For CP1: run the CP1 acceptance tests: `pytest -m "acceptance and cp1"`, `playwright test tests/e2e/cp1.spec.ts`, `maestro test tests/maestro/cp1_call_flow.yaml`. All three must pass.
   - For CP2: same with `cp2`.
   - For CP3: same with `cp3`.
   - Each CP gate runs in <2 min.

3. **On finding a bug:**
   - Write a failing regression test **first** under the responsible workstream's directory (e.g., `cloud_server/tests/ws_05_topic_projection.py`). The test must fail on `main`.
   - Locate the responsible workstream via `workstreams.md` §"Workstream table" → R-IDs covered column. Cross-reference with the CP gate that broke.
   - File a fix request naming (a) the failing test file, (b) the responsible workstream ID + owner, (c) the CP gate it blocks.

4. **Nightly:**
   - `make test-slow` — real Claude `debug_oncall_issue`, real Google Sheets append to the demo sheet, real dual-Gemma benchmark on the demo iPhone.
   - `make test-device` on any physical iPhone connected to the CI machine.
   - Failures in `test-slow` get tagged as `risk`, not `blocker` — fixture-replay covers the blocking path.

5. **Demo-morning ritual (day 8):**
   - Re-run the Google OAuth consent flow for both demo users (refresh token 7-day expiry — plan.md risk 6).
   - `make test-slow` end-to-end.
   - Manual iOS device smoke (physical device, not simulator) — the one checkpoint outside the regression suite.
   - If any of the above fail: the presenter-override backstops (manual topic-advance hotkey, hardcoded-heuristic staging path) remain — product is shippable even if the live model path degrades.
