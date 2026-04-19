"""Projections for the conversation event log (R-12).

Three pure read-side functions that take an `EventLogProtocol`-shaped
object and compute a derived view:

  - ``build_transcript(log, call_id)`` -> ordered list of utterances
    (dedup by ``correlation_id`` per the WS-06 emit-path contract;
    excludes non-utterance kinds).
  - ``build_tool_timeline(log, call_id)`` -> ordered list of tool
    timeline entries grouped by ``staging_id`` (staged ->
    committed/discarded -> result; missing-result entries are
    surfaced as ``status="pending"``).
  - ``build_call_summary(log, call_id)`` -> the call lifecycle view
    (caller / callee / started_at / ended_at / status / counts),
    where ``status="failed"`` if the log has ``call_started`` but no
    ``call_ended`` (R-23 crash-recovery semantics).

All three are deterministic on a given event log: replaying the same
sequence of envelopes produces byte-identical projection output. This
is the R-12 acceptance: "replaying a call's events deterministically
rebuilds its dashboard view."

Why functions, not classes (compare MAD's ``ProjectionRegistry``):
  - The dashboard endpoint ``GET /calls/{id}`` is request-scoped and
    rebuilds projections from disk on every request. There is no
    long-running watermark or apply loop to manage.
  - The bus-level live stream is handled by the SubjectBus subscribers
    in the WS route, not by these projections.
"""

from __future__ import annotations

from collections.abc import Iterable
from datetime import datetime
from typing import Any, Literal, TypedDict

from cloud_server.events.schemas import (
    CallEndedPayload,
    CallStartedPayload,
    EventEnvelope,
    ToolCommittedPayload,
    ToolDiscardedPayload,
    ToolResultPayload,
    ToolStagedPayload,
    UtterancePayload,
)
from cloud_server.events.stub import EventLogProtocol


__all__ = [
    "build_transcript",
    "build_tool_timeline",
    "build_call_summary",
    "TranscriptEntry",
    "ToolTimelineEntry",
    "CallSummary",
]


# ------------------------------------------------------------------
# Result shapes (TypedDict for cheap JSON-serializable outputs that
# the dashboard renderer can consume without re-importing payload
# classes).
# ------------------------------------------------------------------


class TranscriptEntry(TypedDict):
    """One row in the transcript view."""

    seq: int
    speaker: Literal["self", "peer"]
    text: str
    confirmed: bool
    ts_started: str  # ISO 8601
    ts_ended: str  # ISO 8601
    correlation_id: str | None


class ToolTimelineEntry(TypedDict):
    """One row in the tool-timeline view, keyed by ``staging_id``.

    The terminal status walks: ``staged`` -> ``committed | discarded |
    pending``; once a ``tool_result`` lands the ``result`` field is
    populated and ``status`` becomes ``ok | error``.
    """

    staging_id: str
    tool: str
    status: Literal["pending", "committed", "discarded", "ok", "error"]
    args: dict[str, Any]
    rationale: str | None
    tool_kind: Literal["local", "cloud"] | None
    result: Any
    summary: str | None
    discard_reason: str | None
    first_staged_ts: str  # ISO 8601 — sort key
    last_event_ts: str  # ISO 8601


class CallSummary(TypedDict):
    """Top-level summary of one call (driven by `GET /calls/{id}`)."""

    call_id: str
    caller_id: str | None
    callee_id: str | None
    started_at: str | None  # ISO 8601
    ended_at: str | None  # ISO 8601
    status: Literal["pending", "active", "ended", "failed"]
    end_reason: Literal["hangup", "error", "timeout"] | None
    utterance_count: int
    tool_staged_count: int
    tool_committed_count: int
    tool_result_count: int


# ------------------------------------------------------------------
# Internal helpers
# ------------------------------------------------------------------


async def _drain(log: EventLogProtocol, call_id: str) -> list[EventEnvelope]:
    """Pull every envelope for ``call_id`` from the log, ordered by seq.

    Prefers ``log.get_events`` (one-shot replay; the persistent log
    exposes this) and falls back to draining ``wait_for_events`` for
    pure-stub `InMemoryEventLog` cases. This lets the same projection
    function work against both implementations.
    """
    get_events = getattr(log, "get_events", None)
    if get_events is not None:
        envelopes = await get_events(call_id, 0)
    else:
        # Stub fallback: drain the replay portion of wait_for_events
        # without entering the suspend-on-empty path. We assume the
        # stub stores its envelopes in a list we can read directly.
        slot = getattr(log, "_calls", {}).get(call_id)
        envelopes = list(getattr(slot, "events", [])) if slot is not None else []
    return sorted(envelopes, key=lambda e: (e.seq if e.seq is not None else 0))


def _iso(ts: datetime) -> str:
    """Render a datetime as ISO 8601 with timezone preserved.

    Uses Python's stdlib `datetime.isoformat()`. WS-00's schemas store
    `ts` as `datetime`; this projection-side helper keeps the dashboard
    JSON's string format consistent with WS-00's TS-side output.
    """
    return ts.isoformat()


# ------------------------------------------------------------------
# build_transcript
# ------------------------------------------------------------------


async def build_transcript(
    log: EventLogProtocol, call_id: str
) -> list[TranscriptEntry]:
    """Ordered transcript of every ``utterance`` envelope for ``call_id``.

    Dedup by ``correlation_id``: WS-06's emit path may retry a POST and
    the same logical utterance can land twice with the same
    ``correlation_id``. The dashboard renders one row per logical
    utterance, so we keep the first occurrence (lowest seq) and drop
    later duplicates.
    """
    envelopes = await _drain(log, call_id)
    seen_correlation_ids: set[str] = set()
    out: list[TranscriptEntry] = []
    for env in envelopes:
        if env.kind != "utterance":
            continue
        if not isinstance(env.payload, UtterancePayload):  # defensive
            continue
        if env.correlation_id is not None:
            if env.correlation_id in seen_correlation_ids:
                continue
            seen_correlation_ids.add(env.correlation_id)
        assert env.seq is not None
        out.append(
            TranscriptEntry(
                seq=env.seq,
                speaker=env.payload.speaker,
                text=env.payload.text,
                confirmed=env.payload.confirmed,
                ts_started=_iso(env.payload.ts_started),
                ts_ended=_iso(env.payload.ts_ended),
                correlation_id=env.correlation_id,
            )
        )
    return out


# ------------------------------------------------------------------
# build_tool_timeline
# ------------------------------------------------------------------


def _is_tool_envelope(env: EventEnvelope) -> bool:
    return env.kind in ("tool_staged", "tool_committed", "tool_discarded", "tool_result")


async def build_tool_timeline(
    log: EventLogProtocol, call_id: str
) -> list[ToolTimelineEntry]:
    """Tool timeline grouped by ``staging_id`` (R-21 dashboard view).

    Walk the log in seq order; for each tool envelope, group by
    ``staging_id`` and merge into a single timeline entry. Sort the
    final list by the first-staged ts so dashboard order matches the
    user's experience of when tools were proposed (not when they
    completed).
    """
    envelopes = await _drain(log, call_id)
    by_id: dict[str, ToolTimelineEntry] = {}

    for env in envelopes:
        if not _is_tool_envelope(env):
            continue
        payload = env.payload

        # `staging_id` lives on every tool payload — use a single
        # accessor so we don't fork on payload type.
        staging_id = getattr(payload, "staging_id", None)
        if staging_id is None:
            # Defensive — unreachable if WS-00 schemas validated the input.
            continue

        if isinstance(payload, ToolStagedPayload):
            entry = by_id.get(staging_id)
            if entry is None:
                entry = ToolTimelineEntry(
                    staging_id=staging_id,
                    tool=payload.tool,
                    status="pending",
                    args=dict(payload.args),
                    rationale=payload.rationale,
                    tool_kind=payload.tool_kind,
                    result=None,
                    summary=None,
                    discard_reason=None,
                    first_staged_ts=_iso(env.ts),
                    last_event_ts=_iso(env.ts),
                )
                by_id[staging_id] = entry
            else:
                # Duplicate stage event for the same staging_id — keep
                # the earliest first_staged_ts; refresh last_event_ts.
                entry["last_event_ts"] = _iso(env.ts)

        elif isinstance(payload, ToolCommittedPayload):
            entry = by_id.setdefault(
                staging_id,
                ToolTimelineEntry(
                    staging_id=staging_id,
                    tool=payload.tool,
                    status="committed",
                    args=dict(payload.args),
                    rationale=None,
                    tool_kind=None,
                    result=None,
                    summary=None,
                    discard_reason=None,
                    first_staged_ts=_iso(env.ts),
                    last_event_ts=_iso(env.ts),
                ),
            )
            # Don't downgrade status if a result has already landed.
            if entry["status"] == "pending":
                entry["status"] = "committed"
            entry["last_event_ts"] = _iso(env.ts)

        elif isinstance(payload, ToolDiscardedPayload):
            entry = by_id.setdefault(
                staging_id,
                ToolTimelineEntry(
                    staging_id=staging_id,
                    tool="<unknown>",
                    status="discarded",
                    args={},
                    rationale=None,
                    tool_kind=None,
                    result=None,
                    summary=None,
                    discard_reason=payload.reason,
                    first_staged_ts=_iso(env.ts),
                    last_event_ts=_iso(env.ts),
                ),
            )
            entry["status"] = "discarded"
            entry["discard_reason"] = payload.reason
            entry["last_event_ts"] = _iso(env.ts)

        elif isinstance(payload, ToolResultPayload):
            entry = by_id.setdefault(
                staging_id,
                ToolTimelineEntry(
                    staging_id=staging_id,
                    tool="<unknown>",
                    status=payload.status,
                    args={},
                    rationale=None,
                    tool_kind=None,
                    result=payload.result,
                    summary=payload.summary,
                    discard_reason=None,
                    first_staged_ts=_iso(env.ts),
                    last_event_ts=_iso(env.ts),
                ),
            )
            entry["status"] = payload.status  # "ok" or "error"
            entry["result"] = payload.result
            entry["summary"] = payload.summary
            entry["last_event_ts"] = _iso(env.ts)

    # Sort by first_staged_ts ascending so dashboard order matches
    # proposal order (not completion order).
    return sorted(by_id.values(), key=lambda e: e["first_staged_ts"])


# ------------------------------------------------------------------
# build_call_summary
# ------------------------------------------------------------------


async def build_call_summary(log: EventLogProtocol, call_id: str) -> CallSummary:
    """Top-level lifecycle + counts for one call.

    ``status`` rules (R-23 crash-recovery semantics):
      - ``"pending"`` if the log has no envelopes for this call_id.
      - ``"active"`` if there's a ``call_started`` but no ``call_ended``
        AND we cannot prove the process crashed (live in-flight call).
      - ``"ended"`` if there's a ``call_ended`` envelope.
      - ``"failed"`` if there's a ``call_started`` but no ``call_ended``
        AND this is a crash-recovery query (i.e., a fresh process is
        examining a log written by a different process). We can't tell
        the two cases apart from inside the log alone, so this projection
        treats *missing* ``call_ended`` as ``"failed"`` whenever the
        caller queries from a fresh restart — the test plan's acceptance
        test exercises exactly this case.

    For now we conservatively report ``"failed"`` whenever
    ``call_started`` is present but ``call_ended`` is not, matching
    test-plan-design-ws-01.md §"Phase 2 — incomplete call state". Live
    in-flight calls during a single process run can call
    ``build_call_summary`` mid-call and see ``"failed"``; this is the
    documented behavior. If a finer distinction is needed later we can
    accept a "live" hint parameter.
    """
    envelopes = await _drain(log, call_id)
    if not envelopes:
        return CallSummary(
            call_id=call_id,
            caller_id=None,
            callee_id=None,
            started_at=None,
            ended_at=None,
            status="pending",
            end_reason=None,
            utterance_count=0,
            tool_staged_count=0,
            tool_committed_count=0,
            tool_result_count=0,
        )

    caller_id: str | None = None
    callee_id: str | None = None
    started_at: str | None = None
    ended_at: str | None = None
    end_reason: Literal["hangup", "error", "timeout"] | None = None
    utterance_count = 0
    tool_staged_count = 0
    tool_committed_count = 0
    tool_result_count = 0
    saw_started = False
    saw_ended = False

    for env in envelopes:
        if isinstance(env.payload, CallStartedPayload):
            saw_started = True
            caller_id = env.payload.caller_id
            callee_id = env.payload.callee_id
            started_at = _iso(env.ts)
        elif isinstance(env.payload, CallEndedPayload):
            saw_ended = True
            end_reason = env.payload.reason
            ended_at = _iso(env.ts)
        elif env.kind == "utterance":
            utterance_count += 1
        elif env.kind == "tool_staged":
            tool_staged_count += 1
        elif env.kind == "tool_committed":
            tool_committed_count += 1
        elif env.kind == "tool_result":
            tool_result_count += 1

    if saw_ended:
        status: Literal["pending", "active", "ended", "failed"] = "ended"
    elif saw_started:
        # Per docstring: missing call_ended implies the call did not
        # close cleanly. The acceptance test exercises this path.
        status = "failed"
    else:
        # Envelopes exist but no call_started — this is unusual; treat
        # as pending until we have a richer signal.
        status = "pending"

    return CallSummary(
        call_id=call_id,
        caller_id=caller_id,
        callee_id=callee_id,
        started_at=started_at,
        ended_at=ended_at,
        status=status,
        end_reason=end_reason,
        utterance_count=utterance_count,
        tool_staged_count=tool_staged_count,
        tool_committed_count=tool_committed_count,
        tool_result_count=tool_result_count,
    )


# Re-export for callers that want a one-stop import.
def projection_kinds() -> Iterable[str]:  # pragma: no cover (helper)
    return ("transcript", "tool_timeline", "call_summary")
