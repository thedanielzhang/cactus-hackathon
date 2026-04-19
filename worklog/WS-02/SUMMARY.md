**Status:** blocked

# WS-02 — Signaling + call lifecycle (real-impl, session-3 escalation)

## Session 3 update (2026-04-19T02:55Z) — BLOCKED, escalation-1

Phase-1.2 real-impl pass partially landed in session 2 (see files
listed below in the unchanged §Files reconciled). Session 3 ran the
`test-plan-design-ws-02.md` suite against the on-disk impl:

| Suite | Count | Result |
|---|---|---|
| `test_signaling_state.py` (U-1/U-2/U-3/U-4) | 25 | **25 passed / 0 failed** (0.04 s) |
| `test_signaling_contract.py` (C-1/C-3/C-4 + call-id isolation) | 9 | **9 passed / 0 failed** (0.07 s) |
| `test_signaling_acceptance.py` (two-peer ThreadPoolExecutor) | 1 | **hangs forever** — SIGKILL required |

State + contract are green. The acceptance hang is blocking the
workstreams.md §WS-02 acceptance signal.

### Root cause of the hang

`cloud_server/signaling/handler.py::_PeerChannel.queue` is an
`asyncio.Queue` bound to the event loop that first touched it. The
acceptance test drives two Starlette `TestClient` instances from a
`ThreadPoolExecutor` — each TestClient spins up its own anyio portal
and therefore its own event loop. Alice's outbound queue is bound to
loop L-A; bob's serve coroutine (running on L-B) calls
`alice_channel.enqueue()` for cross-peer broadcasts. `asyncio.Queue`
is not loop-safe: `put_nowait` from a foreign loop silently fails to
wake the `get()` waiter on the owning loop, so alice's writer task
sleeps forever, `receive_json` on both peers blocks forever, and the
test never completes.

The impl author's own docstring (handler.py:28-46) warns about
cross-coroutine WebSocket hazards, but the mitigation applied
(enqueue-over-direct-send) only addresses single-loop concurrency. The
multi-TestClient test harness introduces a second loop that the
mitigation does not cover.

### Recommended fix (in R-02 scope, ~6 LOC)

Swap `_PeerChannel.queue` from `asyncio.Queue` to `queue.Queue` (the
stdlib thread-safe primitive) and drive the reader via
`loop.run_in_executor(None, q.get)`. `enqueue` becomes loop-agnostic.
Full diff sketch + rationale in `worklog/WS-02/escalation-1.md`.
Contract tests (single loop) stay green; acceptance test starts
passing; I-1.4 "10 concurrent calls" integration test
(future coverage) is preemptively unblocked.

### Why this is blocked at my level

Session-3 dispatch prompt: "No code yourself." The fix is a production
change in `cloud_server/signaling/handler.py` — precisely the
impl-agent surface. The Agent tool listed in the dispatch prompt is
not loadable in this session (verified via repeated `ToolSearch`
probes returning no match). I cannot dispatch an impl agent. Therefore
escalating to team lead per Appendix A protocol.

### Session 3 iteration counter

Iterations used: **2** (iter-1 mocks + reconcile in prior sessions;
iter-2 is this verify dry-run). Cap 3 has one remaining.
Acceptance passed: **false** (hang).
Regression passed: **partial** — state + contract green, acceptance
hang.

### Escalations

- `worklog/WS-02/escalation-1.md` — cross-event-loop `asyncio.Queue`
  hang in `handler.py::_PeerChannel`. Recommended: option A
  (thread-safe `queue.Queue` + `run_in_executor(None, q.get)` reader).

---

## Prior-session content (unchanged below for audit trail)

# WS-02 — Signaling + call lifecycle (mocks-only pass, orphan reconcile)

Day-0.5 mocks-only pass for R-02 — publishes the `SignalingMsg`
discriminated union and a localhost FastAPI WebSocket echo stub that
unblocks WS-03 (WebRTC transport) to develop independently of the real
signaling handler. No event-log integration and no wscat acceptance in
this pass; those land in Phase 1.1.

This SUMMARY.md was authored as an **orphan reconciliation**: the prior
team-lead session crashed mid-dispatch after publishing the mocks but
before writing the summary. This pass verifies that every file
`worklog/WS-02/state.json` claims is on disk, imports cleanly, and runs
green against the existing test suites — then writes the missing summary.
No re-publishing was required; all mocks were already correct on disk.

## Files reconciled (all pre-existing; verified on disk)

### Published contracts (unchanged by this pass)
- `packages/api-types/src/signaling.ts` — Zod-twinned `SignalingMsg`
  discriminated union over `type ∈ {offer, answer, ice, peer_count,
  peer_joined, peer_left}`. Per-variant schemas exported
  (`OfferMsg`, `AnswerMsg`, `IceMsg`, `PeerCountMsg`, `PeerJoinedMsg`,
  `PeerLeftMsg`) plus the union schema `SignalingMsgSchema` and inferred
  type `SignalingMsg`. `RTCIceCandidateInitSchema` mirrors the browser
  shape structurally (no DOM-lib dependency) so the schema parses in
  Node. Type-level cross-check asserts the inferred Zod type exactly
  matches the published TS union shape from workstreams.md §WS-02.
- `packages/api-types/src/index.ts` — re-exports `./signaling.js`
  alongside the pre-existing `./events.js`, `./staging.js`, `./infer.js`,
  `./rest.js`.
- `packages/api-types/package.json` — already exposes the
  `"./signaling": "./src/signaling.ts"` subpath export.
- `cloud_server/signaling/__init__.py` — re-exports `create_stub_app`
  and `run_stub` as the public signaling package surface.
- `cloud_server/signaling/stub.py` — standalone FastAPI WebSocket relay
  at `/signaling/{call_id}` (default host/port `localhost:8765`).
  Behavior:
  - Per-call peer registry (max 2); third joiner closes with
    WebSocket code 4001 / reason `room_full` (U-1.6 contract).
  - On join: sends `{"type":"peer_joined"}` to the other peer, then
    `{"type":"peer_count","count":<1|2>}` to both.
  - On any other frame: blind-relays JSON verbatim to the other peer
    (U-3 contract).
  - On disconnect: sends `{"type":"peer_left"}` and an updated
    `peer_count` frame if a peer remains.
  - `GET /health` returns `{"status":"ok","role":"ws-02-stub"}` for
    WS-03's dev loop to smoke-check the stub.
  - Intentionally NOT wired to `EventLogProtocol` — no
    `call_started` / `call_ended` emission. Deferred to Phase 1.1.

## Dependency check — green

- **WS-00 upstream.** `cloud_server/events/schemas.py` and
  `packages/api-types/src/events.ts` on disk, 48/48 cloud_server tests
  pass, 30/30 api-types tests pass. The `SignalingMsg` union is
  deliberately orthogonal to the R-27 envelope schema (signaling frames
  are transport-layer and never enter the event log in this pass), so
  no WS-00 surface was touched.
- **WS-01 upstream.** `cloud_server/events/stub.py` on disk, exposes
  `EventLogProtocol` + `InMemoryEventLog`. WS-02 does NOT import or
  construct it in this pass — the stub is event-log-free by design so
  WS-03 can develop before WS-01's persistence ships. The Phase-1.1
  real handler is the consumer.

## Verification performed this reconciliation pass

- `ls` on every path in `state.json.mocks_published_at` → all five
  files present on disk with non-zero size.
- `pnpm --filter @cactus/api-types test` → `30/30` passing, duration
  ~334 ms. No regression against WS-00.
- `python -c "from cloud_server.signaling import create_stub_app;
  app = create_stub_app(); ..."` → imports cleanly, FastAPI app builds,
  routes include `/health` and `/signaling/{call_id}`.
- `pytest cloud_server/tests/ -q` → `48/48` passing (42 WS-00 + 6
  WS-01). WS-02 does not add pytest cases in mocks-only scope.
- `scripts/no-inline-events.sh` → `rc=1` due to an **upstream** hit in
  `cloud_server/tests/test_event_log_stub.py:47` (a `kind="utterance"`
  literal in a WS-01 test). Not in WS-02's R-02 surface; reported to
  team lead under "escalations" below, no action taken.

## Scope boundary — explicitly NOT done

Per the mocks-only pass brief:

- No `CallStartedPayload` / `CallEndedPayload` emission (needs
  `EventLogProtocol.append` wire-up; Phase 1.1).
- No `cloud_server.signaling.register(app, event_log)` mount helper
  with event-log integration; Phase 1.1.
- No three-peer rejection unit test, no `CallStateMachine` factoring,
  no relay unit tests from `test-plan-design-ws-02.md §U-1`/`§U-3`.
  Phase 1.1.
- No two-`wscat`-client acceptance (the workstreams.md §WS-02 signal).
  Phase 1.1.
- No `GET /calls/:id/events` projection smoke (requires WS-01's real
  persistence path + HTTP surface; Phase 1.2).

## In-WS design notes (no DEC bumps required)

These are local mocks-only choices inside the R-02 surface; none mutates
a published contract, `decisions.md` invariant, or another workstream's
surface.

1. **Zod `.strict()` on every variant.** Unknown keys on
   `offer`/`answer`/`ice`/`peer_count`/`peer_joined`/`peer_left`
   frames fail parse. Locks the wire format so a future additive field
   is a deliberate change, not an accidental drift.
2. **`RTCIceCandidateInitSchema` NOT strict.** ICE candidates are
   blind-forwarded and browser vendors have been known to add
   unofficial keys; we accept unknown fields so a future browser
   extension does not break parse.
3. **Close code `4001` + reason `"room_full"`** for third-joiner
   rejection. Matches the U-1.6 contract in
   `test-plan-design-ws-02.md`. Application-range code (4000-4999) —
   no collision with reserved WebSocket codes.
4. **Stub port `8765`.** Matches the dev URL pattern that WS-03 will
   hit (`ws://localhost:8765/signaling/<call_id>`). Non-privileged,
   not a common clash.
5. **Module-level `_PEERS` + `_LOCK`.** The stub is single-process
   single-worker by design; cooperative scheduling handles concurrency.
   Production handler (Phase 1.1) will factor state into a
   `CallStateMachine` class per the test plan.
6. **Signaling frame literals (`peer_joined` / `peer_left` /
   `peer_count`) live as module constants in `stub.py`.** They are NOT
   in the R-27 event-kind set, so `scripts/no-inline-events.sh` does
   not need to allowlist them — but keeping them as named constants
   makes the CI grep's intent explicit.

## Open followups

- **Phase 1.1 — real handler.** Factor `CallStateMachine` + `relay()`
  out of `stub.py`; wire `EventLogProtocol.append` for `call_started`
  (first-join) and `call_ended` (both-disconnect); mount under
  `register(app, event_log)`; land the U-1 / U-3 unit suite from
  `test-plan-design-ws-02.md`; run the two-`wscat`-client acceptance.
- **`make test-ws-02` target.** Not yet created — infrastructure-plan
  §runners defines the shape but there is no WS-02 suite to point at
  in mocks-only scope. Phase 1.1 adds it.

## Escalations to team lead

- **`scripts/no-inline-events.sh` rc=1 on WS-01 test file.**
  `cloud_server/tests/test_event_log_stub.py:47` inlines
  `kind="utterance"` in an `EventEnvelope` constructor call. This is
  a WS-01 responsibility (outside R-02), but it means the CI
  invariant is currently **red** on main. Flagging for the team lead
  to route to WS-01. WS-02 made no changes to this file.

## Iteration counter

Iterations used: **1** (prior session; this pass is reconciliation-only
and does not re-count).
Phase reached: **mocks-only** (reconciled). Real-impl pass deferred to
Phase 1.1.

Acceptance passed: **false** — by design; the mocks-only brief defers
the workstreams.md §WS-02 acceptance signal to Phase 1.1.
Regression passed: **true** (api-types vitest 30/30; cloud_server
pytest 48/48).
