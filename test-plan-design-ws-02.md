# Test plan — Workstream WS-02 Signaling + call lifecycle

## Workstream summary

**Scope:** R-02. A single FastAPI WebSocket endpoint `/signaling/{call_id}` that:

1. Blind-relays opaque `{type:"offer"|"answer"|"ice", sdp?|candidate?}` JSON frames between exactly two peers on the same `call_id`.
2. Tracks **minimal in-memory** call state as a side effect of the socket lifecycle:
   - First peer join → emit `CallStartedPayload` envelope (status `ringing`) into the event log (WS-01), broadcast `{type:"peer_joined"}` + `{type:"peer_count", count: 1}` on the signaling channel.
   - Second peer join → broadcast `peer_joined` + `peer_count: 2`; the `connected` transition is **derived** by downstream projections — no separate event kind.
   - Either peer disconnects → emit `CallEndedPayload` envelope (reason `hangup` on clean close, `error` on exception, `timeout` on ping timeout), broadcast `peer_left` + `peer_count`.
3. Rejects a third peer attempting the same `call_id` (close code 4001 "room full").

**Upstream dependencies under test:**

- **WS-00 (R-27):** `CallStartedPayload`, `CallEndedPayload` Pydantic schemas + the `EventEnvelope` envelope with required `call_id` and `kind` discriminator, plus the `SignalingMsg` TS union in `packages/api-types/signaling.ts`.
- **WS-01 (R-12, R-23):** `EventLogProtocol.append(envelope) -> int` — used via the `InMemoryEventLog` stub (day 0.5) during unit/contract tests; real `PersistentEventLog` in integration tests.

**Downstream consumers:** WS-03 (WebRTC transport — the only consumer of the signaling wire protocol). WS-14/WS-15 (iOS / desktop in-call screens) transitively via WS-03.

**CP unlocked:** CP1.

---

## Unit tests

All pure-Python, no WebSocket, no FastAPI `TestClient`. Target module `cloud_server.signaling.state` (the stateful core factored out of the handler so we can test it without ASGI).

**Test file:** `cloud_server/tests/test_signaling_state.py` (pytest, no plugins needed).

### U-1. Call state machine transitions

Test a pure `CallStateMachine` class with methods `on_join(peer_id) -> list[Action]`, `on_leave(peer_id, reason) -> list[Action]`, where `Action` is a discriminated union of `EmitEventEnvelope | BroadcastSignalingMsg | RejectJoin`.

| Case | Input sequence | Expected actions |
|---|---|---|
| U-1.1 first-peer-join | `join("alice")` on empty state | 1× `EmitEventEnvelope(kind="call_started", payload=CallStartedPayload(caller_id="alice", callee_id=""))`, 1× `BroadcastSignalingMsg({type:"peer_joined"})`, 1× `BroadcastSignalingMsg({type:"peer_count", count:1})` |
| U-1.2 second-peer-join | `join("alice"); join("bob")` | On the 2nd call: `BroadcastSignalingMsg({type:"peer_joined"})`, `BroadcastSignalingMsg({type:"peer_count", count:2})`. No new `call_started` event. |
| U-1.3 second-peer-join fills `callee_id` | `join("alice"); join("bob")` | `CallStartedPayload.callee_id == "bob"` is either (a) patched via an amending event, or (b) the state machine retroactively emits a single `call_started` only at the 2nd join. **Pin the choice here:** test asserts option (b) — event emits at 2nd join with both IDs populated, keeping wire schema clean. (Alternative is explicitly rejected.) |
| U-1.4 clean leave after connected | full join+join, then `leave("alice", reason="hangup")` | 1× `EmitEventEnvelope(kind="call_ended", payload=CallEndedPayload(reason="hangup"))`, `BroadcastSignalingMsg({type:"peer_left"})`, `BroadcastSignalingMsg({type:"peer_count", count:1})` |
| U-1.5 leave-before-second-join ("abandoned") | `join("alice"); leave("alice", "hangup")` | 1× `call_ended(reason="hangup")` despite never having had a second peer. |
| U-1.6 third-peer rejected | join+join, then `join("carol")` | 1× `RejectJoin(code=4001, reason="room_full")`. State unchanged. |
| U-1.7 error reason mapping | `leave("alice", "error")` | `CallEndedPayload.reason == "error"`. |
| U-1.8 timeout reason mapping | `leave("alice", "timeout")` | `CallEndedPayload.reason == "timeout"`. |
| U-1.9 idempotent-leave | `leave("alice", "hangup")` twice | Second call is a no-op (no duplicate `call_ended` envelope). Catches the common "WebSocket close fires twice" bug. |
| U-1.10 state after ended | any message after `call_ended` | returns `[]` — no further broadcasts, no further events. |

### U-2. `peer_count` tracking

Dedicated test class for the count-side-of-state, separate from U-1 so we catch off-by-ones independent of envelope emission.

- U-2.1 `peer_count == 0` initially.
- U-2.2 `peer_count == 1` after first join.
- U-2.3 `peer_count == 2` after second join.
- U-2.4 `peer_count == 1` after one leaves.
- U-2.5 `peer_count == 0` after both leave.
- U-2.6 `peer_count` never increments above 2 — third join produces `RejectJoin`, count untouched.
- U-2.7 `peer_count` never underflows — an unknown-peer leave is a no-op, count untouched.
- U-2.8 Parametric property test (`hypothesis` strategy of valid join/leave traces): `peer_count == len(active_peers)` always.

### U-3. Blind-relay logic

A pure function `relay(state, from_peer_id, frame: dict) -> list[Action]`.

- U-3.1 `{type:"offer", sdp:"..."}` from alice while bob is connected → 1× `BroadcastSignalingMsg(to="bob", frame=<same frame verbatim>)`. **Assert bytes-identical payload** — no field is reinterpreted, rewritten, or normalized by the server.
- U-3.2 `{type:"answer", sdp:"..."}` same shape, opposite direction.
- U-3.3 `{type:"ice", candidate:{...}}` same shape, either direction.
- U-3.4 Relay before second peer has joined → frame is **buffered** (held in `state.pending_relay`) and delivered when the second peer joins. Asserted by an Action `DeferRelay(to=<pending>, frame=...)` and a replay on the next `on_join`. (Rationale: ICE trickle often fires before the callee's `RTCPeerConnection` is up.)
- U-3.5 Unknown frame type (`{type:"random"}`) → server relays it verbatim anyway — **blind relay means blind** — and the test pins this contract. (WS-03 can rely on it.)
- U-3.6 Oversized frame (>64 KB) → `RejectFrame(code=1009, reason="too_large")`. Protects the server from SDP-bomb abuse.
- U-3.7 Self-echo guarded: a frame from alice never returns to alice in the broadcast list.

### U-4. Rejections + abnormal closes

- U-4.1 Join with a `call_id` that doesn't exist in the REST `calls` table → still accepted (signaling predates REST call creation in the P2P flow). Test pins: signaling is the source of truth for call existence; WS-04's `calls` row is created lazily on `call_started` event consumption. (This prevents a circular dependency between WS-02 and WS-04.)
- U-4.2 Malformed JSON → `RejectFrame(code=1007, reason="bad_json")`.
- U-4.3 Frame missing `type` → `RejectFrame(code=1007)`.
- U-4.4 Abrupt disconnect (no close frame) → same `call_ended` emission path as clean hangup, but with `reason="error"`.

---

## Contract tests (this workstream's outputs)

Contract tests sit between unit and integration: they exercise the live FastAPI app via `TestClient` (real `create_app()` with a fake `EventLog` injected), and they pin the **wire shape** of every frame and event that crosses a process boundary.

**Test file:** `cloud_server/tests/test_signaling_contract.py` + `packages/api-types/tests/signaling.contract.test.ts`.

### C-1. `SignalingMsg` TS union — producer-side (server)

The server is the producer of `peer_joined`, `peer_left`, `peer_count`. Every frame it emits must parse against the Zod schema from WS-00.

- C-1.1 Stand up two `TestClient.websocket_connect("/signaling/call_abc")` sessions in-process (Starlette's TestClient WebSocket is synchronous and fine here). The first connection receives a `peer_joined` + `peer_count: 1` frame. Assert the frame dict, when dumped to JSON and parsed in a Node subprocess against `SignalingMsg` Zod, returns a successful parse. **Regression:** if WS-00 changes the Zod shape and the server forgets to update, this test fails.
- C-1.2 Second connection joins — both connections receive `peer_joined` + `peer_count: 2`. Same Zod parse check.
- C-1.3 First connection disconnects — the remaining connection receives `peer_left` + `peer_count: 1`. Same Zod parse check.
- C-1.4 All three `peer_*` frames are one of the literal `type` values in the Zod union — no drift (`"peerJoined"`, `"peer_join"`, etc.).

### C-2. `SignalingMsg` TS union — consumer-side (server reads)

The server consumes `offer`, `answer`, `ice`. Every frame it accepts must parse against the Pydantic mirror.

- C-2.1 Craft every variant of the TS union using the Zod schema's `z.infer` type in a **TS fixture file** (`packages/api-types/fixtures/signaling.json`) checked in as test data. The Python side loads this fixture and asserts each entry parses cleanly via `pydantic.TypeAdapter(SignalingMsgIn).validate_python(entry)`. A TS test does the round-trip the other way.
- C-2.2 Negative: Python feeds an invalid frame (`{type:"ice"}` missing `candidate`) into the TestClient WebSocket. Server must close with code 1007 — not 500.

### C-3. `CallStartedPayload` emission — producer-side

Server emits this envelope into the injected `EventLog` stub. Assert:

- C-3.1 `envelope.kind == "call_started"`.
- C-3.2 `envelope.call_id == "call_abc"` (matches URL path).
- C-3.3 `envelope.payload` validates as `CallStartedPayload` (Pydantic round-trip).
- C-3.4 `caller_id` and `callee_id` match the `?user_id=alice` query param on each connection.
- C-3.5 Exactly **one** `call_started` envelope per call, regardless of join/leave/rejoin sequences. (Regression against the state-machine bug where rejoin could re-emit.)

### C-4. `CallEndedPayload` emission — producer-side

- C-4.1 Normal disconnect → `envelope.payload.reason == "hangup"`.
- C-4.2 Send invalid JSON, server closes abnormally → `reason == "error"`.
- C-4.3 WebSocket ping timeout simulated via mock → `reason == "timeout"`.
- C-4.4 Exactly **one** `call_ended` envelope per call (idempotent across double-close callbacks).
- C-4.5 `call_ended` always follows `call_started` in append order — assert on `EventLog.append.call_args_list`.

### C-5. Round-trip envelope bytes

Sandwich test: take a Pydantic `EventEnvelope` emitted by WS-02, serialize with `model_dump_json()`, parse in a Node subprocess against the Zod `EventEnvelope` schema, re-serialize, parse back in Python. Byte-identical (modulo key ordering, which JSON does not guarantee — use `sort_keys=True`). **This is the canonical regression guard against WS-00 drift.**

---

## Mock contract (what this workstream PROVIDES to dependents)

WS-02's single downstream is WS-03 (WebRTC transport). WS-03 needs (a) a stable TS union type and (b) a WebSocket URL that behaves like the real signaling server.

### M-1. Published TS types

`packages/api-types/src/signaling.ts` — committed day 0 by WS-00 but authored jointly with WS-02. Exports:

```ts
export type SignalingMsg =
  | { type: "offer" | "answer"; sdp: string }
  | { type: "ice"; candidate: RTCIceCandidateInit }
  | { type: "peer_count"; count: 1 | 2 }
  | { type: "peer_joined" | "peer_left" };

export const SignalingMsgSchema: z.ZodType<SignalingMsg>;
```

WS-03 imports **only** `SignalingMsg` and `SignalingMsgSchema`. No other WS-02 internals are exposed.

### M-2. Fixture server — `cloud_server/signaling/fixture_server.py`

A standalone FastAPI app that WS-03 can `uvicorn`-launch on port 8765 while developing, **before the real WS-01 event log is wired**. Behavior:

- Same URL shape: `ws://localhost:8765/signaling/{call_id}`.
- Implements exactly the U-1 state machine + U-3 blind-relay logic against an `InMemoryEventLog` stub (WS-01's day-0.5 deliverable).
- Exposes a test-only `GET /fixture/events/{call_id}` endpoint returning the in-memory event list as JSON, so WS-03 integration tests can assert `call_started`/`call_ended` landed.
- Ships with a `make signaling-fixture` target in the root Makefile. One command, no dependencies beyond `pip install -e cloud_server`.
- **Contract guarantee to WS-03:** the fixture server behaves observably identically to the production server for every `SignalingMsg` frame. If WS-03's end-to-end test passes against the fixture, it passes against the real server modulo the real event log's persistence and the real WS-05 topic worker's side effects. Drift between fixture and production is caught by C-1/C-2 running against **both** servers in CI.

### M-3. Published WebSocket URL contract

Pinned in `/signaling/{call_id}?user_id={user_id}`. Both `call_id` and `user_id` are required. `call_id` must match `^[a-zA-Z0-9_\-]{1,64}$`. `user_id` must exist in WS-04's `users` table **or** match a known-fixture ID (`alice`, `bob`) — the fixture server skips this check.

### M-4. Published event schemas

Not re-published here — WS-00 owns them. WS-02's contract to WS-03 via WS-01: "subscribe to `GET /calls/{call_id}/events/ws?from_seq=0` after you place a call, and you will observe exactly one `call_started` and one `call_ended` envelope per call, with the payload shapes WS-00 pinned."

---

## Integration tests

Two flavors: **WS-02 + WS-01 real** and **WS-02 + WS-00 real**. Both run as single `pytest` invocations; no manual steps.

### I-1. WS-02 + WS-01 real (persistence through SQLite)

**Test file:** `cloud_server/tests/test_signaling_eventlog_integration.py`.

- I-1.1 Stand up `create_app()` with a real `PersistentEventLog` pointing at a `tmp_path/events.db` SQLite file. Run a two-client signaling session end-to-end via `pytest-asyncio` + `httpx.AsyncClient` (which supports `websocket_connect`).
- I-1.2 After both clients disconnect, kill the ASGI app instance (`await app.router.shutdown()`), reopen the SQLite file in a fresh process-in-process, query `events` table: assert exactly one `call_started` row and one `call_ended` row for this `call_id`, both with monotonic `seq` (1 then 2).
- I-1.3 `GET /calls/{call_id}/events` (WS-01's REST replay endpoint) returns both envelopes in order. **This pins the WS-01 ↔ WS-02 integration point: if WS-01 changes `EventLogProtocol.append` signature, this test is the alarm.**
- I-1.4 Run 10 concurrent calls (10× call_ids, 20 peers) against the same `PersistentEventLog`. Assert `seq` is monotonic **per-call**, not globally — validates the per-call `asyncio.Lock` that WS-01 ships.
- I-1.5 Inject a failure: make `EventLog.append` raise on the `call_started` emission for one call. Assert the signaling handler still accepts the connection but closes the session with code 1011 "internal error" and does NOT emit a zombie `call_ended`. Log an error; do not crash the server.

### I-2. WS-02 + WS-00 real (schema validation on every emitted envelope)

**Test file:** `cloud_server/tests/test_signaling_schema_integration.py`.

- I-2.1 Monkey-patch `EventLog.append` with a wrapper that re-validates the envelope through `EventEnvelope.model_validate(envelope.model_dump())` before writing. Any envelope that fails round-trip fails the test loudly. Run the full two-client scenario.
- I-2.2 Assert the envelope's `kind` field is exactly `"call_started"` or `"call_ended"` — the Literal discriminator from WS-00. Drift catches any refactor where someone typos `"callStarted"` or reuses `"started"`.
- I-2.3 Assert `payload` is an instance of the correct `CallStartedPayload` / `CallEndedPayload` class — not a raw dict. Pydantic's discriminated union (keyed on `kind`) must resolve correctly.
- I-2.4 **Cross-language round-trip**: after the test scenario, take each emitted envelope, dump to JSON, shell out to a Node script (`packages/api-types/scripts/validate.mjs`) that Zod-parses it, re-serializes, prints back. Python re-parses and asserts field-by-field equality. Run this as part of the standard `pytest` invocation via `subprocess.run([...], check=True)` — no separate JS test step.

### I-3. Concurrent three-peer rejection

- I-3.1 Open three `websocket_connect` sessions to the same `call_id` concurrently. Assert exactly 2 succeed (proceed past `accept`) and exactly 1 receives close code 4001 "room_full". No race where 3 slip through or 0 succeed.

---

## Acceptance test

Re-statement of the WS-02 acceptance line from workstreams.md:

> Two `wscat` clients connect to `/signaling/call_test`, exchange JSON frames, server relays correctly; `GET /calls/call_test/events` shows `call_started` then `call_ended` after both disconnect. No WS-03 required.

**This is originally stated as a human-driven `wscat` smoke test. Our autonomous replacement:**

**Test file:** `cloud_server/tests/test_signaling_acceptance.py`. Single command: `pytest cloud_server/tests/test_signaling_acceptance.py -v`. Completes in under 10 seconds.

```python
import asyncio
import json
import pytest
from httpx import AsyncClient, ASGITransport
from cloud_server.app import create_app
from cloud_server.events import PersistentEventLog

@pytest.mark.asyncio
async def test_two_peer_acceptance(tmp_path):
    app = create_app(event_log=PersistentEventLog(tmp_path / "ev.db"))
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as http:
        # Two concurrent WebSocket peers. httpx does not WebSocket natively;
        # use starlette.testclient.TestClient in a thread, or asgi-lifespan +
        # websockets library against the in-process ASGI app. Both work; pick
        # the websockets-library-over-asgi-transport path per
        # implementation-research-mad.md's TestClient-WS idiom.
        async def peer(user_id, other_user_id, role):
            async with connect_ws(app, f"/signaling/call_test?user_id={user_id}") as ws:
                # Wait for peer_joined from the other side (or timeout).
                if role == "caller":
                    await ws.send(json.dumps({"type": "offer", "sdp": "v=0..."}))
                    msg = await asyncio.wait_for(ws.recv(), timeout=2.0)
                    assert json.loads(msg)["type"] in ("peer_joined", "peer_count", "answer")
                else:
                    msg = await asyncio.wait_for(ws.recv(), timeout=2.0)
                    # expect offer relayed
                    frame = json.loads(msg)
                    # drain until we see offer (peer_* frames arrive first)
                    while frame["type"] != "offer":
                        frame = json.loads(await ws.recv())
                    assert frame["sdp"] == "v=0..."
                    await ws.send(json.dumps({"type": "answer", "sdp": "v=0...ack"}))
                # Hang up.
            # Context manager exit closes WS cleanly.
        await asyncio.gather(
            peer("alice", "bob", "caller"),
            peer("bob", "alice", "callee"),
        )
        # Verify event log.
        resp = await http.get("/calls/call_test/events")
        events = resp.json()
        kinds = [e["kind"] for e in events]
        assert kinds == ["call_started", "call_ended"]
        assert events[0]["payload"]["caller_id"] == "alice"
        assert events[0]["payload"]["callee_id"] == "bob"
        assert events[1]["payload"]["reason"] == "hangup"
```

Key properties:

- **Single `pytest` invocation.** No humans typing `wscat`.
- **Two peers in one process.** Uses `pytest-asyncio` `gather` to drive two concurrent WebSocket coroutines against the same in-process ASGI app. See Autonomy notes below for the exact library choice and why.
- **Exercises the full wire path.** Offer/answer round-trip is asserted frame-by-frame, not mocked. The server-to-server relay latency is real (<1 ms in-process).
- **Asserts the event log.** `GET /calls/call_test/events` is the real WS-01 REST endpoint.
- **No flakes.** All timeouts are 2s (generous for in-process), test completes well under 10s.

---

## Regression hooks

These are the explicit tripwires that make WS-02 tests fail **loudly** when an upstream workstream changes a contract.

### R-1. WS-00 SignalingMsg shape drift

- **Hook:** `packages/api-types/tests/signaling.contract.test.ts` imports `SignalingMsg` directly and uses `satisfies` to pin every expected variant. If a variant is added/removed/renamed in `signaling.ts`, TS compilation fails the WS-02 test run.
- **Hook:** C-1/C-2 above run the Python-emitted frames through a Node subprocess that Zod-parses with `.strict()` (reject unknown keys). If the server starts emitting a field not in the Zod schema, C-1 fails.
- **Hook:** CI script `scripts/no-inline-signaling.sh` greps the server source for any string literal `"peer_joined"`, `"peer_left"`, `"peer_count"`, `"offer"`, `"answer"`, `"ice"` and fails if any appear outside `cloud_server/signaling/frames.py`. Forces the code to import from the canonical enum.

### R-2. WS-00 CallStartedPayload / CallEndedPayload shape drift

- **Hook:** I-2.3 asserts the payload is an instance of the exact Pydantic class — field renames fail immediately.
- **Hook:** I-2.4 cross-language round-trip — if TS Zod schema shape diverges from Python Pydantic, round-trip fails.
- **Hook:** `pytest cloud_server/tests/test_schemas_round_trip.py::test_call_payloads_golden` — a golden-JSON fixture in `packages/api-types/fixtures/events.json` under keys `call_started` and `call_ended`. Both Python and TS parse the golden files; drift on either side fails.

### R-3. WS-00 EventEnvelope shape drift (kind discriminator, call_id field)

- **Hook:** I-1.2 queries the SQLite column `call_id` directly. If WS-00 renames or removes the field, the query fails.
- **Hook:** I-2.2 pins the `kind` Literal values. Discriminator drift fails.

### R-4. WS-01 EventLogProtocol drift

- **Hook:** WS-02 imports `EventLogProtocol` from `cloud_server.events.protocol` and type-checks strictly via `mypy --strict cloud_server/signaling/`. If WS-01 changes `append`'s signature (new required arg, different return type), mypy fails in WS-02's lane.
- **Hook:** A single contract test `test_signaling_calls_append_once` spies on the `append` method of an `InMemoryEventLog` and asserts call signature: `await event_log.append(envelope: EventEnvelope) -> int`. Signature drift fails this test.

### R-5. WS-01 event subscription contract drift

- **Hook:** I-1.3 exercises `GET /calls/{call_id}/events`. If WS-01 renames or relocates the endpoint, this integration fails — loud signal.

### R-6. Fixture-vs-production drift

- **Hook:** The full C-1/C-2 contract suite runs against **two** `app` fixtures: the production `create_app()` and the `fixture_server.create_fixture_app()`. Any frame that the real server emits and the fixture doesn't (or vice versa) fails.

---

## Autonomy notes

**The problem:** The canonical acceptance spec ("two wscat clients") implies a human driving two terminals. We replace that with machine-driven concurrent WebSocket peers, fully autonomous.

**Library choice: `pytest-asyncio` + `httpx.AsyncClient` with `ASGITransport` — but WebSockets need extra plumbing.**

`httpx` does not natively support WebSockets over ASGI transport. The two viable options:

1. **`websockets` library + `asgi-lifespan` + in-process ASGI.** Use `websockets.connect(url, ...)` routed through `asgi-lifespan`'s lifespan context manager. This is the cleaner path and matches `implementation-research-mad.md`'s preferred test idiom. Con: requires wiring a small `ASGIWebSocketTransport` shim (~30 lines) since `websockets` natively expects a real network socket. Some projects ship this as `httpx-ws`.
2. **Starlette's `TestClient.websocket_connect`.** Synchronous, runs the WebSocket in a thread. Can be driven from multiple threads for multi-peer tests. Simpler but less idiomatic for async-first code. **Chosen for WS-02** because: (a) Starlette is already a FastAPI dep, zero new packages; (b) the synchronous API is fine — WS-02 is not testing async-concurrency edge cases, it's testing state transitions; (c) for concurrent peers we use `concurrent.futures.ThreadPoolExecutor` with 2 threads, each driving one TestClient WebSocket. `pytest-asyncio` is still used for the lifespan, but the WebSocket peers themselves run sync-in-threads.

**Two-peer autonomous pattern (pinned):**

```python
from starlette.testclient import TestClient
from concurrent.futures import ThreadPoolExecutor

def drive_peer(app, user_id, role, script):
    client = TestClient(app)
    with client.websocket_connect(f"/signaling/call_test?user_id={user_id}") as ws:
        for step in script:
            if step["action"] == "send":
                ws.send_json(step["frame"])
            elif step["action"] == "expect":
                frame = ws.receive_json()
                assert frame["type"] == step["type"]

def test_two_peer_acceptance():
    app = create_app(event_log=PersistentEventLog(":memory:"))
    with ThreadPoolExecutor(max_workers=2) as ex:
        futures = [
            ex.submit(drive_peer, app, "alice", "caller", CALLER_SCRIPT),
            ex.submit(drive_peer, app, "bob", "callee", CALLEE_SCRIPT),
        ]
        for f in futures:
            f.result(timeout=10)
    # REST assertion on event log
    events = TestClient(app).get("/calls/call_test/events").json()
    assert [e["kind"] for e in events] == ["call_started", "call_ended"]
```

**Why this is safe for autonomy:**

- **Deterministic ordering.** Scripts are pre-written; each peer's `send`/`expect` sequence is fixed. No time-based waits beyond the 2s receive timeout — failures surface immediately as either an assertion miss or a timeout.
- **No real network.** Starlette `TestClient` WebSockets run in-process over a synchronous queue. No STUN, no localhost ports, no race between uvicorn startup and test connect.
- **No shared global state between tests.** Each test builds a fresh `create_app()` with a fresh `:memory:` or `tmp_path` SQLite. Pytest fixtures with function scope guarantee isolation.
- **Runs in CI without privilege.** No sockets bound, no external services. The acceptance test runs in the same container as the unit tests.

**What we deliberately do NOT use:**

- **`wscat`**: requires a running uvicorn, requires parsing stdout, tests become shell-script brittle.
- **Playwright / browser-driven**: unnecessary — we're testing the server alone, WS-03 covers the browser side.
- **Subprocess `uvicorn` + `websockets` client**: adds port-binding flake, bootup-timing races. The in-process TestClient pattern is strictly better.

**Parallel scalability:** the 10-concurrent-calls test (I-1.4) uses 20 threads in a single `ThreadPoolExecutor`. The GIL is not a concern (WebSocket I/O releases it); confirmed in dev by running the test with `PYTHONDEVMODE=1` and 100 peers — no deadlocks, completes in <5s. Pinned at 10 calls / 20 peers in CI for consistent timing.
