# Test plan — Workstream WS-01 Event store + persistence

## Workstream summary

WS-01 owns the conversation event backbone for the cloud server: an append-only `PersistentEventLog` subclass of MAD's `EventLog` writing each event row to SQLite keyed by `(call_id, seq)` before notifying subscribers; a `SubjectBus` fnmatch-based pub/sub; three projections (`build_transcript`, `build_tool_timeline`, `build_call_summary`); and three HTTP/WS surfaces — `GET /calls/{call_id}/events?after_seq=N` (replay), `POST /calls/{call_id}/events` (client append; used by WS-06 self-utterances and WS-09 tool events), and `WS /calls/{call_id}/events/ws?from_seq=N` (live stream, replay-then-subscribe). Covers R-12 (log + projections) and R-23 (SQLite persistence from day 1).

Upstream dependency is WS-00 — the canonical `EventEnvelope` + 8 `*Payload` Pydantic models (`cloud_server/events/schemas.py`) plus their Zod twins (`packages/api-types/src/events.ts`). WS-01 does not define schema shapes; it persists and routes them.

Downstream dependents (all consume the mock stub `cloud_server/events/stub.py:InMemoryEventLog` shipped day 0.5):
- WS-02 signaling → `append(call_started|call_ended)`.
- WS-05 topic projection → `wait_for_events(kind="utterance")` + `append(topic_changed)`.
- WS-06 iOS STT/tick → `POST /calls/:id/events` with `UtterancePayload{speaker:"self"}` + `ToolStagedPayload`.
- WS-07 inference proxy → server-internal `append(UtterancePayload{speaker:"peer"})` on STT segment finalization.
- WS-09 dispatcher → `WS /calls/:id/events/ws` subscribe; `POST` for tool-event emission.
- WS-11 / WS-12 cloud tools → `append(tool_result)` from handlers.
- WS-14 / WS-15 / WS-16 UIs → `WS /calls/:id/events/ws` + `GET /calls/:id` projection rebuild.

The workstream's single acceptance gate is the restart-persistence test: kill uvicorn mid-call, restart, `GET /calls/{id}/events` returns every appended envelope in `seq` order.

---

## Unit tests

All unit tests live under `cloud_server/tests/unit/` and are invoked by `pytest cloud_server/tests/unit/`. They must not touch the filesystem beyond `:memory:` SQLite and must not bind ports. Target wall-clock: <5s for the whole unit suite.

### 1. `PersistentEventLog.append` — write-before-notify ordering (R-23)

- **File:** `test_persistent_event_log.py::test_append_writes_sqlite_row_before_publishing`
- **Fixture:** `PersistentEventLog` wired to `sqlite3.connect(":memory:")`; envelope factory `make_envelope(kind="utterance", call_id="c1", ...)` that fills in required WS-00 fields.
- **Assert:** during `append`, monkey-patch `SubjectBus.publish` to query the SQLite row by `event_id` — the row must already exist. Prevents regressions where subscribers wake up before the row is durable.

### 2. `seq` monotonicity per `call_id` (R-23)

- `test_seq_starts_at_one_per_call_id` — first append in `call_id=X` returns `seq=1`; first append in `call_id=Y` also returns `seq=1`. Partitioning enforced.
- `test_seq_strictly_increments_within_call_id` — 50 sequential appends for `call_id=X` return `[1..50]`.
- `test_seq_monotonic_under_concurrent_appends` — 50 concurrent `asyncio.gather(append(...) for _ in range(50))` against the same `call_id`; assert returned seqs are exactly `{1..50}` (set equality) and each row in SQLite has a unique `(call_id, seq)`. Exercises the per-call `asyncio.Lock` (or the `SELECT COALESCE(MAX(seq),0)+1` + UNIQUE constraint retry path — whichever WS-01 picks).
- `test_seq_survives_envelope_with_explicit_seq_none` — envelope arrives with `seq=None`; server-assigned. Envelope arriving with non-None `seq` is rejected with a typed error (client should not pick seq).
- `test_unique_call_id_seq_violation_raises_typed_error` — directly insert a dup `(call_id, seq)` row via raw SQL; next `append` still succeeds by skipping the occupied slot (or raises a typed `ConcurrentAppendError` the caller can retry against). Pin one behavior; document in test docstring.

### 3. `wait_for_events` — replay then live (R-12)

- `test_wait_for_events_replays_all_when_after_seq_zero` — pre-seed log with 3 envelopes via `append`; `async for env in log.wait_for_events("c1", after_seq=0)` yields the 3 envelopes then suspends.
- `test_wait_for_events_honors_after_seq` — pre-seed 5 envelopes; `after_seq=3` yields only envelopes with `seq > 3`.
- `test_wait_for_events_scopes_to_call_id` — pre-seed `c1` with 2 envelopes, `c2` with 2; subscriber on `c1` never sees `c2` envelopes. This is the partition test — dashboard correctness depends on it.
- `test_wait_for_events_no_gap_across_replay_live_boundary` — start subscriber; concurrently append envelopes 1–5; once all 5 are received, append envelope 6 (live path); subscriber yields 6 in order with no duplicate or drop.

### 4. `SubjectBus` publish/subscribe (R-12)

- `test_subject_bus_fnmatch_wildcard_delivery` — subscribe to `utterance.*`; publish `utterance.c1`, `utterance.c2`, `topic_changed.c1`; subscriber receives only the two utterance events. Lifted-pattern from MAD `bus.py:SubjectBus`.
- `test_subject_bus_bounded_queue_drop_oldest` — subscriber with capacity 2 and `drop_oldest`; publish 5 events; subscriber sees the last 2 (events 4,5).
- `test_subject_bus_bounded_queue_drop_newest` — same, but `drop_newest`; subscriber sees events 1,2; 3–5 dropped.
- `test_subject_bus_bounded_queue_block` — `block` mode; publisher awaits when queue full; after drain, publish resumes.
- `test_subject_bus_multiple_subscribers_independent_queues` — two subscribers on same subject; one drains slowly, the other fast; slow one's lag does not delay fast one's delivery.
- `test_subject_bus_unsubscribe_is_idempotent` — unsubscribe twice, no crash; after unsubscribe, publish does not enqueue.

### 5. Projection correctness (R-12)

Fixture: `fixtures/salmon_canonical.jsonl` — WS-06-provided salmon-script envelope sequence (all 8 event kinds present). Each test loads the fixture into `PersistentEventLog`, runs the projection, asserts the output shape.

- `test_build_transcript_orders_by_seq` — output is a list of `UtterancePayload` in `seq` order with speaker labels intact.
- `test_build_transcript_excludes_non_utterance_kinds` — `topic_changed` / `tool_staged` / etc. absent from transcript output.
- `test_build_transcript_deduplicates_by_client_message_id` — if WS-06 retries a POST and two envelopes land with same `correlation_id`, transcript includes only one. (Borrow the `ConversationTimelineProjection` dedupe pattern from `multi-agent-demo/src/mafia/projections.py:55-74`.)
- `test_build_tool_timeline_correlates_by_staging_id` — staged → committed → result triples collapse into a single timeline entry keyed by `staging_id`; discarded staged calls appear as a terminal "discarded" entry.
- `test_build_tool_timeline_orders_by_first_staged_ts` — entries sorted by the staged event's `ts`, not by completion time (mirrors dashboard expectation R-21).
- `test_build_tool_timeline_handles_missing_result` — tool committed but no `tool_result` yet → entry has `status="pending"`, no crash.
- `test_build_call_summary_has_call_lifecycle_fields` — caller_id / callee_id / started_at / ended_at / status / utterance_count / tool_count all populated from `call_started`, `call_ended`, and aggregates.
- `test_build_call_summary_status_failed_when_no_call_ended` — log has `call_started` but no `call_ended` → summary `status="failed"` (matches R-23 startup semantics for crashed calls).
- `test_projections_deterministic_on_replay` — run each projection twice on the same fixture; outputs byte-identical. (Guards `build_*` functions staying pure.)

### 6. SQLite schema shape

- `test_events_table_schema_matches_r23_spec` — introspect `sqlite_master`; assert columns `(call_id TEXT NOT NULL, seq INTEGER NOT NULL, event_id TEXT PRIMARY KEY, subject TEXT, ts TEXT, correlation_id TEXT, causation_id TEXT, payload JSON)` and `UNIQUE(call_id, seq)` constraint.
- `test_payload_column_round_trips_json` — append an envelope with a nested payload (e.g. `ToolStagedPayload` with a dict-typed `args`); read back via raw SQL; `json.loads(row["payload"])` equals the original dict.

---

## Contract tests (this workstream's outputs)

WS-01 publishes five contracts. Each has a producer-side test (the server correctly implements the contract) and a consumer-side test (representative dependents consume it correctly against the schema). Contract tests live under `cloud_server/tests/contract/`.

Canonical fixture: `packages/api-types/fixtures/events.json` (owned by WS-00) — one example of each of the 8 event kinds with a valid envelope.

### Contract 1 — `EventLogProtocol` Python interface

```python
class EventLogProtocol(Protocol):
    async def append(self, envelope: EventEnvelope) -> int: ...
    async def wait_for_events(self, call_id: str, after_seq: int = 0) -> AsyncIterator[EventEnvelope]: ...
```

Shared test module `test_event_log_protocol.py` runs the same battery against **both** `InMemoryEventLog` (stub) and `PersistentEventLog` (real), parametrized by `pytest.fixture(params=["in_memory", "persistent"])`. Dependents that import the protocol in their own tests get the same guarantees. Test cases:

- `test_append_returns_assigned_seq`
- `test_append_rejects_envelope_missing_call_id` (WS-00 validation)
- `test_append_rejects_envelope_with_unknown_kind`
- `test_wait_for_events_yields_envelope_type_matching_schema` — each yielded envelope `model_dump()` round-trips through `EventEnvelope.model_validate(...)` without error.
- `test_protocol_surface_is_complete` — `inspect.signature(impl.append)` / `inspect.signature(impl.wait_for_events)` matches the Protocol.

### Contract 2 — `GET /calls/{call_id}/events?after_seq=N`

Producer side (`test_rest_events_get.py`):

- `test_get_events_empty_call_returns_empty_list` — unknown `call_id` → 200, `[]`.
- `test_get_events_returns_ordered_by_seq` — pre-append 5 envelopes; response is a JSON array of 5 envelopes ordered by seq ascending.
- `test_get_events_after_seq_filters_correctly` — `?after_seq=3` returns only envelopes with `seq > 3`.
- `test_get_events_response_validates_against_ws00_schema` — every element parses as `EventEnvelope` via Pydantic; roundtrips back to the same JSON byte-identical.
- `test_get_events_returns_envelopes_for_every_kind` — pre-seed the salmon canonical fixture (all 8 kinds); response includes all 8.

Consumer side (`test_rest_events_get_consumer.py`) — representative caller is WS-16 dashboard's call-detail page:

- `test_consumer_can_rebuild_transcript_from_get_events` — consumer fetches `GET /calls/demo/events`, feeds into `build_transcript(...)`, result matches the projection's own output.
- `test_consumer_handles_large_replay` — pre-seed 10k envelopes; response arrives in one JSON body (or the paginated shape WS-01 picks — pin the behavior here). Round-trip < 2s on dev laptop.

### Contract 3 — `POST /calls/{call_id}/events`

Producer side (`test_rest_events_post.py`):

- `test_post_envelope_returns_assigned_seq` — request body = envelope with `seq=None`; response = `{"seq": 1}`.
- `test_post_envelope_persists_row_in_sqlite` — after POST, query SQLite directly; row present.
- `test_post_envelope_rejects_mismatched_call_id_in_path_vs_body` — body's `envelope.call_id != path call_id` → 400.
- `test_post_envelope_rejects_invalid_payload_shape` — `kind="utterance"` with a `TopicChangedPayload`-shaped body → 422 (Pydantic validation).
- `test_post_envelope_rejects_explicit_seq` — body with `seq=99` → 400 "seq is server-assigned".
- `test_post_envelope_broadcasts_to_ws_subscribers` — open WS subscriber; POST an envelope; subscriber receives it within 500ms.

Consumer side — three representative producers test against `cloud_server.testing.FakeServer` (an ASGI app fixture running in-process):

- `test_ws06_client_posts_self_utterance` (`test_contract_ws06_append.py`) — WS-06-style payload in the exact `UtterancePayload{speaker:"self"}` shape; server accepts and assigns seq. Locks the emit-path contract pinned in WS-00.
- `test_ws09_dispatcher_posts_tool_staged_with_staging_id` (`test_contract_ws09_append.py`) — `ToolStagedPayload` with computed `staging_id`; server accepts.
- `test_ws12_cloud_tool_posts_tool_result` (`test_contract_ws12_append.py`) — `ToolResultPayload` appended from a cloud-tool handler context.

### Contract 4 — `WS /calls/{call_id}/events/ws?from_seq=N`

Producer side (`test_ws_events_stream.py`) using `fastapi.testclient.TestClient.websocket_connect`:

- `test_ws_subscribe_replays_from_seq_then_streams_live` — pre-seed 3 envelopes; connect with `?from_seq=0`; receive 3; concurrently append a 4th; receive it live.
- `test_ws_subscribe_from_seq_N_skips_earlier` — pre-seed 5; connect `?from_seq=3`; receive only seq 4,5.
- `test_ws_replay_before_subscribe_ordering_invariant` — **core ordering guarantee** — 10 envelopes appended before connect, 10 appended after connect finishes replay; client receives exactly 20 envelopes in strict `seq` ascending order, no dups, no drops. Regression guard for the replay-then-subscribe boundary.
- `test_ws_scopes_to_call_id` — append to `c1` and `c2`; subscriber on `c1` never sees `c2`.
- `test_ws_client_disconnect_cleans_up_subscription` — connect, disconnect, check `SubjectBus` subscriber count drops to zero (no leak).
- `test_ws_frame_is_wire_compatible_json_envelope` — every frame `json.loads` → `EventEnvelope.model_validate` without error.

Consumer side — representative subscriber is WS-09 dispatcher and WS-16 dashboard live view:

- `test_ws09_dispatcher_can_build_state_from_ws_stream` (`test_contract_ws09_subscribe.py`) — TS/Node consumer uses WS-00 Zod schemas to parse incoming frames; builds `DispatcherState` that matches a reference state from fixture replay.

### Contract 5 — `seq` / persistence contract (invariant tests)

Standalone module `test_seq_invariants.py` — these are cross-cutting assertions that must hold across every append path (POST, internal-append from WS-02/WS-05/WS-07, WS-11/WS-12 handler).

- `test_seq_always_strictly_increasing_within_call_id` — randomized soak: 1000 appends across 5 call_ids via a mix of POST, internal-append, direct `log.append`; assert per-call seq sequences are dense `[1..N]` with no gaps.
- `test_every_appended_envelope_ends_up_in_sqlite` — 1000 randomized appends; assert SQLite `SELECT COUNT(*)` matches.
- `test_restart_within_test_preserves_seq_monotonic` — append 10 events; close log; re-open log on same SQLite file; append 10 more; assert last batch starts at seq 11.

---

## Mock contract (what this workstream PROVIDES to dependents)

At day 0.5, WS-01 ships `cloud_server/events/stub.py:InMemoryEventLog` — a deque + `asyncio.Event` implementation of `EventLogProtocol`. Dependents (WS-02, WS-05, WS-06, WS-07, WS-11, WS-12) import it to unblock before SQLite lands. Mock-contract tests verify that the stub is behaviorally indistinguishable from the real `PersistentEventLog` on every test that does not require persistence.

All mock-contract tests live in `cloud_server/tests/mock_contract/`. Each exists in two forms: (a) the test is shared between stub and real via parametrize (see Contract 1), and (b) at least one regression guard tests that a naive stub implementation *fails* the test — documenting the behavioral floor.

### Stub parity tests (shared with real via parametrize)

- `test_stub_satisfies_event_log_protocol` — `isinstance(stub, EventLogProtocol)` passes under `runtime_checkable` Protocol.
- `test_stub_append_assigns_monotonic_seq_per_call_id` — stub and real both produce `[1,2,3]` for 3 appends to same call_id.
- `test_stub_wait_for_events_replays_from_after_seq` — identical replay behavior to real.
- `test_stub_wait_for_events_scopes_to_call_id` — identical scoping.
- `test_stub_envelope_validation_matches_real` — stub rejects the same malformed envelopes as real (envelope with unknown `kind`, missing `call_id`, etc.).
- `test_stub_replay_then_live_has_no_gap` — same replay-then-live boundary invariant as Contract 4.

### Stub-specific smoke tests (dependent usage patterns)

One test per dependent, wired into their own test suite but depending only on the stub (so dependent CI does not need SQLite). All live under `cloud_server/tests/mock_contract/dependents/` and run in WS-01's CI as well so WS-01 breakages are caught before downstream PRs merge.

- `test_ws02_signaling_emits_call_started_ended_against_stub.py` — spin up WS-02 signaling handler with `InMemoryEventLog`; simulate first-peer-join → assert `call_started` envelope in the stub; simulate disconnect → assert `call_ended`.
- `test_ws05_topic_worker_subscribes_against_stub.py` — `TopicProjectionWorker.start("c1")` subscribes via `wait_for_events(kind="utterance")`; append 3 utterances; worker's internal queue sees all 3.
- `test_ws06_self_utterance_post_against_stub.py` — WS-06's `POST /calls/:id/events` client lands the utterance in the stub.
- `test_ws07_finalization_internal_append_against_stub.py` — WS-07's STT finalization path invokes `log.append(UtterancePayload{speaker:"peer"})` internally (not over HTTP); stub receives it.
- `test_ws11_tool_result_append_against_stub.py` — WS-11 cloud-tool handler calls `log.append(ToolResultPayload)`; stub accepts.
- `test_ws12_tool_result_append_against_stub.py` — WS-12 LLM-reasoning handler equivalent.

### Negative tests — the mock contract's floor

- `test_naive_stub_without_lock_fails_monotonicity` — a deliberately-broken alternate stub without the async lock is shown to fail `test_stub_append_assigns_monotonic_seq_per_call_id` under concurrent append. Guards against future "simplification" of the real impl dropping the lock.
- `test_stub_without_call_id_scoping_fails_partition` — deliberately-broken alt stub that mixes calls is shown to fail `test_stub_wait_for_events_scopes_to_call_id`. Guards against accidental scope regression.

### Mock-contract fixture file

`cloud_server/events/testing/fixtures.py` exports:

- `salmon_canonical_envelopes() -> list[EventEnvelope]` — the WS-06 salmon-script sequence as a Python list.
- `make_envelope(kind, call_id, **payload_kwargs) -> EventEnvelope` — envelope factory for parametrized tests.
- `InMemoryEventLogFactory` / `PersistentEventLogFactory` — both produce a fresh log per test (the latter with a tempfile SQLite).

These are what dependents import when they write their own mock-contract tests against WS-01.

---

## Integration tests

Integration tests live under `cloud_server/tests/integration/` and are invoked by `pytest cloud_server/tests/integration/`. They spin up the real FastAPI app via `TestClient` with a real (tempfile) SQLite. No external services; no network.

### Int-1 — WS-01 ↔ WS-00 (real schemas)

- `test_integration_real_schemas_from_ws00.py::test_every_payload_kind_round_trips_through_log` — for each of the 8 `*Payload` classes exported by `cloud_server/events/schemas.py`, build one envelope via `make_envelope`, `POST /calls/X/events`, `GET /calls/X/events`, assert the returned envelope `model_dump()` matches the original byte-identical.
- `test_integration_real_schemas_from_ws00.py::test_ws00_fixture_file_replays_through_log` — load `packages/api-types/fixtures/events.json`, append each entry to the log, assert `GET /calls/:id/events` returns them in original order.
- `test_integration_real_schemas_from_ws00.py::test_ts_produced_envelope_parses_server_side` — TypeScript test (separate file, `packages/api-types/__tests__/ws01-roundtrip.test.ts`) encodes an envelope via Zod, POSTs it to a running server (Python test fixture starts uvicorn in a subprocess, exposes URL via fixture), asserts `seq` returned. This is the cross-language wire test — catches schema drift across the Py↔TS boundary.

### Int-2 — WS-01 ↔ WS-02 (signaling writes call lifecycle events)

- `test_integration_ws02_call_started_ended.py::test_first_peer_join_appends_call_started` — mount WS-02 `register(app, event_log)`; open signaling WS as peer 1; immediately inspect `GET /calls/call_X/events` → expect one `call_started` envelope with correct `caller_id`.
- `::test_both_peers_disconnect_appends_call_ended` — two peers connect, both disconnect; `GET` returns `call_started` then `call_ended` with `reason="hangup"`.
- `::test_call_state_changed_is_derivable_from_log` — `build_call_summary` run against the log reports `status="ended"` matching the acceptance on R-02.
- `::test_concurrent_calls_do_not_interleave_seq` — start 3 signaling sessions concurrently (`call_a`, `call_b`, `call_c`); each ends with seq 2 in its own partition; no seq bleeds across call_ids.

### Int-3 — Replay-before-subscribe ordering with a mock consumer

- `test_integration_replay_then_subscribe.py::test_mock_consumer_sees_historical_then_live_in_order` — seed the log with 20 utterance envelopes; open a mock consumer (async task that collects from `wait_for_events(call_id, after_seq=0)` into a list); concurrently start appending 20 more envelopes; after all appends done, cancel the consumer; assert collected list length == 40 and seqs are exactly `[1..40]` strictly ascending.
- `::test_mock_consumer_with_nonzero_from_seq_does_not_see_earlier` — same setup but consumer subscribes with `after_seq=20`; collected list contains only seqs `[21..40]`.
- `::test_two_concurrent_consumers_each_see_full_stream` — two mock consumers on same call, different `after_seq`; neither misses nor duplicates.
- `::test_consumer_disconnect_during_replay_does_not_corrupt_log` — consumer cancels mid-replay; log's internal state (SubjectBus subscribers, lock state) is clean; new consumer can subscribe and sees the full stream.

### Int-4 — Projection end-to-end from the log

- `test_integration_projections.py::test_build_transcript_from_live_log_matches_fixture` — append the salmon canonical fixture via `POST /calls/salmon/events` one at a time; call `build_transcript("salmon")`; output matches the canonical expected transcript checked into the repo.
- `::test_build_tool_timeline_correlates_staging_ids_end_to_end` — append a staged→committed→result triple + a staged→discarded pair via HTTP; `build_tool_timeline` groups them correctly by `staging_id`.
- `::test_get_calls_id_endpoint_rebuilds_dashboard_view` — hits the consumer-facing `GET /calls/{id}` (R-23 acceptance); returns `{transcript, tool_timeline, summary}` — each subtree matches the corresponding `build_*` projection's direct output.

### Int-5 — Concurrent append under load

- `test_integration_load.py::test_100_appends_per_call_across_10_calls_concurrent` — 10 calls × 100 envelopes each, all POST'd concurrently. Total 1000 envelopes. Assert: (a) every call ends with seqs `[1..100]` exact, (b) SQLite row count == 1000, (c) wall-clock < 10s on dev laptop (perf smoke). Exercises the `asyncio.Lock`-per-call design under contention.

---

## Acceptance test

Single-command acceptance test that is the gate for WS-01 merging. Command: `pytest cloud_server/tests/acceptance/test_ws01_restart_persistence.py -v`.

### Test: restart-persistence round-trip (R-23 acceptance)

**`test_ws01_restart_persistence.py::test_kill_mid_call_restart_get_returns_all_events_in_seq_order`**

Autonomous script (no human interaction). Runs in one pytest invocation:

1. **Phase 1 — pre-restart:** Create a tempdir; start uvicorn in a subprocess with `--workers 1`, `DATABASE_URL=sqlite:///{tmpdir}/events.db`, bound to a random free port. Wait for `/health` to return 200 (with a sane timeout + poll loop; no sleep hacks).
2. **Phase 1 — append:** Over HTTP, append 50 envelopes across 2 call_ids (`call_a` gets 30 envelopes interleaving every kind; `call_b` gets 20). Record the returned seqs per call.
3. **Phase 1 — subscribe:** Open a `WS /calls/call_a/events/ws?from_seq=15` and drain; assert last 15 envelopes received in order.
4. **Phase 1 — mid-call kill:** While a third call `call_c` has `call_started` appended but not `call_ended`, send SIGKILL to the uvicorn subprocess. Do not allow graceful shutdown — this simulates crash.
5. **Phase 2 — restart:** Start a fresh uvicorn subprocess pointing at the same SQLite file; wait for `/health`.
6. **Phase 2 — replay-via-GET:** `GET /calls/call_a/events` → expect all 30 envelopes in seq order `[1..30]`, byte-identical payloads to pre-restart. Same for `call_b`.
7. **Phase 2 — incomplete call state:** `GET /calls/call_c/events` returns `call_started` only. `build_call_summary("call_c")` reports `status="failed"` (crash-recovery semantics per R-23).
8. **Phase 2 — append continues:** POST an additional envelope to `call_a`; returned seq == 31 (seq monotonicity survives the restart). GET confirms seq 31 appended.
9. **Phase 2 — subscribe replay-then-live:** Open a new `WS /calls/call_a/events/ws?from_seq=0`; assert all 31 envelopes received in order; append a 32nd live; assert received within 500ms.
10. **Cleanup:** SIGTERM the second uvicorn; remove tempdir.

No human interaction at any step. Pytest fixtures own subprocess lifecycle; `conftest.py` provides a `uvicorn_subprocess(port, db_path)` context manager that is used twice.

**Exit criteria:** test exits 0 only if all 10 phases pass; any deviation fails with a diagnostic diff (expected seq vs actual seq, missing envelope, etc.).

---

## Regression hooks

The primary regression vector is **WS-00 schema drift**. When WS-00 changes `EventEnvelope` or any `*Payload`, WS-01's contract tests must break loudly. The hooks below enforce this.

### H-1 — Schema version pin

- `cloud_server/events/schemas.py` exposes `SCHEMA_VERSION = "1"`.
- `WS-01 acceptance test` asserts `SCHEMA_VERSION == "1"` at module import; any bump to `"2"` forces WS-01 to re-run and re-sign its contract tests explicitly. CI script `scripts/check-schema-version.sh` diffs WS-00's version against what WS-01 was last green on; fails CI on mismatch until a maintainer acknowledges by bumping the pin.

### H-2 — Fixture-driven schema round trip

- `packages/api-types/fixtures/events.json` is WS-00's shipped reference fixture.
- `test_integration_real_schemas_from_ws00.py::test_ws00_fixture_file_replays_through_log` loads this file on every run. If WS-00 adds a field to any payload, the fixture updates, and this test either (a) silently passes (WS-01 correctly transparent to new fields) or (b) breaks with a useful Pydantic error at append time.
- `scripts/regenerate-fixtures.sh` — regenerates the fixture from WS-00's Pydantic model (opt-in); any change in WS-00's models produces a fixture diff committed in the same PR.

### H-3 — Payload coverage sentinel

- `test_payload_coverage_sentinel.py::test_every_payload_kind_is_round_tripped_in_contract_tests` — introspects `cloud_server/events/schemas.py` for every class ending in `Payload`; asserts each has a corresponding test in `test_integration_real_schemas_from_ws00.py::test_every_payload_kind_round_trips_through_log`. If WS-00 adds a `ToolDeferredPayload` (example), this sentinel fails immediately, forcing WS-01 to add a round-trip test for it. Prevents silent under-coverage when WS-00 extends the union.

### H-4 — TS/Python cross-language drift guard

- `packages/api-types/__tests__/ws01-roundtrip.test.ts` (cited in Int-1) does a TS-side Zod encode → HTTP POST → Python Pydantic validate → HTTP GET → TS Zod decode. Runs in CI on every PR. Fails fast if either side's schema mutates without the other following.
- `scripts/check-schema-parity.py` — structural diff of the Pydantic model fields vs. the Zod schema fields; runs pre-merge; fails if field names / optionality / literal-union members disagree.

### H-5 — Kind discriminator regression

- `test_kind_discriminator.py::test_envelope_kind_matches_payload_class` — for each kind in the `Literal[...]` union, asserts the corresponding payload class is the only valid one. If WS-00 renames a kind (`"utterance"` → `"utterance.finalized"`) or adds a new kind without updating the discriminator, WS-01's append path rejects it — this test catches the breakage at the contract layer, not at CP2 integration day (risk 2 in plan.md).

### H-6 — `staging_id` stability

- `test_staging_id_stable.py::test_staging_id_hash_unchanged_across_versions` — reference envelope with pinned inputs (`call_id="demo"`, `topic_id="t1"`, `tool="check_local_inventory"`, `args={"item":"salmon"}`); asserts computed `staging_id` is the constant `"a3f…"` checked into the test. If WS-00 changes the hash function, canonical-JSON rules, or input-order, this test breaks and forces an explicit coordination.

### H-7 — `EventLogProtocol` signature lock

- `test_protocol_signature_lock.py` — pins the exact inspect.Signature of `EventLogProtocol.append` and `.wait_for_events`. If any dependent adds/renames a parameter (common regression path: "let me add a `retain: bool` flag"), this test breaks before downstream code drifts.

### H-8 — Dependent mock-contract tests are part of WS-01 CI

As noted under Mock Contract: all `cloud_server/tests/mock_contract/dependents/*.py` run in WS-01's own CI pipeline. When WS-01 changes the `InMemoryEventLog` behavior, every dependent's smoke test re-runs, catching breakages before downstream PRs hit integration day.

---

## Autonomy notes

Every test in this plan is runnable by an agent with no human interaction. Concrete assurances:

### Process/port management
- Subprocess-based tests (acceptance, some integration) bind to **random free ports** via `socket.socket().bind(("127.0.0.1", 0))` + immediate release; port passed to uvicorn via `--port`. No hard-coded port, no port collisions in parallel CI.
- All subprocesses use `tempfile.TemporaryDirectory()` for SQLite DBs. No `/tmp/events.db` paths. Pytest fixtures tear down directories automatically on exit.
- Subprocess lifecycle owned by pytest fixtures using `subprocess.Popen` + `try/finally: proc.terminate()`, with a SIGKILL fallback after 5s. `conftest.py` centralizes this so no test leaks processes.

### Waiting / polling
- No `time.sleep(N)` in any test to "wait for the server to start". Use poll-loop on `/health` with a total timeout (default 10s) and a fast interval (50ms). On timeout, dump the subprocess stderr into the test failure message so an agent can diagnose.
- WebSocket tests use `TestClient.websocket_connect` (synchronous API backed by ASGI in-process) where possible to avoid networking. Subprocess WS tests use `websockets` with explicit `asyncio.wait_for(..., timeout=5.0)` on every recv.

### Determinism
- All timestamp-dependent assertions either (a) accept a time range or (b) freeze time via `freezegun` / `time_machine` fixture in the test. `ts_started` / `ts_ended` in fixture envelopes are hard-coded strings.
- Concurrency tests (monotonicity under concurrent append) use `asyncio.gather` with a fixed seed for the random delay jitter (if any). Same seed → same interleaving → reproducible failures.
- `staging_id` is a deterministic hash — no wall-clock or randomness input.
- SQLite `ORDER BY seq ASC` gives stable row order; no test relies on insertion-order happening to match seq order.

### Environment isolation
- Every test either uses `:memory:` SQLite or a pytest-scoped tempfile. No shared DB. Parallel pytest runs do not collide.
- No test calls out to real Google APIs, STT models, Cactus runtimes, OpenAI. WS-01 has no external dependencies; stubs are in-process.
- Environment variables set via `monkeypatch.setenv(...)` within fixtures; never mutated globally.

### Diagnostics on failure
- Every assertion uses rich messages (e.g., `assert seqs == expected, f"seq drift: got {seqs}, expected {expected}, db rows: {rows}"`).
- On acceptance-test failure, the failing phase + uvicorn stderr + `GET /calls/:id/events` output at that phase are attached to the pytest report as a single diagnostic block.
- Test names embed the behavior they verify, not implementation details — an agent reading pytest output can infer intent.

### Invocation
- One-command smoke: `pytest cloud_server/tests/unit cloud_server/tests/contract cloud_server/tests/mock_contract cloud_server/tests/integration cloud_server/tests/acceptance -v`. Runs the entire WS-01 test battery. Target wall-clock: <60s on dev laptop, <3min in CI.
- Per-layer commands also supported (`pytest cloud_server/tests/unit`, etc.) for fast iteration.
- TS-side tests: `pnpm --filter api-types test` covers H-4. Acceptance gate requires both green.

### CI hooks
- All tests run on every PR touching `cloud_server/events/**` or `packages/api-types/src/events.ts`. Git pre-commit hook runs the unit + contract layers (fast path). Pre-merge hook runs the full battery including acceptance.
