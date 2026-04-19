"""Production FastAPI WebSocket handler for `/signaling/{call_id}` (R-02, WS-02).

This is the real-impl Phase-1.2 surface. It composes:

  - `CallStateMachine` (cloud_server.signaling.state) — the pure logic
    layer. Decides what envelopes to emit and what frames to broadcast.
  - `EventLogProtocol.append` (cloud_server.events.stub) — persists
    `call_started` / `call_ended` envelopes for projections / dashboard.
  - One `WebSocket` connection per peer, each with its own outbound
    `asyncio.Queue` + writer task.

The mocks-only `cloud_server/signaling/stub.py` is kept on disk for
WS-03's pure-relay dev loop (it has no event-log dependency); the real
handler exposed here is what the cloud `create_app()` factory mounts in
production.

Public surface:
  - `register(app, event_log)` — mount `/signaling/{call_id}` and
    `GET /calls/{call_id}/events` on `app`. WS-02's caller does this
    inside `cloud_server.app.create_app` (or whichever composition root
    is in scope).
  - `SignalingRouter` — the per-process registry of live calls.

Architectural pin: each peer owns an outbound queue + a writer task that
drains it and calls `ws.send_json` from the same coroutine that owns the
WebSocket. Cross-peer broadcasts enqueue (synchronous, never awaits)
rather than calling `target.send_json` directly. This avoids two
hard-to-debug failure modes Starlette + anyio's TestClient surfaces:

  1. **Cross-coroutine WebSocket sends are not concurrency-safe.**
     Starlette's `WebSocket.send` mutates `application_state` and pushes
     to a single anyio memory channel. Two coroutines pushing to the
     same WebSocket can interleave the state mutation; in the TestClient
     specifically, this manifests as the second `send_json` hanging
     forever after the first succeeds.
  2. **Cancellation propagates into the disconnecting peer's finally.**
     When peer-bob disconnects, anyio cancels his `_run` task. If bob's
     finally block then awaits `target.send_json` to peer-alice
     directly, the cancellation can fire mid-await, dropping the second
     and subsequent broadcasts. Routing through alice's own writer task
     means alice's broadcasts run on alice's task, which is still alive.

Per-process state (`SignalingRouter`) is intentional: signaling is a
single-process single-worker dev/demo concern. Multi-worker scaleout
would require pulling the state into Redis or similar; that's deferred
beyond the hackathon.
"""

from __future__ import annotations

import asyncio
import json
import logging
import queue as _stdq
from typing import Any

from fastapi import FastAPI, Query, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse
from starlette.websockets import WebSocketState

from cloud_server.events.schemas import EventEnvelope
from cloud_server.events.stub import EventLogProtocol
from cloud_server.signaling.state import (
    Action,
    BroadcastSignalingMsg,
    CallStateMachine,
    DeferRelay,
    EmitEventEnvelope,
    MAX_FRAME_BYTES,
    RejectFrame,
    RejectJoin,
)

logger = logging.getLogger(__name__)


# Sentinel placed on a peer's outbound queue to signal the writer task
# to exit (the peer is leaving). Using `None` keeps the queue typed as
# `dict | None` without inventing a marker class.
_QUEUE_SENTINEL: object = object()


# --------------------------------------------------------------------
# Per-peer outbound channel — owns one WebSocket's send side.
# --------------------------------------------------------------------


class _PeerChannel:
    """One peer's outbound queue + writer task.

    `enqueue` is synchronous (queue.put_nowait); the writer task awaits
    `queue.get()` and pushes to the WebSocket. Bob's coroutine can
    safely enqueue to alice's channel without ever touching alice's
    WebSocket directly.
    """

    def __init__(self, ws: WebSocket, peer_id: str) -> None:
        self.ws = ws
        self.peer_id = peer_id
        # Thread-safe stdlib queue rather than asyncio.Queue: cross-peer
        # broadcasts in the multi-TestClient acceptance harness run on a
        # different event loop than the target peer's writer task. The
        # writer pulls via loop.run_in_executor so the get() blocks in a
        # worker thread instead of on the event loop. Enqueue is a
        # thread-safe put_nowait on the stdlib queue, loop-agnostic.
        # See DEC-019 / worklog/WS-02/escalation-1.md.
        self.queue: _stdq.Queue[Any] = _stdq.Queue()
        self.writer_task: asyncio.Task[None] | None = None
        # Set when the writer task has fully drained + exited; awaited
        # by the leave path so we know all pending frames flushed before
        # the peer is removed from the registry.
        self.drained = asyncio.Event()

    def enqueue(self, frame: dict[str, Any]) -> None:
        """Synchronously queue a frame for the writer task to send.

        Safe to call from any coroutine on any event loop — never
        awaits, never raises on a closed connection (the writer task
        handles the closed-WebSocket case). Thread-safe because the
        underlying queue is stdlib `queue.Queue`.
        """
        try:
            self.queue.put_nowait(frame)
        except _stdq.Full:  # pragma: no cover — unbounded queue
            logger.warning(
                "signaling: outbound queue full for peer %s (dropping frame)",
                self.peer_id,
            )

    def close(self) -> None:
        """Signal the writer task to drain remaining frames and exit."""
        self.queue.put_nowait(_QUEUE_SENTINEL)

    async def run_writer(self) -> None:
        """Writer loop. Sends each queued frame; exits on sentinel.

        The blocking `queue.get()` runs in the default executor so the
        event loop isn't pinned waiting for cross-thread enqueues.

        Errors from `send_json` (typically a closed WebSocket) are
        swallowed and logged — the leave path runs regardless of writer
        success.
        """
        loop = asyncio.get_running_loop()
        try:
            while True:
                item = await loop.run_in_executor(None, self.queue.get)
                if item is _QUEUE_SENTINEL:
                    return
                if self.ws.client_state != WebSocketState.CONNECTED:
                    # Drain remaining items but do not attempt to send.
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


# --------------------------------------------------------------------
# Per-call live registry.
# --------------------------------------------------------------------


class _CallRegistry:
    """Per-call state machine + per-peer outbound channels.

    The registry lock guards the add/remove transitions (so we never
    half-mutate during a concurrent join/leave). Frame relays do not
    take the lock — `enqueue` is non-awaiting and the channel object's
    own queue is asyncio-safe.
    """

    def __init__(self) -> None:
        self.calls: dict[str, CallStateMachine] = {}
        self.channels: dict[str, dict[str, _PeerChannel]] = {}
        self.lock = asyncio.Lock()

    def get_or_create_state(self, call_id: str) -> CallStateMachine:
        if call_id not in self.calls:
            self.calls[call_id] = CallStateMachine(call_id=call_id)
            self.channels[call_id] = {}
        return self.calls[call_id]

    def attach(
        self, call_id: str, peer_id: str, channel: _PeerChannel
    ) -> None:
        self.channels[call_id][peer_id] = channel

    def detach(self, call_id: str, peer_id: str) -> _PeerChannel | None:
        return self.channels.get(call_id, {}).pop(peer_id, None)

    def lookup_channel(
        self, call_id: str, peer_id: str
    ) -> _PeerChannel | None:
        return self.channels.get(call_id, {}).get(peer_id)


# --------------------------------------------------------------------
# Top-level router.
# --------------------------------------------------------------------


class SignalingRouter:
    """Top-level handler exposing the FastAPI mount points."""

    def __init__(self, event_log: EventLogProtocol) -> None:
        self.event_log = event_log
        self.registry = _CallRegistry()
        # In-memory per-call event mirror: every envelope we append to
        # the event log is also kept here so `GET /calls/:id/events`
        # works even when the underlying `EventLogProtocol` is the
        # mocks-only `InMemoryEventLog` (which has no read API yet —
        # only `wait_for_events` async generator). When WS-01's real
        # `PersistentEventLog` ships, this mirror becomes redundant
        # (the projection reads from SQLite) but harmless.
        self.event_mirror: dict[str, list[EventEnvelope]] = {}

    # ---- side-effect executor -------------------------------------

    async def _execute(
        self,
        call_id: str,
        actions: list[Action],
    ) -> tuple[int | None, str]:
        """Execute a list of actions returned by the state machine.

        Broadcast actions enqueue to the target peer's `_PeerChannel`
        (non-awaiting, never blocks). Emit actions await the event-log
        append (which IS allowed to await — it's the producer's own
        responsibility, not a cross-peer concern).

        Returns `(close_code, close_reason)` — non-None code if the
        sender's socket was instructed to close (RejectJoin /
        RejectFrame); else `(None, "")`.
        """
        close_code: int | None = None
        close_reason: str = ""
        for action in actions:
            if isinstance(action, EmitEventEnvelope):
                try:
                    await self.event_log.append(action.envelope)
                except Exception:
                    logger.exception(
                        "signaling: event_log.append failed for call %s",
                        call_id,
                    )
                else:
                    self.event_mirror.setdefault(call_id, []).append(
                        action.envelope
                    )
            elif isinstance(action, BroadcastSignalingMsg):
                channel = self.registry.lookup_channel(call_id, action.to)
                if channel is None:
                    continue
                channel.enqueue(action.frame)
            elif isinstance(action, RejectJoin):
                close_code = action.code
                close_reason = action.reason
            elif isinstance(action, RejectFrame):
                close_code = action.code
                close_reason = action.reason
            elif isinstance(action, DeferRelay):
                # Pure marker for the test plan; nothing to do at I/O
                # time — the state machine already buffered the frame
                # and will replay it on the next on_join.
                continue
        return close_code, close_reason

    # ---- WebSocket entry point ------------------------------------

    async def serve(
        self, ws: WebSocket, call_id: str, user_id: str
    ) -> None:
        await ws.accept()

        channel = _PeerChannel(ws, user_id)

        # Reserve the slot under the registry lock so two concurrent
        # joiners cannot both observe `len(peers) == 1` and both pass
        # the capacity check.
        async with self.registry.lock:
            state = self.registry.get_or_create_state(call_id)
            join_actions = state.on_join(user_id)
            # If the state machine rejected the join, close before we
            # ever insert the channel into the registry.
            for a in join_actions:
                if isinstance(a, RejectJoin):
                    await ws.close(code=a.code, reason=a.reason)
                    return
            self.registry.attach(call_id, user_id, channel)
            channel.writer_task = asyncio.create_task(
                channel.run_writer(), name=f"signaling-writer-{call_id}-{user_id}"
            )

        # Execute the broadcast/emit actions returned by on_join. We do
        # this OUTSIDE the registry lock so a slow append does not
        # block other joiners. Broadcasts enqueue (non-awaiting); emits
        # await the event-log append.
        await self._execute(call_id, join_actions)

        leave_reason: str = "hangup"
        try:
            while True:
                # Read raw text first so we can:
                #   1. enforce the 64 KiB cap (U-3.6) before json.loads,
                #   2. produce a clean RejectFrame on bad JSON (U-4.2).
                raw = await ws.receive_text()
                if len(raw.encode("utf-8")) > MAX_FRAME_BYTES:
                    await ws.close(code=1009, reason="too_large")
                    leave_reason = "error"
                    return
                try:
                    frame: Any = json.loads(raw)
                except (json.JSONDecodeError, ValueError):
                    await ws.close(code=1007, reason="bad_json")
                    leave_reason = "error"
                    return

                actions = state.on_frame(user_id, frame)
                close_code, close_reason = await self._execute(
                    call_id, actions
                )
                if close_code is not None:
                    await ws.close(code=close_code, reason=close_reason)
                    leave_reason = "error"
                    return
        except WebSocketDisconnect:
            leave_reason = "hangup"
        except Exception:
            logger.exception(
                "signaling: handler error in %s/%s", call_id, user_id
            )
            leave_reason = "error"
        finally:
            # Tear-down sequence:
            #   1. Detach the leaving peer from the registry under the
            #      lock so a concurrent third-peer join doesn't slip
            #      into the freed slot before we have broadcast peer_left.
            #   2. Run the state machine's leave path.
            #   3. Execute the leave actions — broadcasts go onto the
            #      remaining peers' queues, the call_ended emit awaits
            #      the event log.
            #   4. Close + drain the leaver's own outbound queue. We
            #      hand the queue our own sentinel so any pending frames
            #      addressed to the leaver (e.g., a peer_count broadcast
            #      that arrived after our disconnect handshake started)
            #      are discarded cleanly.
            #
            # Using `asyncio.shield` around step 3 is NOT needed because
            # broadcasts enqueue (non-awaiting) — the cancellation
            # propagation that broke the previous direct-send impl
            # never enters the await scheduler here.
            async with self.registry.lock:
                self.registry.detach(call_id, user_id)
                leave_actions = self._call_state_or_none(call_id)
                actions: list[Action]
                if leave_actions is None:
                    actions = []
                else:
                    actions = leave_actions.on_leave(
                        user_id,
                        reason=leave_reason,  # type: ignore[arg-type]
                    )
            await self._execute(call_id, actions)
            channel.close()
            try:
                # Bound the wait so a stuck writer doesn't pin the
                # request thread forever.
                await asyncio.wait_for(channel.drained.wait(), timeout=2.0)
            except asyncio.TimeoutError:
                logger.warning(
                    "signaling: writer for %s/%s did not drain",
                    call_id,
                    user_id,
                )

    # ---- helpers --------------------------------------------------

    def _call_state_or_none(self, call_id: str) -> CallStateMachine | None:
        return self.registry.calls.get(call_id)

    # ---- REST projection ------------------------------------------

    def list_call_events(self, call_id: str) -> list[dict[str, Any]]:
        """Return the in-order envelopes emitted for `call_id`.

        Used by the acceptance test (`GET /calls/{call_id}/events`).
        Each envelope is dumped via `model_dump(mode="json")` so the
        response is JSON-serializable Python primitives — matches what
        WS-01's real `GET /calls/:id/events` will eventually return.
        """
        envelopes = self.event_mirror.get(call_id, [])
        return [e.model_dump(mode="json") for e in envelopes]


# --------------------------------------------------------------------
# Mount helper — the public seam from `workstreams.md` §WS-02 outputs.
# --------------------------------------------------------------------


def register(app: FastAPI, event_log: EventLogProtocol) -> SignalingRouter:
    """Attach `/signaling/{call_id}` and `GET /calls/{call_id}/events`
    to `app`, wired against `event_log`.

    Returns the `SignalingRouter` instance so the caller (typically
    `cloud_server.app.create_app`) can hold a reference for testing.

    Idempotency: calling twice with the same `app` registers two
    routers — don't do that. The caller composition root is responsible
    for one-time wiring.
    """
    router = SignalingRouter(event_log=event_log)

    @app.websocket("/signaling/{call_id}")
    async def _signaling_ws(
        ws: WebSocket,
        call_id: str,
        user_id: str = Query(..., min_length=1, max_length=64),
    ) -> None:
        await router.serve(ws, call_id, user_id)

    @app.get("/calls/{call_id}/events")
    async def _list_events(call_id: str) -> JSONResponse:
        # No 404 even if the call_id is unknown — return [] so clients
        # polling for a never-yet-started call don't have to special-case.
        return JSONResponse(content=router.list_call_events(call_id))

    return router


__all__ = ["SignalingRouter", "register"]
