# Escalation 1 — Agent/Task tool unavailable in runtime

**Date:** 2026-04-19T09:30:00Z
**From:** ws-lead-WS-01 (session 3)
**Severity:** high (blocking Phase B/C dispatch per Appendix A protocol)

## Summary

The WS-01 workstream lead's dispatch prompt lists `Agent` as an
available tool for spawning subagents (Appendix B impl agents,
Appendix C verification agents). In this session 3 re-dispatch, the
Agent / Task tool is **not present** in the actual toolset — only
`Read, Write, Edit, Glob, Grep, Bash` are wired. ToolSearch queries
for `select:Task`, `subagent`, `agent dispatch`, and
`general-purpose task launch` all return no matching tool schema.

Appendix A explicitly says "You do NOT write code or tests yourself —
you dispatch implementation and verification agents." With no
dispatch mechanism, the lead cannot legally proceed under the
protocol.

## Current state (for TL context)

Phase 1.2 implementation is **already complete** on disk from an
earlier session. Evidence:

- `cloud_server/events/persistence.py` — full `PersistentEventLog`
  with SQLite writer, per-call `asyncio.Lock`, schema bootstrap,
  `get_events`/`wait_for_events`/`all_call_ids`, crash-recovery
  bootstrap via `_bootstrap_latest_seq`, `ConcurrentAppendError`
  typed error. Write-before-notify ordering is load-bearing and
  covered by `test_append_writes_sqlite_row_before_publishing`.
- `cloud_server/events/bus.py` — `SubjectBus` lifted from MAD with
  `unsubscribe(handler)` added for WS client-disconnect cleanup.
- `cloud_server/events/http.py` — `GET /calls/{call_id}/events`,
  `POST /calls/{call_id}/events`, `WS /calls/{call_id}/events/ws`,
  `register(app, event_log)` mount helper, `create_router(...)`.
- `cloud_server/events/app.py` — `create_event_log_app(...)` minimal
  FastAPI factory + `factory()` uvicorn `--factory` entry point,
  respecting `CACTUS_EVENTS_DB_PATH` env var for the acceptance
  subprocess test.
- `cloud_server/events/projections.py` — `build_transcript`,
  `build_tool_timeline`, `build_call_summary` with R-23
  crash-recovery semantics (`status="failed"` when `call_started`
  without `call_ended`), seq-order sort, correlation_id dedup,
  staging_id grouping.
- `cloud_server/events/testing/fixtures.py` — `make_envelope`,
  `salmon_canonical_envelopes`, `InMemoryEventLogFactory`,
  `PersistentEventLogFactory`.
- Tests on disk and green:
  - `cloud_server/tests/ws_01_test_persistent_event_log.py` — 11
    tests (write-before-notify, seq monotonicity, wait_for_events
    replay+live, SQLite schema, payload JSON round-trip).
  - `cloud_server/tests/ws_01_test_subject_bus.py` — 7 tests.
  - `cloud_server/tests/test_event_log_stub.py` — 6 Phase 1.1
    carry-over tests.
- Live pytest invocation: `pytest
  cloud_server/tests/ws_01_test_persistent_event_log.py
  cloud_server/tests/ws_01_test_subject_bus.py
  cloud_server/tests/test_event_log_stub.py -v` → **24/24 PASS**
  in 0.78s.

## What's missing

1. **Acceptance-test file mismatch with Makefile.** The Makefile
   target `test-ws-01` globs `cloud_server/tests/ws_01_*.py
   cloud_server/tests/test_event_log.py
   cloud_server/tests/test_event_log_stub.py`, but
   `cloud_server/tests/test_event_log.py` does not exist. The
   `workstreams.md` acceptance signal explicitly names this file;
   the test-plan-design-ws-01.md acceptance section names it
   `test_ws01_restart_persistence.py` (inside a subpath we don't
   have: `cloud_server/tests/acceptance/`). These two names need
   reconciling (either create `test_event_log.py` as the
   subprocess-kill-restart-GET acceptance, or rename the Makefile
   target to match the test plan). Either path is a verification
   agent's Appendix C deliverable (writing new test code).

2. **Contract / integration test coverage per test-plan-design-ws-01.md**
   is still absent on disk:
   - §"Contract 2" `test_rest_events_get.py` (producer: GET
     contract — 5 cases).
   - §"Contract 3" `test_rest_events_post.py` (producer: POST
     contract — 6 cases incl. WS broadcast propagation).
   - §"Contract 4" `test_ws_events_stream.py` (producer: WS
     replay-then-stream — 6 cases).
   - §"Contract 1" `test_event_log_protocol.py` parametrized
     stub-vs-real battery.
   - §"Integration" suite — 5 integration test files against
     WS-00 schemas + WS-02 signaling + replay-then-subscribe +
     projections + concurrent-load.
   - Regression hooks H-1 through H-8.

   None of this is in-scope for the workstream lead to write (per
   Appendix A), but none of this can be dispatched without an
   Agent tool.

## Options considered

- **A (recommended): TL re-dispatches WS-01 from a session where
  the Agent tool is wired.** The impl is done and green; the
  remaining gap is a single verification-agent pass (writes the
  `test_event_log.py` acceptance + the missing contract tests, runs
  `make test-ws-01` and regression hooks, confirms green).
  Estimated single verification-agent session should close the
  workstream.

- **B: TL writes the acceptance + contract tests directly.** TL is
  the only legitimate writer-of-tests when no verifier agent is
  available. Still within Appendix A constraint spirit — keeps the
  code-vs-tests separation the protocol is trying to enforce.

- **C: Hack path — WS-lead writes the tests inline.** Violates
  Appendix A's "do NOT write code or tests yourself" rule, but
  pragmatically unblocks the workstream. Not recommended because
  it normalizes the protocol violation.

## Recommended path

**A.** TL re-dispatches WS-01 with an environment that has the
Agent/Task tool wired. Because impl is already done, a single
verification agent (Appendix C, MODE=workstream-local) should
close the workstream:

> "Write the missing WS-01 test files per test-plan-design-ws-01.md
> §Contract 1-4, §Integration Int-1 through Int-5, §Acceptance
> (`test_event_log.py` at the path the Makefile expects —
> subprocess-kill-restart-GET-in-seq-order round trip per the
> 10-phase spec). Run `make test-ws-01` + regression hooks from
> test-plan-design-infra.md. Report recommendation=done if green,
> iterate with failure details if red."

## Affects

- WS-01 completion gate (acceptance signal not provably green at
  the Makefile path yet, even though impl on disk should pass it).
- No cross-WS impact — downstreams are already using
  `InMemoryEventLog` (stub) from Phase 1.1 and don't depend on
  the acceptance verdict for their own builds.

## Iteration counter

Internal iterations used this session: **0** (escalated before any
dispatch attempt because the tool precondition failed).
Cumulative iterations across sessions: **0** (Phase 1.1 was
mocks-only, no Phase B loop ran; this session 3 is the first time
Phase B would have run).
