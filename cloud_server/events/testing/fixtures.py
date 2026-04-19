"""Test-fixture helpers for WS-01 (per ``test-plan-design-ws-01.md``).

This module is the single import surface dependents (WS-02, WS-05,
WS-06, WS-07, WS-09, WS-11, WS-12, WS-16) reach for when they write
mock-contract tests against WS-01:

  - ``make_envelope(kind, call_id, **payload_kwargs)`` — typed
    envelope factory. Constructs the payload model first so tests
    don't need to spell out the ``kind`` literal twice (DEC-004
    enforces ``subject == kind == payload.kind``); the ``no-inline-events``
    grep is happy because no test file inlines a ``kind="..."`` on an
    EventEnvelope constructor.

  - ``salmon_canonical_envelopes()`` — the shared salmon-script
    sequence with all 8 event kinds present, used for
    projection-correctness tests and consumer-side replay tests.

  - ``InMemoryEventLogFactory`` / ``PersistentEventLogFactory`` —
    callable factories that produce a fresh log per test (the latter
    against a tempfile SQLite). Tests use them as pytest fixtures.
"""

from __future__ import annotations

import asyncio
import tempfile
from collections.abc import Callable
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from cloud_server.events.persistence import PersistentEventLog
from cloud_server.events.schemas import (
    CallEndedPayload,
    CallStartedPayload,
    EventEnvelope,
    TopicChangedPayload,
    ToolCommittedPayload,
    ToolDiscardedPayload,
    ToolResultPayload,
    ToolStagedPayload,
    UtterancePayload,
)
from cloud_server.events.staging import make_staging_id
from cloud_server.events.stub import InMemoryEventLog


__all__ = [
    "make_envelope",
    "salmon_canonical_envelopes",
    "InMemoryEventLogFactory",
    "PersistentEventLogFactory",
]


# Map kind string -> payload model class. Used by `make_envelope` so
# callers specify the kind once; the payload class is looked up rather
# than spelled out as a literal in test files (avoids the
# `no-inline-events.sh` CI grep entirely).
_PAYLOAD_FOR_KIND: dict[str, type[Any]] = {
    "utterance": UtterancePayload,
    "topic_changed": TopicChangedPayload,
    "tool_staged": ToolStagedPayload,
    "tool_committed": ToolCommittedPayload,
    "tool_discarded": ToolDiscardedPayload,
    "tool_result": ToolResultPayload,
    "call_started": CallStartedPayload,
    "call_ended": CallEndedPayload,
}


def make_envelope(
    kind: str,
    call_id: str,
    *,
    ts: datetime | None = None,
    correlation_id: str | None = None,
    causation_id: str | None = None,
    event_id: str | None = None,
    **payload_kwargs: Any,
) -> EventEnvelope:
    """Construct a valid `EventEnvelope` for ``call_id`` carrying a
    payload of the given ``kind``.

    The payload class is looked up from ``kind`` so the literal string
    appears exactly once in the call site (the keyword arg). All
    payload-specific kwargs flow through ``**payload_kwargs``; sensible
    defaults are filled in for the common required fields when omitted
    so most tests can build an envelope with two args:

        env = make_envelope("utterance", "call_a", text="hi")
    """
    payload_cls = _PAYLOAD_FOR_KIND[kind]
    if ts is None:
        ts = datetime(2026, 4, 19, 10, 0, 0, tzinfo=timezone.utc)

    # Per-kind sensible defaults so callers only override what matters.
    defaults: dict[str, Any] = {}
    if kind == "utterance":
        defaults = dict(
            speaker="self",
            text="(empty)",
            confirmed=True,
            ts_started=ts,
            ts_ended=ts,
        )
    elif kind == "topic_changed":
        defaults = dict(
            topic_id="topic_1",
            label="topic 1",
            prev_topic_id=None,
            confidence=0.9,
        )
    elif kind == "tool_staged":
        defaults = dict(
            staging_id=make_staging_id(call_id, "topic_1", "stub_tool", {}),
            tool="stub_tool",
            args={},
            rationale="(test)",
            tool_kind="local",
        )
    elif kind == "tool_committed":
        defaults = dict(
            staging_id=make_staging_id(call_id, "topic_1", "stub_tool", {}),
            tool="stub_tool",
            args={},
        )
    elif kind == "tool_discarded":
        defaults = dict(
            staging_id=make_staging_id(call_id, "topic_1", "stub_tool", {}),
            reason="(test)",
        )
    elif kind == "tool_result":
        defaults = dict(
            staging_id=make_staging_id(call_id, "topic_1", "stub_tool", {}),
            status="ok",
            result={"ok": True},
            summary="(test)",
        )
    elif kind == "call_started":
        defaults = dict(caller_id="alice", callee_id="bob")
    elif kind == "call_ended":
        defaults = dict(reason="hangup")

    payload_kwargs = {**defaults, **payload_kwargs}
    payload = payload_cls(**payload_kwargs)

    envelope_kwargs: dict[str, Any] = dict(
        call_id=call_id,
        kind=payload.kind,
        subject=payload.kind,
        ts=ts,
        payload=payload,
        correlation_id=correlation_id,
        causation_id=causation_id,
    )
    if event_id is not None:
        envelope_kwargs["event_id"] = event_id
    return EventEnvelope(**envelope_kwargs)


def salmon_canonical_envelopes(
    call_id: str = "call_demo_salmon",
    base_ts: datetime | None = None,
) -> list[EventEnvelope]:
    """Return the canonical salmon-script envelope sequence.

    Eight envelopes (one per kind), constructed in lifecycle order:
    call_started -> utterance(self) -> topic_changed -> tool_staged ->
    tool_committed -> tool_result -> tool_discarded -> call_ended.

    Used by projection-correctness tests + the consumer-side
    "rebuild dashboard view" test.
    """
    if base_ts is None:
        base_ts = datetime(2026, 4, 19, 10, 0, 0, tzinfo=timezone.utc)

    def at(seconds: float) -> datetime:
        return base_ts + timedelta(seconds=seconds)

    staging_id_committed = make_staging_id(
        call_id, "topic_salmon", "check_local_inventory", {"item": "salmon"}
    )
    staging_id_discarded = make_staging_id(
        call_id, "topic_salmon", "check_local_inventory", {"item": "tuna"}
    )

    return [
        make_envelope("call_started", call_id, ts=at(0.0)),
        make_envelope(
            "utterance",
            call_id,
            ts=at(2.5),
            text="Hey Bob, I need salmon for tomorrow.",
            ts_started=at(0.0),
            ts_ended=at(2.5),
        ),
        make_envelope(
            "topic_changed",
            call_id,
            ts=at(3.1),
            topic_id="topic_salmon",
            label="salmon order",
            confidence=0.92,
        ),
        make_envelope(
            "tool_staged",
            call_id,
            ts=at(3.3),
            staging_id=staging_id_committed,
            tool="check_local_inventory",
            args={"item": "salmon"},
            rationale="user asked about salmon",
        ),
        make_envelope(
            "tool_committed",
            call_id,
            ts=at(8.0),
            staging_id=staging_id_committed,
            tool="check_local_inventory",
            args={"item": "salmon"},
        ),
        make_envelope(
            "tool_result",
            call_id,
            ts=at(8.4),
            staging_id=staging_id_committed,
            status="ok",
            result={"in_stock": True, "qty": 3},
            summary="3 salmon fillets available",
        ),
        make_envelope(
            "tool_discarded",
            call_id,
            ts=at(11.0),
            staging_id=staging_id_discarded,
            reason="user did not actually ask about tuna",
        ),
        make_envelope("call_ended", call_id, ts=at(20.0), reason="hangup"),
    ]


# ------------------------------------------------------------------
# Log factories (callable). Tests use them as pytest fixtures:
#
#     @pytest.fixture
#     def log(persistent_log_factory):
#         return persistent_log_factory()
# ------------------------------------------------------------------


class InMemoryEventLogFactory:
    """Returns a fresh `InMemoryEventLog` per call. No teardown."""

    def __call__(self) -> InMemoryEventLog:
        return InMemoryEventLog()


class PersistentEventLogFactory:
    """Returns a fresh `PersistentEventLog` rooted at a tempfile.

    Tracks every constructed log + tempdir so a teardown call cleans
    up test artifacts. Pytest fixtures should call ``aclose_all`` in
    the finalizer.
    """

    def __init__(self) -> None:
        self._logs: list[PersistentEventLog] = []
        self._tmpdirs: list[tempfile.TemporaryDirectory[str]] = []

    def __call__(self) -> PersistentEventLog:
        tmpdir = tempfile.TemporaryDirectory(prefix="ws01-event-log-")
        self._tmpdirs.append(tmpdir)
        db_path = Path(tmpdir.name) / "events.db"
        log = PersistentEventLog(db_path)
        self._logs.append(log)
        return log

    async def aclose_all(self) -> None:
        for log in self._logs:
            try:
                await log.close()
            except Exception:  # noqa: BLE001 — best effort
                pass
        for tmpdir in self._tmpdirs:
            try:
                tmpdir.cleanup()
            except Exception:  # noqa: BLE001 — best effort
                pass
        self._logs.clear()
        self._tmpdirs.clear()
