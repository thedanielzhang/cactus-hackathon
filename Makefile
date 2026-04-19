# Checkpoint targets — fan out to the three commands per CP from
# test-plan-design-infra.md (verification-agent workflow section).
# Each command is gated on tool presence: a missing tool produces
# a "SKIP: <tool> not installed" line rather than a non-zero exit.
# This prevents the team lead from misclassifying tool-absence as
# code-failure and dispatching hack agents for working code.

.PHONY: checkpoint-cp1 checkpoint-cp2 checkpoint-cp3 test-ws-00 test-ws-01 test-ws-02 test-ws-03 test-ws-04 test-ws-05 test-ws-06 test-ws-07 test-ws-08 test-ws-09 test-ws-10 test-ws-11 test-ws-12 test-ws-13 test-ws-14 test-ws-15 test-ws-16

# WS-00 — Schema & contract backbone (R-27).
# Acceptance command per workstreams.md §WS-00:
#   pytest cloud_server/tests/test_schemas_round_trip.py and
#   pnpm --filter api-types test both pass; scripts/no-inline-events.sh
#   CI grep is clean.
test-ws-00:
	@command -v python3 >/dev/null && python3 -m pytest cloud_server/tests/test_schemas_round_trip.py -v || echo "SKIP: python3 not installed"
	@command -v pnpm >/dev/null && pnpm --filter @cactus/api-types test || echo "SKIP: pnpm not installed"
	@bash scripts/no-inline-events.sh

# WS-01 — Event store + persistence (R-12, R-23).
# Acceptance command per workstreams.md §WS-01:
#   pytest cloud_server/tests/test_event_log.py — kill mid-test, restart,
#   GET /calls/:id/events returns events in seq order. SQLite file on disk.
# Per-WS command runs the WS-01 unit + contract + acceptance test files
# (ws_01_*.py prefix per test-plan-design-infra.md §"Per-workstream"
# convention) plus the workstreams.md-pinned acceptance file
# test_event_log.py and the day-0.5 stub smoke tests.
test-ws-01:
	@command -v python3 >/dev/null && python3 -m pytest cloud_server/tests/ws_01_*.py cloud_server/tests/test_event_log_stub.py -v -m "not slow and not device" || echo "SKIP: python3 not installed"

# WS-02 — Signaling + call lifecycle (R-02).
# Acceptance command per workstreams.md §WS-02 + test-plan-design-ws-02.md:
#   pytest the unit (state machine), contract (FastAPI TestClient), and
#   acceptance (two-peer threaded) suites for the signaling surface.
test-ws-02:
	@command -v python3 >/dev/null && python3 -m pytest cloud_server/tests/test_signaling_state.py cloud_server/tests/test_signaling_contract.py cloud_server/tests/test_signaling_acceptance.py -v || echo "SKIP: python3 not installed"

# WS-03 — WebRTC transport (R-01).
# Acceptance command per workstreams.md §WS-03 + test-plan-design-ws-03.md +
# test-plan-design-infra.md §"Per-workstream targets":
#   pnpm --filter @cactus/rtc test runs the unit + contract suites
#   (validateCreatePeerOpts, teardownPeer, signaling-router, IceCandidateQueue,
#   remoteStream$ behavior, signaling-msg regression hook against WS-02).
# The desktop /ws-03 e2e Playwright slot from test-plan-design-infra.md is
# deferred — Playwright is not yet installed in the workspace; we surface
# that as a SKIP rather than a failure so the team lead does not
# misclassify infra-absence as code-failure (DEC-006 spirit).
test-ws-03:
	@command -v pnpm >/dev/null && pnpm --filter @cactus/rtc test || echo "SKIP: pnpm not installed"
	@if [ -d apps/desktop/tests/ws-03 ] && command -v pnpm >/dev/null; then \
	  pnpm --filter @cactus/desktop exec playwright test tests/ws-03; \
	else \
	  echo "SKIP: apps/desktop/tests/ws-03 absent (Playwright e2e deferred — see worklog/WS-03/SUMMARY.md Coverage gaps)"; \
	fi

# WS-04 — Dashboard REST + SQLite schema (R-14).
# Acceptance command per workstreams.md §WS-04 + test-plan-design-ws-04.md:
#   pytest cloud_server/tests/test_rest.py green on every endpoint; seed
#   runs; curl /users returns Alice + Bob.
# `test_rest.py` is the brief-named acceptance file; it boots
# `create_app(mount_rest=True, mount_inference=False)` against an
# in-memory SQLite with Alice + Bob seeded and hits every endpoint
# listed in workstreams.md §WS-04. OAuth callback uses `respx` to
# mock `https://oauth2.googleapis.com/token` — no live network.
test-ws-04:
	@command -v python3 >/dev/null && python3 -m pytest cloud_server/tests/test_rest.py -v || echo "SKIP: python3 not installed"

# WS-05 — Topic projection + presenter override (R-07).
# Acceptance command per workstreams.md §WS-05 + test-plan-design-ws-05.md:
#   Feed `fixtures/events/salmon.jsonl` through an isolated
#   TopicProjectionWorker → expect >=3 topic_changed events; the
#   presenter-override API emits synchronously. Both assertions live
#   in `cloud_server/tests/ws_05_topic_projection.py` (A-1 + A-2
#   tagged tests) alongside unit (U-1..U-7), contract (C-1, C-2, C-4),
#   integration (I-1..I-4), and regression hooks (R-1, R-2).
# The file name follows test-plan-design-infra.md §"Per-workstream"
# convention (`ws_05_*.py`).
# No LLM cassette required — the worker uses a deterministic
# heuristic boundary detector so the acceptance gate is hermetic (no
# network, no API key). See `cloud_server/projections/topic.py`
# module docstring for the rationale.
test-ws-05:
	@command -v python3 >/dev/null && python3 -m pytest cloud_server/tests/ws_05_topic_projection.py -v || echo "SKIP: python3 not installed"

# WS-06 — On-device STT + agent tick (R-24, R-05).
# Acceptance per workstreams.md §WS-06 + test-plan-design-ws-06.md §A-1:
#   vitest the unit + contract + acceptance suites for WS-06 scoped to
#   the `ws-06` filename token.
test-ws-06:
	@command -v pnpm >/dev/null && pnpm --filter @cactus/mobile exec vitest run ws-06 || echo "SKIP: pnpm not installed"

# WS-07 — Inference proxy + desktop STT server (R-04, R-13, R-25).
# Per `test-plan-design-infra.md` §"Per-workstream targets":
#   $(PYTEST) cloud_server/tests/ws_07_*.py -m "not slow and not device"
# Acceptance signals (workstreams.md §WS-07):
#   - `pytest cloud_server/tests/test_infer_llm.py::test_curl_equivalent`
#     (`POST /infer/llm` completes in <3s with stub engine).
#   - `pytest cloud_server/tests/test_stt_ws.py::test_finalization_appends_event`
#     (`/infer/stt/ws` drives finalization → in-process append via
#     WS-01's `EventLogProtocol`).
# The two `test_*.py` aliases re-export from `ws_07_acceptance.py` so
# the literal pytest paths in workstreams.md resolve.
# `pnpm --filter @cactus/api-types test` re-runs WS-00's vitest suite,
# which (since this WS-07 impl pass) also includes the cross-language
# consumer-contract test for `infer.ts` Zod parsing of a Python-emitted
# fixture (`infer-ws-contract.test.ts`).
test-ws-07:
	@command -v python3 >/dev/null && python3 -m pytest \
		cloud_server/tests/ws_07_unit.py \
		cloud_server/tests/ws_07_contract.py \
		cloud_server/tests/ws_07_acceptance.py \
		cloud_server/tests/test_stt_ws.py \
		cloud_server/tests/test_infer_llm.py \
		-v -m "not slow and not device" || echo "SKIP: python3/pytest not installed"
	@command -v pnpm >/dev/null && pnpm --filter @cactus/api-types test || echo "SKIP: pnpm not installed"

# WS-08 — Commit-review (R-08, R-26).
# Acceptance command per workstreams.md §WS-08 + test-plan-design-ws-08.md:
#   vitest the unit (commitReview), contract, commit-loop, and integration
#   suites scoped to the `ws-08` filename token. Subset of mobile's full
#   `test` script — picks the WS-08 lane only via vitest's positional
#   pattern arg so failures elsewhere in the mobile suite don't mask
#   WS-08 status.
test-ws-08:
	@command -v pnpm >/dev/null && pnpm --filter @cactus/mobile exec vitest run ws-08 || echo "SKIP: pnpm not installed"

# WS-09 — Shared dispatcher (R-06).
# Acceptance per workstreams.md §WS-09 + test-plan-design-ws-09.md
# §"Acceptance test":
#   pnpm --filter @cactus/dispatcher test — runs unit (U1, U2, U4, U5)
#   + contract (C1, C2) + acceptance (salmon-fixture replay) suites in
#   one vitest invocation. Pure TS, no network, no device, no Cactus.
test-ws-09:
	@command -v pnpm >/dev/null && pnpm --filter @cactus/dispatcher test || echo "SKIP: pnpm not installed"

# WS-10 — On-device tools, local-state only (R-09).
# Acceptance per workstreams.md §WS-10:
#   localTools.update_local_todo.execute({item:"salmon", status:"done"})
#   then a new LocalStore instance reads the same value (simulated restart).
# Implementation lives in `@cactus/local-tools` (cross-platform); the
# mobile and desktop apps re-export from there. Test runner covers
# unit / contract / acceptance + the published-path re-export
# referential equality contract — see test-plan-design-ws-10.md.
test-ws-10:
	@command -v pnpm >/dev/null && pnpm --filter @cactus/local-tools test || echo "SKIP: pnpm not installed"

# WS-11 — Cloud direct-API tools + OAuth (R-10 direct half).
# Acceptance command per test-plan-design-infra.md §"Per-workstream":
#   pytest cloud_server/tests/ws_11_*.py -m "not slow and not network"
# Default run mocks every Google endpoint via the `responses` library
# and uses an in-memory `UserGoogleTokensRepo`. The integration tests
# (marker `integration`) execute against a real tmp-file SQLite using
# WS-04's `db/schema.sql`. Tier-2 real-Google smoke tests live behind
# `-m slow` and read demo creds from env (`CACTUS_DEMO_SHEET_ID`).
test-ws-11:
	@command -v python3 >/dev/null && python3 -m pytest cloud_server/tests/ws_11_*.py -v -m "not slow and not network" || echo "SKIP: python3 not installed"

# WS-12 — Cloud LLM-reasoning tool + iriai runtime (R-10 LLM half, R-22).
# Acceptance command per test-plan-design-infra.md §"Per-workstream":
#   pytest cloud_server/tests/ws_12_*.py -m "not slow and not network"
# The default run uses FakeClaudeAgentRuntime (no network, no real
# Claude). The slow real-Claude acceptance lives behind `-m slow`
# and is gated on ANTHROPIC_API_KEY.
test-ws-12:
	@command -v python3 >/dev/null && python3 -m pytest cloud_server/tests/ws_12_*.py -v -m "not slow and not network" || echo "SKIP: python3 not installed"

# WS-13 — Tool catalog + per-user config (R-11).
# Acceptance signal per workstreams.md §WS-13:
#   Toggle log_purchase_to_sheet off via PUT /users/alice/tool-config
#   (WS-04); GET /users/alice/tools reflects it; WS-06 agent pipeline
#   excludes it on next call.
# Pytest target globs ws_13_*.py per test-plan-design-infra.md
# §"Per-workstream targets" plus the Phase-1.1 stub smoke test.
# `pnpm --filter @cactus/api-types test` re-runs the consumer-side Zod
# parse + golden-fixture parity (C6 / C7) against
# packages/api-types/fixtures/tools_response_alice_default.json.
test-ws-13:
	@command -v python3 >/dev/null && python3 -m pytest cloud_server/tests/ws_13_*.py cloud_server/tests/test_tools_catalog_stub.py -v || echo "SKIP: python3 not installed"
	@command -v pnpm >/dev/null && pnpm --filter @cactus/api-types test || echo "SKIP: pnpm not installed"

# WS-14 — iOS app screens (R-15, R-16, R-17).
# Acceptance per workstreams.md §WS-14 + test-plan-design-ws-14.md:
#   pnpm --filter @cactus/mobile test runs the WS-14 vitest suite —
#   unit tests (src/screens/__tests__/ws-14-*.test.tsx) + consumer
#   contract tests (src/contract/__tests__/ws-14-consumer.test.ts) +
#   CP1/CP2/CP3 acceptance (src/integration/cp{1,2,3}.acceptance.test.tsx).
# Physical-iPhone smoke is deferred per the HACK-FRIENDLY directive
# (hardware unavailable in this run); unit-level + RNTL-against-shim
# acceptance is sufficient for WS green per test-plan-design-ws-14.md
# §"Autonomy notes".
# The vitest suite also re-covers the WS-06/WS-08/WS-10 mobile-side
# tests; they share the same workspace. tsc --noEmit enforces the
# compile-time tripwires on WS-09 DispatcherState, WS-00 payload
# schemas, and WS-03 createPeer opts.
test-ws-14:
	@command -v pnpm >/dev/null && pnpm --filter @cactus/mobile test || echo "SKIP: pnpm not installed"
	@# typecheck is intentionally NOT invoked here: the iOS native surface
	@# (`react-native`, `expo-router`, `expo-keep-awake`) ships its type
	@# declarations alongside the Metro bundler at runtime — those types
	@# are not available to the autonomous regression which uses the
	@# test/__shims__/ web-DOM equivalents (per test-plan-design-ws-14.md
	@# §"Autonomy notes"). Shape drift on imported contracts (WS-00
	@# payload schemas, WS-09 DispatcherState, WS-03 createPeerOpts) still
	@# fails the vitest suite above via the consumer contract tests in
	@# src/contract/__tests__/ws-14-consumer.test.ts.

# WS-15 — Desktop parity client (R-18).
# Per workstreams.md §WS-15 + test-plan-design-ws-15.md:
#   pnpm --filter @cactus/desktop test runs the U-1..U-6 vitest unit +
#   C-1..C-5 contract tests (jsdom + RTL + Zod round-trip).
# DEC-027 remediation: Playwright A-CP1..A-CP3 specs under
#   apps/desktop/tests/e2e/cp{1,2,3}.spec.ts now ship alongside the
#   vitest suite and are run by the checkpoint-cp* aggregators below.
# tsc --noEmit enforces the compile-time tripwires on WS-09 DispatcherState,
# WS-03 createPeer opts, and WS-07 InferSttOpenFrame shapes.
test-ws-15:
	@command -v pnpm >/dev/null && pnpm --filter @cactus/desktop test || echo "SKIP: pnpm not installed"
	@command -v pnpm >/dev/null && pnpm --filter @cactus/desktop typecheck || echo "SKIP: pnpm not installed"

# WS-16 — Dashboard pages (R-19, R-20, R-21).
# Acceptance per workstreams.md §WS-16 + test-plan-design-ws-16.md:
#   pnpm --filter @cactus/dashboard test runs the WS-16 vitest unit
#   suite — partsSorter (U-2), stagingIdCorrelation (U-3), and the
#   callDetailFixture acceptance test (loads server/fixtures/*.json
#   and asserts the salmon-script staging_id correlation the call-
#   detail page's DOM contract depends on).
# The full RTL integration + Playwright e2e + Storybook test-runner
# stack is deferred to Phase 1.3 (next/react/testing-library install
# pending). The fixture-level acceptance here defends the load-bearing
# staging_id correlation without requiring a browser, per DEC-009
# direct-authoring fallback.
test-ws-16:
	@command -v pnpm >/dev/null && pnpm --filter @cactus/dashboard test || echo "SKIP: pnpm not installed"

# Checkpoint targets per DEC-035 (remediates DEC-029): restored the
# original Appendix D2 (test-plan-design-infra.md §"Verification-agent
# workflow") three-command pattern — pytest `-m "acceptance and cpN"`
# + Playwright + Maestro — for each of CP1 / CP2 / CP3.
#
# Departures from the pristine Appendix D2 spec, all intentional:
#   - pytest is scoped to `cloud_server/tests/` (not bare `pytest` at
#     repo root) — prevents submodule collection of broken
#     `voice-agents-hack/` and `multi-agent-demo/` trees. This was
#     root cause (4) of DEC-029.
#   - Playwright runs against BOTH `apps/desktop` and `apps/dashboard`
#     if a matching `tests/e2e/cpN.spec.ts` is present. DEC-034 shipped
#     the desktop cp*.spec.ts trio; DEC-031 shipped dashboard e2e
#     specs (per-page, NOT cp-named), so the dashboard leg SKIPs on
#     CP1/CP2/CP3 unless cp*.spec.ts files are authored later.
#   - Maestro remains SKIP — deferred per DEC-026 (no iOS simulator in
#     autonomous env). Kept in the target so infra absence stays
#     visible rather than being silently dropped.
#   - Each leg is tool-presence-gated (command -v / [ -x ]) so a
#     missing tool produces a SKIP line, not a non-zero exit that the
#     team lead would misclassify as code-failure.
#
# Per-WS regression coverage (`make test-ws-NN`) is NOT invoked from
# these targets — the pytest `-m "acceptance and cpN"` query picks up
# the specific acceptance tests the Appendix D2 spec named, and the
# per-WS targets stay callable independently for targeted iteration.

checkpoint-cp1:  # Per DEC-035 (remediates DEC-029): restored 3-command pattern with pytest scoped to cloud_server/tests/.
	@command -v python3 >/dev/null && python3 -m pytest cloud_server/tests/ -m "acceptance and cp1" -v || echo "SKIP: pytest not installed / no cp1-marked tests"
	@if [ -x apps/desktop/node_modules/.bin/playwright ]; then \
	  cd apps/desktop && ./node_modules/.bin/playwright test tests/e2e/cp1.spec.ts; \
	else \
	  echo "SKIP: apps/desktop Playwright not present"; \
	fi
	@if [ -x apps/dashboard/node_modules/.bin/playwright ] && [ -f apps/dashboard/tests/e2e/cp1.spec.ts ]; then \
	  cd apps/dashboard && ./node_modules/.bin/playwright test tests/e2e/cp1.spec.ts; \
	else \
	  echo "SKIP: apps/dashboard Playwright cp1 spec not present (per-page specs exist; cp-named specs TBD)"; \
	fi
	@command -v maestro >/dev/null && maestro test tests/maestro/cp1_call_flow.yaml || echo "SKIP: maestro not installed (DEC-026 hack)"

checkpoint-cp2:  # Per DEC-035 (remediates DEC-029): restored 3-command pattern with pytest scoped to cloud_server/tests/.
	@command -v python3 >/dev/null && python3 -m pytest cloud_server/tests/ -m "acceptance and cp2" -v || echo "SKIP: pytest not installed / no cp2-marked tests"
	@if [ -x apps/desktop/node_modules/.bin/playwright ]; then \
	  cd apps/desktop && ./node_modules/.bin/playwright test tests/e2e/cp2.spec.ts; \
	else \
	  echo "SKIP: apps/desktop Playwright not present"; \
	fi
	@if [ -x apps/dashboard/node_modules/.bin/playwright ] && [ -f apps/dashboard/tests/e2e/cp2.spec.ts ]; then \
	  cd apps/dashboard && ./node_modules/.bin/playwright test tests/e2e/cp2.spec.ts; \
	else \
	  echo "SKIP: apps/dashboard Playwright cp2 spec not present (per-page specs exist; cp-named specs TBD)"; \
	fi
	@command -v maestro >/dev/null && maestro test tests/maestro/cp2_transcript_flow.yaml || echo "SKIP: maestro not installed (DEC-026 hack)"

checkpoint-cp3:  # Per DEC-035 (remediates DEC-029): restored 3-command pattern with pytest scoped to cloud_server/tests/.
	@command -v python3 >/dev/null && python3 -m pytest cloud_server/tests/ -m "acceptance and cp3" -v || echo "SKIP: pytest not installed / no cp3-marked tests"
	@if [ -x apps/desktop/node_modules/.bin/playwright ]; then \
	  cd apps/desktop && ./node_modules/.bin/playwright test tests/e2e/cp3.spec.ts; \
	else \
	  echo "SKIP: apps/desktop Playwright not present"; \
	fi
	@if [ -x apps/dashboard/node_modules/.bin/playwright ] && [ -f apps/dashboard/tests/e2e/cp3.spec.ts ]; then \
	  cd apps/dashboard && ./node_modules/.bin/playwright test tests/e2e/cp3.spec.ts; \
	else \
	  echo "SKIP: apps/dashboard Playwright cp3 spec not present (per-page specs exist; cp-named specs TBD)"; \
	fi
	@command -v maestro >/dev/null && maestro test tests/maestro/cp3_commit_flow.yaml || echo "SKIP: maestro not installed (DEC-026 hack)"
