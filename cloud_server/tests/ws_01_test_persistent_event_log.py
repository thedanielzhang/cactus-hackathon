"""Unit tests for `PersistentEventLog` (R-23, WS-01).

Covers `test-plan-design-ws-01.md` §Unit §1 (write-before-notify),
§2 (seq monotonicity), §3 (wait_for_events replay+live), and §6
(SQLite schema shape). The full parity battery vs. the in-memory
stub lives in `ws_01_test_event_log_protocol.py`.
"""

from __future__ import annotations

import asyncio
import sqlite3
import tempfile
from pathlib import Path
from typing import Any

import pytest

from cloud_server.events import (
    EventEnvelope,
    PersistentEventLog,
    SubjectBus,
)
from cloud_server.events.testing import make_envelope


# ----------------------------- fixtures -----------------------------


@pytest.fixture
def tmp_db_path() -> Any:
    """Tempfile SQLite path; cleaned up at end of test."""
    with tempfile.TemporaryDirectory(prefix="ws01-unit-") as tmp:
        yield str(Path(tmp) / "events.db")


@pytest.fixture
async def log(tmp_db_path: str) -> Any:
    inst = PersistentEventLog(tmp_db_path)
    try:
        yield inst
    finally:
        await inst.close()


# ----------------------------- §1 write-before-notify -----------------------------


@pytest.mark.asyncio
async def test_append_writes_sqlite_row_before_publishing(tmp_db_path: str) -> None:
    """The bus subscriber sees the envelope only AFTER the SQLite row
    is durable. We monkey-patch ``bus.publish`` to issue a SELECT and
    assert the row is present at notify time.
    """
    bus = SubjectBus()
    log = PersistentEventLog(tmp_db_path, bus=bus)
    saw_row_at_publish_time: list[bool] = []

    original_publish = bus.publish

    async def spy_publish(subject: str, message: Any) -> None:
        # Direct SQLite SELECT — bypasses the asyncio lock so we
        # observe the on-disk state at publish time.
        with sqlite3.connect(tmp_db_path) as cx:
            row = cx.execute(
                "SELECT seq FROM events WHERE event_id = ?", (message.event_id,)
            ).fetchone()
        saw_row_at_publish_time.append(row is not None)
        await original_publish(subject, message)

    bus.publish = spy_publish  # type: ignore[assignment]
    try:
        env = make_envelope("utterance", "call_a", text="hi")
        await log.append(env)
        assert saw_row_at_publish_time == [True], (
            "publish fired before SQLite row was committed; subscribers can race the writer"
        )
    finally:
        await log.close()
        await bus.close()


# ----------------------------- §2 seq monotonicity -----------------------------


@pytest.mark.asyncio
async def test_seq_starts_at_one_per_call_id(log: PersistentEventLog) -> None:
    seq_a = await log.append(make_envelope("utterance", "call_a", text="alpha"))
    seq_b = await log.append(make_envelope("utterance", "call_b", text="beta"))
    assert seq_a == 1
    assert seq_b == 1


@pytest.mark.asyncio
async def test_seq_strictly_increments_within_call_id(
    log: PersistentEventLog,
) -> None:
    seqs = [
        await log.append(make_envelope("utterance", "call_a", text=f"u{i}"))
        for i in range(50)
    ]
    assert seqs == list(range(1, 51))


@pytest.mark.asyncio
async def test_seq_monotonic_under_concurrent_appends(
    log: PersistentEventLog,
) -> None:
    """50 concurrent appends to one call_id produce a dense [1..50] set."""
    seqs = await asyncio.gather(
        *(
            log.append(make_envelope("utterance", "call_a", text=f"u{i}"))
            for i in range(50)
        )
    )
    assert sorted(seqs) == list(range(1, 51))
    # Every (call_id, seq) row is unique on disk.
    rows = await log.get_events("call_a")
    assert sorted(r.seq for r in rows) == list(range(1, 51))


@pytest.mark.asyncio
async def test_append_rejects_explicit_seq(log: PersistentEventLog) -> None:
    """DEC-005 — server is the only legitimate seq-assigner."""
    env = make_envelope("utterance", "call_a", text="x").model_copy(
        update={"seq": 99}
    )
    with pytest.raises(ValueError, match="seq is server-assigned"):
        await log.append(env)


# ----------------------------- §3 wait_for_events -----------------------------


@pytest.mark.asyncio
async def test_wait_for_events_replays_all_when_after_seq_zero(
    log: PersistentEventLog,
) -> None:
    for i in range(3):
        await log.append(make_envelope("utterance", "call_a", text=f"u{i}"))
    received: list[EventEnvelope] = []
    agen = log.wait_for_events("call_a", after_seq=0)
    try:
        for _ in range(3):
            received.append(await asyncio.wait_for(agen.__anext__(), timeout=1.0))
    finally:
        await agen.aclose()
    assert [e.seq for e in received] == [1, 2, 3]


@pytest.mark.asyncio
async def test_wait_for_events_honors_after_seq(log: PersistentEventLog) -> None:
    for i in range(5):
        await log.append(make_envelope("utterance", "call_a", text=f"u{i}"))
    received: list[EventEnvelope] = []
    agen = log.wait_for_events("call_a", after_seq=3)
    try:
        for _ in range(2):
            received.append(await asyncio.wait_for(agen.__anext__(), timeout=1.0))
    finally:
        await agen.aclose()
    assert [e.seq for e in received] == [4, 5]


@pytest.mark.asyncio
async def test_wait_for_events_scopes_to_call_id(
    log: PersistentEventLog,
) -> None:
    for i in range(2):
        await log.append(make_envelope("utterance", "call_a", text=f"a{i}"))
    for i in range(2):
        await log.append(make_envelope("utterance", "call_b", text=f"b{i}"))
    agen = log.wait_for_events("call_a", after_seq=0)
    received: list[EventEnvelope] = []
    try:
        for _ in range(2):
            received.append(await asyncio.wait_for(agen.__anext__(), timeout=1.0))
    finally:
        await agen.aclose()
    assert all(e.call_id == "call_a" for e in received)


@pytest.mark.asyncio
async def test_wait_for_events_no_gap_across_replay_live_boundary(
    log: PersistentEventLog,
) -> None:
    """Pre-seed 5 envelopes; subscribe; concurrently append a 6th.

    Subscriber must see envelopes 1..6 with no dup or drop.
    """
    for i in range(5):
        await log.append(make_envelope("utterance", "call_a", text=f"u{i}"))

    received: list[EventEnvelope] = []
    agen = log.wait_for_events("call_a", after_seq=0)

    async def consume_six() -> None:
        for _ in range(6):
            received.append(await agen.__anext__())

    consumer = asyncio.create_task(consume_six())
    # Yield so the consumer drains the 5 buffered envelopes and reaches
    # the live-wait point.
    await asyncio.sleep(0.05)
    await log.append(make_envelope("utterance", "call_a", text="live"))
    try:
        await asyncio.wait_for(consumer, timeout=2.0)
    finally:
        await agen.aclose()
    assert [e.seq for e in received] == [1, 2, 3, 4, 5, 6]


# ----------------------------- §6 SQLite schema shape -----------------------------


@pytest.mark.asyncio
async def test_events_table_schema_matches_r23_spec(
    log: PersistentEventLog, tmp_db_path: str
) -> None:
    """Introspect sqlite_master; assert column shape + UNIQUE constraint."""
    with sqlite3.connect(tmp_db_path) as cx:
        cols = {
            row[1]: row[2]
            for row in cx.execute("PRAGMA table_info(events)").fetchall()
        }
    # Column names + types per R-23 spec (kind added; see persistence.py docstring).
    expected = {
        "call_id": "TEXT",
        "seq": "INTEGER",
        "event_id": "TEXT",
        "subject": "TEXT",
        "kind": "TEXT",
        "ts": "TEXT",
        "correlation_id": "TEXT",
        "causation_id": "TEXT",
        "payload": "TEXT",
    }
    for name, dtype in expected.items():
        assert name in cols, f"missing column {name}"
        assert cols[name].upper() == dtype, f"{name} type mismatch: {cols[name]}"

    with sqlite3.connect(tmp_db_path) as cx:
        idx = cx.execute(
            "SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name='events'"
        ).fetchall()
    # UNIQUE(call_id, seq) is implemented as an auto-index.
    assert any("call_id" in (sql or "") and "seq" in (sql or "") for _, sql in idx) or any(
        "sqlite_autoindex_events" in name for name, _ in idx
    )


@pytest.mark.asyncio
async def test_payload_column_round_trips_json(
    log: PersistentEventLog, tmp_db_path: str
) -> None:
    """Append a tool_staged envelope (nested dict args) and read back via raw SQL."""
    env = make_envelope(
        "tool_staged",
        "call_a",
        tool="check_local_inventory",
        args={"item": "salmon", "qty": 3, "deep": {"a": [1, 2]}},
    )
    await log.append(env)

    with sqlite3.connect(tmp_db_path) as cx:
        cx.row_factory = sqlite3.Row
        row = cx.execute(
            "SELECT payload FROM events WHERE call_id = ?", ("call_a",)
        ).fetchone()
    import json as _json

    parsed = _json.loads(row["payload"])
    assert parsed["args"] == {"item": "salmon", "qty": 3, "deep": {"a": [1, 2]}}
