**Status:** blocked

# WS-01 — Event store + persistence (Phase 1.2 — blocked, session 3)

**Session 3 outcome:** escalated without dispatch. The Agent/Task
tool is not wired in this session's toolset even though Appendix A
requires it. Impl-and-verify mode requires subagent dispatch for
both implementation (Appendix B) and verification (Appendix C); the
WS lead protocol explicitly forbids writing code or tests directly
("You do NOT write code or tests yourself"). See
`worklog/WS-01/escalation-1.md` for full detail and recommended
remediation.

**Current state:** Phase 1.2 implementation is **fully on disk and
unit-green (24/24 pass, 0.78s)** from sessions 1 and 2. The single
remaining gap is verification-agent deliverables (acceptance test
at the Makefile path, contract/integration tests, regression hooks)
— all squarely Appendix C work that cannot be dispatched without an
Agent tool.

## Files on disk (impl complete)

- `cloud_server/events/persistence.py` — `PersistentEventLog` with
  SQLite writer, per-call `asyncio.Lock`, schema bootstrap,
  `_bootstrap_latest_seq` crash-recovery seeding, `get_events` /
  `wait_for_events` / `all_call_ids` / `close`,
  `ConcurrentAppendError` typed error, write-before-notify ordering.
- `cloud_server/events/bus.py` — `SubjectBus` lifted from MAD with
  `unsubscribe(handler)` + `subscriber_count` added.
- `cloud_server/events/http.py` — `GET /calls/{id}/events`,
  `POST /calls/{id}/events`, `WS /calls/{id}/events/ws`,
  `register(app, event_log)` mount helper.
- `cloud_server/events/app.py` — `create_event_log_app` factory +
  `factory()` uvicorn entry; respects `CACTUS_EVENTS_DB_PATH`.
  `/health` route for subprocess-readiness polling.
- `cloud_server/events/projections.py` — `build_transcript` (dedup
  by `correlation_id`, seq-order), `build_tool_timeline` (grouped
  by `staging_id`, first_staged_ts sort), `build_call_summary`
  (R-23 crash-recovery `status="failed"` when no `call_ended`).
- `cloud_server/events/testing/fixtures.py` — `make_envelope`,
  `salmon_canonical_envelopes`, `InMemoryEventLogFactory`,
  `PersistentEventLogFactory`.

## Tests on disk (all green)

- `cloud_server/tests/ws_01_test_persistent_event_log.py` — 11 tests
  (write-before-notify, seq monotonicity incl. concurrent, rejects
  explicit seq, wait_for_events replay / after_seq / call_id
  scoping / no-gap replay-live, SQLite schema + payload JSON).
- `cloud_server/tests/ws_01_test_subject_bus.py` — 7 tests
  (fnmatch, drop_oldest/drop_newest/block, multi-subscriber
  independence, unsubscribe idempotency, publish-after-close
  silent drop).
- `cloud_server/tests/test_event_log_stub.py` — 6 Phase 1.1 tests
  (still green).

## What's still needed (verif-agent deliverables)

- §Acceptance — `cloud_server/tests/test_event_log.py`
  (Makefile-referenced path) OR
  `cloud_server/tests/acceptance/test_ws01_restart_persistence.py`
  (test-plan path). Subprocess-kill-restart-GET-in-seq-order round
  trip, 10 phases per `test-plan-design-ws-01.md`. File-path
  reconciliation needed.
- §Contract 1 parametrized stub-vs-real battery.
- §Contract 2 GET, §Contract 3 POST, §Contract 4 WS (producer +
  consumer sides).
- §Integration Int-1..Int-5.
- Regression hooks H-1..H-8.

## Makefile state

`make test-ws-01` currently **fails to collect** because it globs
`cloud_server/tests/test_event_log.py` which doesn't exist. Once
the verif agent writes it (or the Makefile is updated to the
`ws_01_*`-only glob), the acceptance gate closes.

## Iteration counter

Iterations used this session: **0** (escalated before Phase B
dispatch — tool precondition failed).
Cumulative iterations across sessions: **0**.
Escalations filed: **1** (`escalation-1.md`).

---

## Prior session carry-over (sessions 1 & 2 — kept for context)

### Phase 1.2 dispatch plan (iteration 0, session 2)

## Phase 1.2 dispatch plan (iteration 0)

Two parallel implementation agents (independent files, no shared edits):
- **Impl-A (R-23 spine):** `PersistentEventLog` SQLite writer, per-call
  `asyncio.Lock`, schema bootstrap, crash-recovery semantics, mount
  helper `events.http.register(app, event_log)` exposing `GET / POST /WS`
  endpoints, plus a tiny `cloud_server.events.app.create_event_log_app`
  factory that lets the acceptance test boot uvicorn without depending
  on a shared `cloud_server.app:create_app` (which doesn't exist yet).
- **Impl-B (R-12 projections + SubjectBus):** lift MAD `SubjectBus` into
  `cloud_server/events/bus.py`; write `cloud_server/events/projections.py`
  with `build_transcript` / `build_tool_timeline` / `build_call_summary`;
  ship `cloud_server/events/testing/fixtures.py` factory module.

Then ONE verification agent writes the test plan's tests and runs
`make test-ws-01` + regression hooks.

## In-WS design constraints (recorded for verifier + later phases)

- **No edit to `cloud_server/app.py`.** Team-lead notes flag it as a
  shared-edit hot zone. WS-01 ships its own minimal app factory and a
  `register(app, event_log)` helper so other workstreams mount onto a
  shared app later without colliding with us.
- **`scripts/no-inline-events.sh` is NOT yet pattern-matching test
  files** (DEC-008 was decided but the script still allow-lists by
  individual path). My new test files therefore avoid inline
  `kind: "<literal>"` on EventEnvelope construction; they propagate via
  `kind=payload.kind, subject=payload.kind` from the typed payload, or
  use a fixture builder that does the same. The existing
  `test_event_log_stub.py:47` violation is pre-existing and out of my
  R-IDs to address in the script.
- `subject == kind` (DEC-004), `seq nullable on input` (DEC-005),
  `tool_kind` rename (DEC-001), and `staging_id` material (DEC-002 +
  DEC-003) are all enforced via WS-00's schemas; WS-01 inherits them.

## Phase 1.1 carry-over (mocks-only pass — kept for downstream context)

# WS-01 — Event store + persistence (mocks-only pass)

This pass ships **only the day-0.5 mock contract** that unblocks
downstream workstreams (WS-02 signaling, WS-05 topic projection,
WS-06 iOS STT/tick, WS-07 inference proxy, WS-11 / WS-12 cloud tools)
before the real `PersistentEventLog` (R-23, SQLite-backed) is wired
up in Phase 1.2.

Scope explicitly **deferred** to the real-impl pass:
- SQLite persistence + `PersistentEventLog(EventLog)` subclass.
- `SubjectBus` fnmatch pub/sub.
- HTTP `GET /calls/:id/events`, `POST /calls/:id/events`.
- WebSocket `WS /calls/:id/events/ws`.
- Projections (`build_transcript`, `build_tool_timeline`, `build_call_summary`).
- Crash-recovery `status="failed"` semantics for calls without `call_ended`.
- Restart-persistence acceptance test
  (`test_ws01_restart_persistence.py`).

## Files created / modified

### New
- `cloud_server/events/stub.py` — `EventLogProtocol`
  (`runtime_checkable` Protocol) + `InMemoryEventLog`
  (asyncio-friendly, per-call seq counter, per-call `asyncio.Lock`,
  per-call `asyncio.Event` notify with replace-on-fire semantics so
  multiple subscribers all wake without missed wakeups).
- `cloud_server/tests/test_event_log_stub.py` — six smoke tests:
  Protocol satisfaction, monotonic seq starts at 1, per-call_id
  partition, rejection of producer-supplied seq, `wait_for_events`
  with non-zero `after_seq`, replay-then-live boundary.

### Modified (additive)
- `cloud_server/events/__init__.py` — re-exports `EventLogProtocol`
  and `InMemoryEventLog`. WS-00 exports unchanged.

## Mock contract published

```python
# cloud_server/events/stub.py
from typing import AsyncIterator, Protocol, runtime_checkable

@runtime_checkable
class EventLogProtocol(Protocol):
    async def append(self, envelope: EventEnvelope) -> int: ...
    def wait_for_events(
        self, call_id: str, after_seq: int = 0
    ) -> AsyncIterator[EventEnvelope]: ...

class InMemoryEventLog:
    async def append(self, envelope: EventEnvelope) -> int: ...
    async def wait_for_events(
        self, call_id: str, after_seq: int = 0
    ) -> AsyncIterator[EventEnvelope]: ...
```

Behavioral floor:
- `append` assigns monotonic per-`call_id` seq starting at 1.
- `append` rejects envelopes carrying a non-None `seq` with
  `ValueError` (DEC-005 — server is sole seq-assigner).
- `wait_for_events` is an async generator: yields buffered envelopes
  with `seq > after_seq` immediately, then suspends and yields each
  new envelope as it is appended. No missed wakeups (notify-Event
  is replaced atomically under the slot lock so a snapshot+wait pair
  is race-free).
- `call_id` partitioning is total: subscribers on `call_a` never see
  `call_b` envelopes. Per-call slot keyed in `dict[str, _CallSlot]`.

## Acceptance signal — partial

The real R-23 acceptance ("kill process mid-test, restart, GET
/calls/:id/events returns events in seq order, SQLite file on disk")
**is NOT met** by this pass — it requires the persistence layer that
Phase 1.2 will deliver.

What IS met for this pass: the **mock contract floor**. Concretely:
- `pytest cloud_server/tests/test_event_log_stub.py` — 6/6 pass.
- `pytest cloud_server/tests/` — 48/48 pass (6 new + 42 WS-00; no
  regression in the upstream schema suite).
- `isinstance(InMemoryEventLog(), EventLogProtocol)` returns True
  via `runtime_checkable` Protocol — type-level smoke for the
  contract surface.

## In-WS design notes (no DEC bumps required)

These are local choices inside the mock-contract scope; none mutates
schemas, decisions.md invariants, or any other workstream's surface.

1. **`asyncio.Event` replace-on-fire pattern** for `wait_for_events`
   waiters. Rationale: a single Event reused across appends would let
   late subscribers miss the wakeup of an append that fired between
   their snapshot and their `await wait()`. Replacing the Event under
   the slot lock makes "snapshot buffered + capture notify Event" an
   atomic pair — if an append fires before the wait, the captured
   Event is already set and `wait()` returns immediately.
2. **`model_copy(update={"seq": ...})`** on append rather than
   in-place mutation. Caller may still hold the original envelope
   reference for their own bookkeeping; in-place mutation would race
   with that. The copy carries the same `event_id`, so dedupe by
   `event_id` works downstream.
3. **Lazy slot creation under a dict-mutation lock.** First touch of
   a `call_id` (append OR subscribe) creates the slot atomically.
   Avoids races where two concurrent appends to a fresh call_id race
   to create separate slots and end up with seq=1 collisions.
4. **Per-call `asyncio.Lock` not a global one.** Two concurrent
   appends on different call_ids never serialize against each other.
5. **`runtime_checkable` Protocol** so the future contract test
   `test_stub_satisfies_event_log_protocol` (test plan §"Stub parity")
   can use `isinstance` as a smoke gate without runtime gymnastics.

None of the above introduces a new cross-workstream invariant;
DEC-005 is the only decision this pass touches and we are upholding,
not modifying, it.

## Iteration counter

Iterations used: **0** (mocks-only pass; no Agent tool dispatch
needed — workstream lead executed directly).
Phase reached: **mocks-only** (real-impl pass deferred to Phase 1.2).
