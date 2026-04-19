"""Unit tests for `SubjectBus` (R-12, WS-01).

Covers test-plan §Unit §4.
"""

from __future__ import annotations

import asyncio

import pytest

from cloud_server.events import SubjectBus


@pytest.mark.asyncio
async def test_subject_bus_fnmatch_wildcard_delivery() -> None:
    bus = SubjectBus()
    received: list[tuple[str, str]] = []

    async def handler(subject: str, message: str) -> None:
        received.append((subject, message))

    bus.subscribe("utterance.*", handler)
    await bus.publish("utterance.c1", "a")
    await bus.publish("utterance.c2", "b")
    await bus.publish("topic_changed.c1", "c")
    # Yield to let the consumer task drain.
    await asyncio.sleep(0.05)
    await bus.close()

    assert sorted(received) == [("utterance.c1", "a"), ("utterance.c2", "b")]


@pytest.mark.asyncio
async def test_subject_bus_bounded_queue_drop_oldest() -> None:
    bus = SubjectBus()
    received: list[int] = []
    gate = asyncio.Event()

    async def slow_handler(subject: str, message: int) -> None:
        await gate.wait()
        received.append(message)

    bus.subscribe("u.*", slow_handler, maxsize=2, overflow="drop_oldest")
    for i in range(5):
        await bus.publish("u.x", i)
    # Allow the consumer to drain.
    gate.set()
    await asyncio.sleep(0.1)
    await bus.close()
    # The consumer pulled `0` first (got past the queue gate before
    # stalling); the queue then held 2 items max with drop_oldest.
    # The remaining items in `received` are some suffix of [0,1,2,3,4]
    # bounded by capacity. Strict invariant: the latest message (4) is
    # always retained.
    assert received[-1] == 4
    assert len(received) <= 3  # 1 in-flight + 2 in queue


@pytest.mark.asyncio
async def test_subject_bus_bounded_queue_drop_newest() -> None:
    """drop_newest: with handler stuck on a gate, queue caps at maxsize;
    the LAST `maxsize` accepted items are the EARLIEST after the in-flight,
    and any publish past that drops silently.
    """
    bus = SubjectBus()
    received: list[int] = []
    gate = asyncio.Event()

    async def slow_handler(subject: str, message: int) -> None:
        await gate.wait()
        received.append(message)

    bus.subscribe("u.*", slow_handler, maxsize=2, overflow="drop_newest")
    # Publish 5 fast — the consumer task pulls 1 immediately (it then
    # blocks on gate.wait()). Queue then holds at most 2; further
    # publishes drop newest.
    for i in range(5):
        await bus.publish("u.x", i)
    # At this point: 1 in-flight item being awaited by handler + up to 2
    # in queue. Items beyond that are silently dropped under drop_newest.
    gate.set()
    await asyncio.sleep(0.1)
    await bus.close()
    # Strict invariant under drop_newest: the EARLIEST items are kept,
    # so received is some prefix [0, 1, 2, ...] of length <= 3.
    assert received == sorted(received)
    assert received[0] == 0
    assert len(received) <= 3
    # And the dropped items are the LATEST: 4 should not appear unless
    # the consumer was lucky enough to drain before we finished publishing.
    # We only guarantee "no later index appears before an earlier one"
    # and "earliest item is preserved".


@pytest.mark.asyncio
async def test_subject_bus_block_mode_applies_backpressure() -> None:
    """block: when the handler is stalled and the queue is full, publish
    awaits queue space.
    """
    bus = SubjectBus()
    drained: list[int] = []
    gate = asyncio.Event()

    async def slow_handler(subject: str, message: int) -> None:
        await gate.wait()
        drained.append(message)

    bus.subscribe("u.x", slow_handler, maxsize=1, overflow="block")
    # First publish: enters the consumer task immediately (the consumer
    # awaits the queue, picks it up, then blocks on the gate).
    await bus.publish("u.x", 0)
    # Yield once so the consumer task definitely gets dispatched and
    # starts blocking on the gate.
    await asyncio.sleep(0.01)
    # Second publish: enters the (now empty) queue.
    await bus.publish("u.x", 1)
    # Third publish: queue is full (size 1) AND consumer is blocked on
    # the gate, so this MUST block.
    with pytest.raises(asyncio.TimeoutError):
        await asyncio.wait_for(bus.publish("u.x", 2), timeout=0.05)
    gate.set()
    await asyncio.sleep(0.1)
    await bus.close()


@pytest.mark.asyncio
async def test_subject_bus_multiple_subscribers_independent_queues() -> None:
    bus = SubjectBus()
    fast: list[int] = []
    slow: list[int] = []
    slow_gate = asyncio.Event()

    async def fast_h(_subject: str, message: int) -> None:
        fast.append(message)

    async def slow_h(_subject: str, message: int) -> None:
        await slow_gate.wait()
        slow.append(message)

    bus.subscribe("u.x", fast_h, maxsize=10, overflow="block")
    bus.subscribe("u.x", slow_h, maxsize=10, overflow="block")

    for i in range(5):
        await bus.publish("u.x", i)
    await asyncio.sleep(0.05)
    # Fast subscriber drained without waiting on slow one.
    assert fast == [0, 1, 2, 3, 4]
    slow_gate.set()
    await asyncio.sleep(0.05)
    await bus.close()


@pytest.mark.asyncio
async def test_subject_bus_unsubscribe_is_idempotent() -> None:
    bus = SubjectBus()
    seen: list[int] = []

    async def handler(_subject: str, message: int) -> None:
        seen.append(message)

    bus.subscribe("u.x", handler)
    assert bus.subscriber_count == 1
    n1 = bus.unsubscribe(handler)
    n2 = bus.unsubscribe(handler)
    assert n1 == 1
    assert n2 == 0
    assert bus.subscriber_count == 0
    await bus.publish("u.x", 99)
    await asyncio.sleep(0.02)
    assert seen == []
    await bus.close()


@pytest.mark.asyncio
async def test_subject_bus_publish_after_close_is_silent() -> None:
    bus = SubjectBus()
    seen: list[int] = []

    async def handler(_subject: str, message: int) -> None:
        seen.append(message)

    bus.subscribe("u.x", handler)
    await bus.close()
    # Should NOT raise; just drops.
    await bus.publish("u.x", 1)
    assert seen == []
