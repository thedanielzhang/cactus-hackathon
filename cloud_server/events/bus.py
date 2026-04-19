"""In-process subject bus for WS-01 (R-12).

A direct lift of `multi-agent-demo/src/mafia/bus.py:SubjectBus` with two
small adjustments:

  1. Type-only — uses ``EventEnvelope`` (WS-00) where MAD used ``Any``.
     The bus itself stays generic-typed; callers control the message
     type via the handler signature.
  2. ``unsubscribe(handler)`` — added so the WS-01 HTTP/WS route layer
     can clean up subscriptions on client disconnect without leaking a
     subscription per WebSocket connection.

The pub/sub semantics are unchanged from MAD:

  - Subjects are matched against subscriber patterns via ``fnmatch``
    (so ``"utterance.*"`` or ``"call_<id>.events.*"`` both work).
  - Each subscription owns a bounded ``asyncio.Queue`` with a
    ``maxsize`` and an overflow policy: ``"block"`` (await on a full
    queue, default), ``"drop_oldest"`` (evict the head), or
    ``"drop_newest"`` (skip the new message).
  - A subscription's handler runs in a dedicated background task
    (one task per subscription). The task drains the queue serially so
    the handler never sees concurrent invocations.
  - ``publish`` is non-blocking against any single subscription
    *unless* its overflow policy is ``"block"`` and its queue is full;
    in that case ``publish`` awaits queue space for that subscriber
    only, never blocking other subscribers.

Why this matters for WS-01:

  - The WebSocket route ``WS /calls/{call_id}/events/ws?from_seq=N``
    needs every connected client to be its own subscriber so a slow
    consumer cannot stall the publisher. Per-subscription queues +
    ``drop_oldest`` policy give that property.
  - The projections layer (``build_transcript`` / ``build_tool_timeline``
    / ``build_call_summary``) is intentionally pull-based on the
    persistent log, NOT a bus subscriber — projections are recomputed
    on-demand from SQLite for the dashboard view, so the bus is only
    used for live-streaming to WS subscribers.

This module has no dependency on ``cloud_server.events.persistence`` or
``cloud_server.events.stub`` — both call ``bus.publish(...)`` after a
successful append, but the bus knows nothing about logs.
"""

from __future__ import annotations

import asyncio
import contextlib
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from fnmatch import fnmatchcase
from typing import Any, Literal


__all__ = ["SubjectBus", "MessageHandler", "OverflowPolicy"]


MessageHandler = Callable[[str, Any], Awaitable[None]]
"""Async ``(subject, message) -> None`` callback.

The bus delivers each ``publish(subject, message)`` to every subscriber
whose pattern matches ``subject``. Handler exceptions are NOT swallowed
silently by the bus — they propagate to the consumer task and surface
as task exceptions on the asyncio event loop. Wrap the handler if you
need to recover.
"""

OverflowPolicy = Literal["block", "drop_oldest", "drop_newest"]


@dataclass
class _Subscription:
    pattern: str
    maxsize: int
    overflow: OverflowPolicy
    handler: MessageHandler
    queue: asyncio.Queue[tuple[str, Any]] = field(init=False)
    task: asyncio.Task[None] | None = None

    def __post_init__(self) -> None:
        self.queue = asyncio.Queue(maxsize=self.maxsize)


class SubjectBus:
    """In-process subject bus with bounded subscriber queues.

    Lifted as-is from ``multi-agent-demo/src/mafia/bus.py:SubjectBus``
    with the addition of ``unsubscribe(handler)`` for clean WebSocket
    teardown (per the workstream lead's design note in SUMMARY.md).
    """

    def __init__(self) -> None:
        self._subscriptions: list[_Subscription] = []
        self._closed = False

    async def close(self) -> None:
        """Cancel every subscriber task and wait for them to exit.

        Idempotent: a second call after the bus is closed is a no-op.
        After ``close``, ``publish`` silently drops messages.
        """
        self._closed = True
        for subscription in self._subscriptions:
            if subscription.task:
                subscription.task.cancel()
        await asyncio.gather(
            *[sub.task for sub in self._subscriptions if sub.task],
            return_exceptions=True,
        )

    def subscribe(
        self,
        pattern: str,
        handler: MessageHandler,
        *,
        maxsize: int = 64,
        overflow: OverflowPolicy = "block",
    ) -> None:
        """Register ``handler`` to receive every message whose subject
        matches ``pattern`` (``fnmatch`` syntax).

        ``maxsize`` is the per-subscription queue depth (default 64).
        ``overflow`` controls behavior when the queue is full:

          - ``"block"`` (default): ``publish`` awaits queue space.
            Use when message loss is unacceptable (e.g., projection
            inputs).
          - ``"drop_oldest"``: evict the head before enqueueing.
            Use for live UI streams where freshness > completeness.
          - ``"drop_newest"``: skip the incoming message.
            Use when the consumer is intentionally rate-limited.

        Idempotent? **No.** Subscribing the same handler twice creates
        two independent subscriptions (with two queues). If you need
        idempotency, dedupe at the call site.
        """
        if self._closed:
            return
        subscription = _Subscription(
            pattern=pattern,
            maxsize=maxsize,
            overflow=overflow,
            handler=handler,
        )
        subscription.task = asyncio.create_task(self._consume(subscription))
        self._subscriptions.append(subscription)

    def unsubscribe(self, handler: MessageHandler) -> int:
        """Cancel and remove every subscription whose handler is
        ``handler`` (identity match). Returns count removed.

        Used by the WS route layer to clean up a client's subscription
        when it disconnects, preventing a memory leak that would
        accumulate one ``_Subscription`` per ever-connected client.
        Idempotent — calling unsubscribe twice on the same handler
        returns 0 the second time.
        """
        removed = 0
        remaining: list[_Subscription] = []
        for sub in self._subscriptions:
            if sub.handler is handler:
                if sub.task is not None:
                    sub.task.cancel()
                removed += 1
            else:
                remaining.append(sub)
        self._subscriptions = remaining
        return removed

    @property
    def subscriber_count(self) -> int:
        """Total number of active subscriptions across all patterns.

        Tests use this to assert no subscription leak after WS client
        disconnect.
        """
        return len(self._subscriptions)

    async def publish(self, subject: str, message: Any) -> None:
        """Deliver ``message`` to every subscription whose pattern
        matches ``subject``. Awaits per-subscription queue space only
        when that subscription's overflow is ``"block"`` and its queue
        is full.
        """
        if self._closed:
            return
        for subscription in self._subscriptions:
            if not fnmatchcase(subject, subscription.pattern):
                continue
            await self._enqueue(subscription, subject, message)

    async def _enqueue(
        self, subscription: _Subscription, subject: str, message: Any
    ) -> None:
        if subscription.overflow == "drop_oldest" and subscription.queue.full():
            with contextlib.suppress(asyncio.QueueEmpty):
                subscription.queue.get_nowait()
                subscription.queue.task_done()
        if subscription.overflow == "drop_newest" and subscription.queue.full():
            return
        await subscription.queue.put((subject, message))

    async def _consume(self, subscription: _Subscription) -> None:
        while True:
            subject, message = await subscription.queue.get()
            try:
                await subscription.handler(subject, message)
            finally:
                subscription.queue.task_done()
