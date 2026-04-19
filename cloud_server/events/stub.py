"""In-memory `EventLogProtocol` stub for WS-01 dependents (mocks-only).

This module is the **day-0.5 mock contract** WS-01 publishes to unblock
its downstream workstreams (WS-02 signaling, WS-05 topic projection,
WS-06 iOS STT/tick, WS-07 inference proxy, WS-11 / WS-12 cloud tools)
before the real `PersistentEventLog` (SQLite-backed, R-23) is wired up
in Phase 1.2.

Behavioral floor (matches `test-plan-design-ws-01.md` §"Stub parity"):
- `append(envelope) -> int (seq)` assigns seq monotonically per
  `call_id`, starting at 1.
- `wait_for_events(call_id, after_seq=0)` is an async generator: it
  first yields all buffered envelopes whose seq is strictly greater
  than `after_seq`, then suspends and yields each new envelope as it
  is appended. Multiple concurrent subscribers per call are safe;
  none miss or duplicate events.
- Per-`call_id` `asyncio.Lock` serializes seq assignment so concurrent
  appends produce a dense `[1..N]` sequence without gaps. (Negative
  test in the contract suite proves a lockless variant fails.)
- `call_id` partitioning is total: a subscriber on `call_a` never
  sees a `call_b` envelope and vice versa.
- Envelopes arriving with non-None `seq` are rejected with
  `ValueError("seq is server-assigned ...")` to match the real impl's
  contract (DEC-005 + test plan §2 `test_seq_survives_envelope_with_explicit_seq_none`).

Out of scope for the stub (intentionally — these are Phase 1.2):
- SQLite persistence; restart-survives-process.
- `SubjectBus` fnmatch wildcard subscribe.
- HTTP/WS surfaces (`GET /calls/:id/events`, `POST`, `WS .../events/ws`).
- Crash-recovery `status="failed"` for calls without `call_ended`.
"""

from __future__ import annotations

import asyncio
from typing import AsyncIterator, Protocol, runtime_checkable

from cloud_server.events.schemas import EventEnvelope


__all__ = [
    "EventLogProtocol",
    "InMemoryEventLog",
]


# --------------------------------------------------------------------
# Protocol — the surface dependents type-annotate against.
# --------------------------------------------------------------------


@runtime_checkable
class EventLogProtocol(Protocol):
    """Append + subscribe surface implemented by both `InMemoryEventLog`
    (this module) and `PersistentEventLog` (Phase 1.2, R-23).

    Both implementations must satisfy the full battery of parity tests
    in `cloud_server/tests/contract/test_event_log_protocol.py` (when
    that file lands). The Protocol is `runtime_checkable` so the parity
    suite can `isinstance(impl, EventLogProtocol)` as a smoke gate.
    """

    async def append(self, envelope: EventEnvelope) -> int:
        """Persist `envelope`, assign a per-`call_id` monotonic `seq`,
        return the assigned `seq`."""
        ...

    def wait_for_events(
        self, call_id: str, after_seq: int = 0
    ) -> AsyncIterator[EventEnvelope]:
        """Yield buffered envelopes with `seq > after_seq` for `call_id`,
        then suspend and yield each new envelope as it is appended.

        Async generator. Caller controls lifetime via `async for` /
        `aclose()`. Multiple concurrent subscribers per call are safe.
        """
        ...


# --------------------------------------------------------------------
# Per-call internal state.
# --------------------------------------------------------------------


class _CallSlot:
    """Mutable bookkeeping for a single `call_id`.

    `events` is the append-only buffer. `lock` serializes seq
    assignment. `notify` wakes every waiter on append; we replace it
    with a fresh `asyncio.Event` after each notify so the next
    `await notify.wait()` blocks again until the *next* append.
    """

    __slots__ = ("events", "lock", "notify")

    def __init__(self) -> None:
        self.events: list[EventEnvelope] = []
        self.lock: asyncio.Lock = asyncio.Lock()
        self.notify: asyncio.Event = asyncio.Event()


# --------------------------------------------------------------------
# In-memory implementation.
# --------------------------------------------------------------------


class InMemoryEventLog:
    """Process-local, asyncio-friendly `EventLogProtocol` implementation.

    Single-process only; dies with the process. Phase 1.2 swaps this
    for `PersistentEventLog` (SQLite). Public surface is identical so
    dependents only ever import the Protocol.
    """

    def __init__(self) -> None:
        # Dict of call_id -> _CallSlot. Created lazily on first append
        # or first subscribe for that call_id.
        self._calls: dict[str, _CallSlot] = {}
        # Guards `_calls` dict-mutation only (slot creation). Per-call
        # serialization happens on the slot's own lock.
        self._slots_lock: asyncio.Lock = asyncio.Lock()

    # ---- internal --------------------------------------------------

    async def _get_or_create_slot(self, call_id: str) -> _CallSlot:
        # Fast path: slot already exists.
        slot = self._calls.get(call_id)
        if slot is not None:
            return slot
        # Slow path: take the dict lock and create-if-still-absent.
        async with self._slots_lock:
            slot = self._calls.get(call_id)
            if slot is None:
                slot = _CallSlot()
                self._calls[call_id] = slot
            return slot

    # ---- public API (EventLogProtocol) -----------------------------

    async def append(self, envelope: EventEnvelope) -> int:
        """Append `envelope`, return the server-assigned `seq`.

        Raises `ValueError` if the envelope arrives with a non-None
        `seq` (server is the only legitimate seq-assigner per DEC-005).
        """
        if envelope.seq is not None:
            raise ValueError(
                "seq is server-assigned; envelope.seq must be None on append "
                f"(got envelope.seq={envelope.seq!r}, call_id={envelope.call_id!r})"
            )
        slot = await self._get_or_create_slot(envelope.call_id)
        async with slot.lock:
            assigned_seq = len(slot.events) + 1
            # `model_copy` so we never mutate the caller's envelope —
            # they may still be holding a reference for their own
            # bookkeeping. The copy carries the same `event_id` so
            # equality / dedupe by event_id still works downstream.
            stamped = envelope.model_copy(update={"seq": assigned_seq})
            slot.events.append(stamped)
            # Wake every current waiter; they will rebuild a fresh
            # asyncio.Event before their next wait.
            slot.notify.set()
            slot.notify = asyncio.Event()
            return assigned_seq

    async def wait_for_events(
        self, call_id: str, after_seq: int = 0
    ) -> AsyncIterator[EventEnvelope]:
        """Async generator yielding envelopes with `seq > after_seq`
        for `call_id`. Replays buffered events first, then suspends
        and yields each new envelope as it is appended.

        Caller cancels by exiting the `async for`, calling `aclose()`,
        or cancelling the consuming task.
        """
        slot = await self._get_or_create_slot(call_id)
        cursor = after_seq
        while True:
            # Snapshot under the slot lock so we don't observe a
            # half-written append. We also capture the current notify
            # Event under the same lock — if an append fires between
            # our snapshot and our wait, the captured Event is already
            # set and `wait()` returns immediately (no missed wakeup).
            async with slot.lock:
                buffered = [e for e in slot.events if e.seq is not None and e.seq > cursor]
                notify = slot.notify
            for envelope in buffered:
                yield envelope
                # `seq` is not None on stored envelopes (we stamp it
                # in `append`); narrow for the type checker.
                assert envelope.seq is not None
                if envelope.seq > cursor:
                    cursor = envelope.seq
            # Block until the next append fires.
            await notify.wait()
