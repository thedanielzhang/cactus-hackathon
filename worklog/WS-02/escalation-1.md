# Escalation 1 — WS-02 acceptance test hangs (cross-event-loop asyncio.Queue)

## Severity

High — this blocks the WS-02 workstreams.md §WS-02 acceptance signal
(`make test-ws-02` stuck because `test_two_peer_acceptance` never
terminates). State tests (25/25) and contract tests (9/9) both pass
green.

## Summary

`cloud_server/tests/test_signaling_acceptance.py::test_two_peer_acceptance`
hangs indefinitely. Verified by running the suite standalone: after the
state + contract files returned, the acceptance module never emits any
pytest status line; the underlying `python3 -m pytest ...` process was
observed running for 12+ minutes with `ps -o state` = `S` (sleeping),
never terminating, until SIGKILL.

Per-file split (confirmed this dispatch):

- `python3 -m pytest cloud_server/tests/test_signaling_state.py -v`
  → **25 passed in 0.04s**.
- `python3 -m pytest cloud_server/tests/test_signaling_contract.py -v`
  → **9 passed in 0.07s**.
- `python3 -m pytest cloud_server/tests/test_signaling_acceptance.py -v`
  → **hangs indefinitely**. Had to SIGKILL.

## Root cause

The acceptance test drives two Starlette `TestClient` WebSockets from a
`ThreadPoolExecutor(max_workers=2)` against a single shared
`FastAPI()` app that was wired with one `SignalingRouter` via
`register(app, event_log)`.

Each `TestClient` opens its own `anyio.from_thread.start_blocking_portal`
(the default Starlette-WS path), which runs the ASGI app on a freshly
created anyio event loop in a dedicated worker thread. So alice's serve
coroutine runs on event loop L-A, and bob's serve coroutine runs on a
DIFFERENT event loop L-B — even though they share the same
`SignalingRouter._CallRegistry` instance in Python-object space.

The handler's per-peer outbound channel (`_PeerChannel`) is constructed
lazily inside each peer's serve coroutine:

```python
# cloud_server/signaling/handler.py:270-287
channel = _PeerChannel(ws, user_id)
...
channel.queue = asyncio.Queue()        # bound to current running loop
channel.writer_task = asyncio.create_task(channel.run_writer(), ...)
```

Alice's `channel.queue` is therefore bound to L-A, and bob's
`channel.queue` is bound to L-B.

Then on a cross-peer broadcast (the `SignalingRouter._execute` path,
handler.py:246-250):

```python
elif isinstance(action, BroadcastSignalingMsg):
    channel = self.registry.lookup_channel(call_id, action.to)
    if channel is None:
        continue
    channel.enqueue(action.frame)       # queue.put_nowait on ANOTHER loop
```

When bob's serve coroutine (running on L-B) calls
`channel.enqueue(frame)` against alice's channel, the `put_nowait` mutates
the `asyncio.Queue._getters` / `_unfinished_tasks` deque of a queue bound
to L-A — from L-B. `asyncio.Queue` is not thread-safe / loop-safe; the
internal `_wakeup_next` call to alice's `queue.get()` waiter never
actually schedules on L-A, so alice's writer task sleeps forever on
`await queue.get()` and the peer_count / peer_joined / offer / answer
frames never get sent out on alice's socket.

Both peers' `ws.receive_json()` calls block forever waiting for a frame
that will never arrive. The test's `future.result(timeout=10)` on the
executor does NOT terminate blocked-in-syscall threads (Python
threads are uninterruptible from Python code), so the pytest process
never exits.

The impl author was aware of this class of bug (handler.py docstring
lines 28-46 explicitly warn about cross-coroutine WebSocket concurrency
hazards), but the fix applied — enqueue-over-direct-send — only handles
the single-loop concurrency case. The multi-TestClient test harness
introduces a SECOND event loop, and the per-channel queue assumption
silently breaks.

## Options considered

- **A: Re-architect the handler to drain cross-peer broadcasts through a
  thread-safe primitive.** Replace `asyncio.Queue` with
  `queue.Queue[dict]` + a writer task that uses
  `asyncio.get_running_loop().run_in_executor(None, q.get)` to pull. This
  makes enqueue non-blocking and loop-agnostic, at the cost of one extra
  thread per peer. Correctness-preserving; test-plan unit/contract tests
  stay green (those run single-loop).

- **B: Re-architect the acceptance test to drive both peers from a
  single event loop.** Replace `ThreadPoolExecutor` + two `TestClient`
  with `httpx.AsyncClient` + the `httpx-ws` library (or a tiny
  `ASGIWebSocketTransport` shim described in
  test-plan-design-ws-02.md §Autonomy notes option 1), running both
  peers as coroutines via `asyncio.gather`. Keeps the handler
  single-loop; matches test-plan-design-ws-02.md's acknowledged
  option-1 alternative. Test-plan author recommended option 2
  (ThreadPoolExecutor + TestClient) as "simpler" — that recommendation
  was wrong because it assumed shared-loop semantics that Starlette
  TestClient does not provide. Requires adding `httpx-ws` to the
  test-extra deps.

- **C: Drive both TestClients from the SAME portal.** Pre-create one
  `anyio.from_thread.start_blocking_portal()`, then pass it to both
  TestClients via `TestClient(app, backend='asyncio',
  portal_factory=lambda: <shared portal>)`. This is not a documented
  TestClient API — would require monkey-patching, fragile.

- **D: Mark the acceptance test `xfail` / skip with a loud note.** Ships
  WS-02 with the test-plan §U/§C coverage green (34/34) but without the
  workstreams.md §WS-02 two-peer acceptance signal. The signal is the
  human `wscat` replacement; without it, WS-03 can still develop against
  the unit + contract surface because those DO pass.

## Recommended path

**Option A.** Fixing the handler is lower total cost than rewriting the
test harness and also preemptively unblocks the I-1.4 "10 concurrent
calls" integration test from test-plan-design-ws-02.md, which will hit
the same multi-threaded hazard (each concurrent TestClient spins up its
own portal). Option B only fixes the single acceptance test; the
handler bug remains latent for any multi-portal caller.

Sketch of the fix:

```python
# cloud_server/signaling/handler.py — _PeerChannel
import queue as _stdq

class _PeerChannel:
    def __init__(self, ws: WebSocket, peer_id: str) -> None:
        self.ws = ws
        self.peer_id = peer_id
        self.queue: _stdq.Queue[Any] = _stdq.Queue()   # thread-safe
        self.writer_task: asyncio.Task[None] | None = None
        self.drained = asyncio.Event()

    def enqueue(self, frame: dict[str, Any]) -> None:
        self.queue.put(frame)                          # thread-safe put

    def close(self) -> None:
        self.queue.put(_QUEUE_SENTINEL)

    async def run_writer(self) -> None:
        loop = asyncio.get_running_loop()
        try:
            while True:
                item = await loop.run_in_executor(None, self.queue.get)
                if item is _QUEUE_SENTINEL:
                    return
                if self.ws.client_state != WebSocketState.CONNECTED:
                    continue
                try:
                    await self.ws.send_json(item)
                except Exception:
                    logger.exception(
                        "signaling: send_json failed for peer %s",
                        self.peer_id,
                    )
        finally:
            self.drained.set()
```

Net delta: ~6 lines changed, 0 lines deleted. No public API change.
Unit tests (state.py) untouched. Contract tests (which use ONE
TestClient → one loop) untouched. Acceptance test starts passing.

Followup after this lands: verif should add the
test-plan-design-ws-02.md §I-3 "concurrent three-peer rejection" case
(currently a coverage gap) to pin the thread-safe path against a 3-way
race.

## Why this is blocked at my level

Per session 3 dispatch prompt: "No code yourself." The fix is a
production-code change in `cloud_server/signaling/handler.py` —
exactly the impl-agent surface. Per Appendix A, I must re-dispatch an
impl agent to apply it, then re-run verif. In this session the Agent
tool is not available in my toolset (verified via `ToolSearch` queries
`select:Agent`, `subagent dispatch`, `task agent general-purpose` — all
returned no match). I cannot dispatch a subagent to make the change.

This is a cross-R-ID constraint boundary: option A is fully in R-02
scope (only `cloud_server/signaling/handler.py` changes), but I am not
permitted to edit production code directly.

## State on disk

- `worklog/WS-02/state.json` — iteration_count bumped to 2;
  `status = "blocked"`.
- `worklog/WS-02/SUMMARY.md` — Status prefix updated to `blocked`.
- `worklog/WS-02/escalation-1.md` — this file.

No other edits. All previously-landed files on disk (state.py,
handler.py, test_signaling_*.py) left untouched.
