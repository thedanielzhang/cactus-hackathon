"""Smoke tests for `cloud_server.events.stub.InMemoryEventLog` (WS-01 mocks-only).

Per the WS-01 mocks-only brief, this file is the day-0.5 floor: it
locks the two behaviors dependents (WS-02/05/06/07/11/12) build
against:

1. `append` assigns monotonic per-`call_id` seq starting at 1.
2. `wait_for_events(call_id, after_seq=N)` yields buffered envelopes
   with seq > N, then yields newly-appended envelopes.

The full parity battery (concurrent appends, partition guarantees,
replay-then-live boundary, naive-stub negative tests) lives in
`cloud_server/tests/contract/test_event_log_protocol.py` once Phase 1.2
brings up `PersistentEventLog`. Until then this smoke test is the only
Python-side coverage of the stub.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone

import pytest

from cloud_server.events import (
    EventEnvelope,
    EventLogProtocol,
    InMemoryEventLog,
    UtterancePayload,
)


# --------------------------------------------------------------------
# Envelope factory — minimal valid utterance envelope per WS-00 schema.
# --------------------------------------------------------------------


def _make_utterance_envelope(call_id: str, text: str) -> EventEnvelope:
    """Build a valid `EventEnvelope` carrying a `UtterancePayload`.

    Producers always pass `seq=None`; the log assigns it on append
    (DEC-005).
    """
    ts = datetime(2026, 4, 19, 10, 0, 0, tzinfo=timezone.utc)
    return EventEnvelope(
        call_id=call_id,
        kind="utterance",
        subject="utterance",
        ts=ts,
        payload=UtterancePayload(
            speaker="self",
            text=text,
            confirmed=True,
            ts_started=ts,
            ts_ended=ts,
        ),
    )


# --------------------------------------------------------------------
# Tests.
# --------------------------------------------------------------------


def test_in_memory_event_log_satisfies_protocol() -> None:
    """`runtime_checkable` Protocol smoke check."""
    log = InMemoryEventLog()
    assert isinstance(log, EventLogProtocol)


@pytest.mark.asyncio
async def test_append_returns_monotonic_seq_starting_at_one() -> None:
    """Three sequential appends to one call_id return seq=1,2,3."""
    log = InMemoryEventLog()
    seqs: list[int] = []
    for text in ("hi", "ok", "bye"):
        env = _make_utterance_envelope("call_a", text)
        seqs.append(await log.append(env))
    assert seqs == [1, 2, 3]


@pytest.mark.asyncio
async def test_seq_partitioned_per_call_id() -> None:
    """First append in each call_id starts at seq=1 independently."""
    log = InMemoryEventLog()
    seq_a = await log.append(_make_utterance_envelope("call_a", "alpha"))
    seq_b = await log.append(_make_utterance_envelope("call_b", "beta"))
    assert seq_a == 1
    assert seq_b == 1


@pytest.mark.asyncio
async def test_append_rejects_envelope_with_explicit_seq() -> None:
    """Producer cannot pre-assign seq; only the server may (DEC-005)."""
    log = InMemoryEventLog()
    env = _make_utterance_envelope("call_a", "hi").model_copy(update={"seq": 99})
    with pytest.raises(ValueError, match="seq is server-assigned"):
        await log.append(env)


@pytest.mark.asyncio
async def test_wait_for_events_with_after_seq_yields_only_later_events() -> None:
    """Pre-seed 3 envelopes, subscribe with `after_seq=1`, expect seq 2,3."""
    log = InMemoryEventLog()
    for text in ("first", "second", "third"):
        await log.append(_make_utterance_envelope("call_a", text))

    received: list[EventEnvelope] = []
    agen = log.wait_for_events("call_a", after_seq=1)
    try:
        # Two buffered envelopes (seq 2 and 3) yield without blocking;
        # the generator then suspends, so we drive it via wait_for to
        # avoid hanging the test if the buffered count regresses.
        for _ in range(2):
            received.append(await asyncio.wait_for(agen.__anext__(), timeout=1.0))
    finally:
        await agen.aclose()

    seqs = [env.seq for env in received]
    assert seqs == [2, 3]
    assert [env.payload.text for env in received] == ["second", "third"]  # type: ignore[attr-defined]


@pytest.mark.asyncio
async def test_wait_for_events_yields_live_appends_after_replay() -> None:
    """Subscriber blocks after replay, then receives subsequent appends live."""
    log = InMemoryEventLog()
    await log.append(_make_utterance_envelope("call_a", "buffered"))

    received: list[EventEnvelope] = []
    agen = log.wait_for_events("call_a", after_seq=0)

    async def consume_two() -> None:
        for _ in range(2):
            received.append(await agen.__anext__())

    consumer = asyncio.create_task(consume_two())
    # Yield once so the consumer gets to the live-wait point after
    # draining the one buffered envelope.
    await asyncio.sleep(0)
    await log.append(_make_utterance_envelope("call_a", "live"))

    try:
        await asyncio.wait_for(consumer, timeout=1.0)
    finally:
        await agen.aclose()

    assert [env.seq for env in received] == [1, 2]
    assert [env.payload.text for env in received] == ["buffered", "live"]  # type: ignore[attr-defined]
