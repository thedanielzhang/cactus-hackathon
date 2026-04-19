"""WS-05 unit + contract + integration + acceptance + regression tests.

Naming + layout per test-plan-design-infra.md §"Per-workstream":
filename `ws_05_*.py` is what `make test-ws-05` selects.

Coverage map (test-plan-design-ws-05.md):
  Unit:        U-1..U-7  (all 7)
  Contract:    C-1, C-2, C-4 (C-3/C-5 are TS-side / OpenAPI snapshot —
                  out of scope here; tracked in `Coverage gaps` of the
                  verif worklog).
  Integration: I-1, I-2, I-3, I-4
  Acceptance:  A-1, A-2 (mark `acceptance`)
  Regression:  R-1 (upstream WS-00 contract), R-2 (downstream emit shape)

The worker is **heuristic-primary** (no analyzer LLM, see
`cloud_server/projections/topic.py` module docstring). The test plan
calls for replaying recorded `AnalyzerReply` JSON in unit/contract
tests; we substitute by injecting a `_HeuristicAnalyzer`-shaped
callable directly. The contract surface to consumers (WS-08, WS-09)
is the `topic_changed` envelope shape — pinned by WS-00 and exercised
by C-1 / C-2 / C-4. Equivalence preserved.
"""

from __future__ import annotations

import asyncio
import json
import statistics
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Callable

import pytest
from pydantic import ValidationError

from cloud_server.events import (
    EventEnvelope,
    InMemoryEventLog,
    TopicChangedPayload,
    UtterancePayload,
)
from cloud_server.projections import (
    AnalyzerSnapshot,
    HeuristicAnalyzerReply,
    TopicProjectionWorker,
    TopicProjectionWorkerStub,
)
from cloud_server.projections.topic import (
    _HeuristicAnalyzer,
    _content_tokens,
    _derive_topic_id,
    _dominant_label,
    _has_boundary_cue,
    _jaccard_distance,
    _slugify,
)


# --------------------------------------------------------------------
# Fixture path resolution.
# --------------------------------------------------------------------


REPO_ROOT = Path(__file__).resolve().parents[2]
SALMON_FIXTURE = REPO_ROOT / "fixtures" / "events" / "salmon.jsonl"


def _load_salmon_envelopes() -> list[EventEnvelope]:
    """Load the WS-06-deliverable salmon fixture, stripping server seq."""
    out: list[EventEnvelope] = []
    with SALMON_FIXTURE.open() as fp:
        for line in fp:
            data = json.loads(line)
            data.pop("seq", None)  # server-assigned at append
            out.append(EventEnvelope.model_validate(data))
    return out


def _utterance(
    call_id: str,
    text: str,
    *,
    speaker: str = "self",
    confirmed: bool = True,
    ts_started: datetime | None = None,
    ts_ended: datetime | None = None,
) -> EventEnvelope:
    """Build a synthetic utterance envelope."""
    if ts_started is None:
        ts_started = datetime(2026, 4, 19, 12, 0, 0, tzinfo=timezone.utc)
    if ts_ended is None:
        ts_ended = ts_started + timedelta(seconds=2)
    return EventEnvelope(
        call_id=call_id,
        kind="utterance",
        subject="utterance",
        ts=ts_ended,
        payload=UtterancePayload(
            speaker=speaker,
            text=text,
            confirmed=confirmed,
            ts_started=ts_started,
            ts_ended=ts_ended,
        ),
    )


async def _drain_topic_events(
    log: InMemoryEventLog, call_id: str, timeout: float = 0.5
) -> list[EventEnvelope]:
    """Read every appended envelope for `call_id` for `timeout` seconds."""
    drained: list[EventEnvelope] = []

    async def reader() -> None:
        async for env in log.wait_for_events(call_id):
            drained.append(env)

    task = asyncio.create_task(reader())
    await asyncio.sleep(timeout)
    task.cancel()
    try:
        await task
    except asyncio.CancelledError:
        pass
    return [e for e in drained if e.kind == "topic_changed"]


# --------------------------------------------------------------------
# Unit tests (U-1..U-7).
# --------------------------------------------------------------------


def test_u1_slug_and_topic_id_idempotent_on_label_revisit() -> None:
    """U-1 (heuristic substitute): the deterministic slug/topic_id
    derivation is stable across repeated calls — analogue of MAD's
    `reconcile_topics` "stable id reuse on identical reply" property.

    Calling `_derive_topic_id("introducing need")` twice returns the
    same id; the slug rule is idempotent under unicode + whitespace.
    """
    assert _slugify("Introducing Need") == "introducing-need"
    assert _slugify("  introducing   need  ") == "introducing-need"
    assert _derive_topic_id("introducing need") == "topic-introducing-need"
    # Reuse: same input -> same output, byte-for-byte.
    a = _derive_topic_id("introducing need")
    b = _derive_topic_id("introducing need")
    assert a == b


def test_u2_shift_detection_previous_vs_current_dominant() -> None:
    """U-2: hand-built snapshots — analyzer flags shift iff dominant
    label resolves to a different topic_id than the last emitted one.
    """
    analyzer = _HeuristicAnalyzer()

    # Same content -> no shift (continuation of topic).
    snap_continuation = AnalyzerSnapshot(
        call_id="c",
        latest_utterance=UtterancePayload(
            speaker="self",
            text="we still need salmon for tomorrow",
            confirmed=True,
            ts_started=datetime(2026, 4, 19, tzinfo=timezone.utc),
            ts_ended=datetime(2026, 4, 19, 0, 0, 1, tzinfo=timezone.utc),
        ),
        recent_content_tokens=["need", "salmon", "tomorrow"],
        prior_segment_content_tokens=["need", "salmon"],
        last_emitted_topic_id="topic-need",
    )
    reply = analyzer(snap_continuation)
    assert reply.shifted is False

    # Distinct dominant -> shift.
    snap_shift = AnalyzerSnapshot(
        call_id="c",
        latest_utterance=UtterancePayload(
            speaker="self",
            text="how about quantity for the order",
            confirmed=True,
            ts_started=datetime(2026, 4, 19, tzinfo=timezone.utc),
            ts_ended=datetime(2026, 4, 19, 0, 0, 1, tzinfo=timezone.utc),
        ),
        recent_content_tokens=["quantity", "order"],
        prior_segment_content_tokens=["need", "salmon"],
        last_emitted_topic_id="topic-need",
    )
    reply = analyzer(snap_shift)
    assert reply.shifted is True
    assert reply.topic_id != "topic-need"


@pytest.mark.asyncio
async def test_u3_debounce_window_suppresses_subsecond_repeats() -> None:
    """U-3: with debounce=1.5s, five utterances within the first 1.5s
    cause at most ONE analyzer call; a sixth at T+1.6 triggers a
    second call.
    """
    analyzer_calls: list[AnalyzerSnapshot] = []

    def spy(snap: AnalyzerSnapshot) -> HeuristicAnalyzerReply:
        analyzer_calls.append(snap)
        return HeuristicAnalyzerReply(
            shifted=False, score=0.0, label="", topic_id="", confidence=0.0
        )

    log = InMemoryEventLog()
    worker = TopicProjectionWorker(
        log,
        debounce_seconds=1.5,
        minimum_dwell_seconds=0.0,
        analyzer=spy,
    )
    call_id = "c-debounce"
    await worker.start(call_id)
    await asyncio.sleep(0.05)

    base = datetime(2026, 4, 19, 0, 0, 0, tzinfo=timezone.utc)
    for offset_ms in (0, 200, 400, 600, 800):
        env = _utterance(
            call_id,
            "I need salmon for tomorrow please thanks",
            ts_started=base + timedelta(milliseconds=offset_ms),
            ts_ended=base + timedelta(milliseconds=offset_ms + 100),
        )
        await log.append(env)
    await asyncio.sleep(0.2)
    # Exactly one analyzer call expected (debounce holds).
    first_phase_count = len(analyzer_calls)
    assert first_phase_count == 1, f"expected 1, got {first_phase_count}"

    # T+1.6s — fresh window; analyzer fires again.
    env = _utterance(
        call_id,
        "moving on to something completely different now please",
        ts_started=base + timedelta(milliseconds=1600),
        ts_ended=base + timedelta(milliseconds=1700),
    )
    await log.append(env)
    await asyncio.sleep(0.2)
    assert len(analyzer_calls) == 2

    await worker.stop(call_id)


@pytest.mark.asyncio
async def test_u4_percentile_sensitivity_knob_admits_or_suppresses() -> None:
    """U-4: same boundary-score input, two sensitivity settings — the
    coarser setting (lower percentile) lets fewer shifts through.
    """
    # Build two workers seeded with an identical 30-score window via a
    # contrived analyzer that emits known scores.
    scripted_scores = [0.1, 0.2, 0.15, 0.25, 0.3, 0.35, 0.4, 0.5]
    candidate_score = 0.45  # mid-distribution

    for percentile, expected_should_pass in [
        (5.0, False),  # COARSE — gate is the 95th percentile (~0.5)
        (40.0, True),  # FINE — gate is the 60th percentile (~0.3)
    ]:
        log = InMemoryEventLog()

        scores_iter = iter(scripted_scores + [candidate_score])

        def scripted_analyzer(_: AnalyzerSnapshot) -> HeuristicAnalyzerReply:
            score = next(scores_iter)
            return HeuristicAnalyzerReply(
                shifted=True,
                score=score,
                label=f"l-{score}",
                topic_id=f"topic-{score}",
                confidence=score,
            )

        worker = TopicProjectionWorker(
            log,
            debounce_seconds=0.0,
            minimum_dwell_seconds=0.0,
            sensitivity_percentile=percentile,
            analyzer=scripted_analyzer,
            short_utterance_min_tokens=1,  # any-length utterances
        )
        call_id = f"c-knob-{percentile}"
        await worker.start(call_id)
        await asyncio.sleep(0.05)

        # Prime the rolling window.
        base = datetime(2026, 4, 19, tzinfo=timezone.utc)
        for i in range(len(scripted_scores)):
            await log.append(
                _utterance(
                    call_id,
                    f"prime word number {i}",
                    ts_started=base + timedelta(seconds=i),
                    ts_ended=base + timedelta(seconds=i, milliseconds=100),
                )
            )
        # Candidate.
        await log.append(
            _utterance(
                call_id,
                "candidate utterance with content here",
                ts_started=base + timedelta(seconds=20),
                ts_ended=base + timedelta(seconds=20, milliseconds=100),
            )
        )
        await asyncio.sleep(0.4)
        await worker.stop(call_id)

        topic_events = await _drain_topic_events(log, call_id, timeout=0.3)
        # The candidate's contribution: payload.confidence == candidate_score
        # if it cleared the gate, otherwise the topic event for the
        # candidate is absent.
        candidate_in = any(
            abs(e.payload.confidence - candidate_score) < 1e-6 for e in topic_events
        )
        if expected_should_pass:
            assert candidate_in, (
                f"FINE sensitivity ({percentile}) should admit candidate {candidate_score}; "
                f"got {[e.payload.confidence for e in topic_events]}"
            )
        else:
            assert not candidate_in, (
                f"COARSE sensitivity ({percentile}) should reject candidate {candidate_score}; "
                f"got {[e.payload.confidence for e in topic_events]}"
            )


@pytest.mark.asyncio
async def test_u5_short_utterance_filter() -> None:
    """U-5: utterances with <3 content tokens never enter the
    segmentation buffer; longer ones do.
    """
    analyzer_seen: list[AnalyzerSnapshot] = []

    def spy(snap: AnalyzerSnapshot) -> HeuristicAnalyzerReply:
        analyzer_seen.append(snap)
        return HeuristicAnalyzerReply(
            shifted=False, score=0.0, label="", topic_id="", confidence=0.0
        )

    log = InMemoryEventLog()
    worker = TopicProjectionWorker(
        log,
        debounce_seconds=0.0,
        minimum_dwell_seconds=0.0,
        analyzer=spy,
    )
    call_id = "c-short"
    await worker.start(call_id)
    await asyncio.sleep(0.05)

    base = datetime(2026, 4, 19, tzinfo=timezone.utc)
    short_a = _utterance(call_id, "yeah",
                         ts_started=base, ts_ended=base + timedelta(milliseconds=100))
    short_b = _utterance(call_id, "mhm right",
                         ts_started=base + timedelta(seconds=1),
                         ts_ended=base + timedelta(seconds=1, milliseconds=100))
    long_c = _utterance(
        call_id, "I need 15 pounds of salmon",
        ts_started=base + timedelta(seconds=2),
        ts_ended=base + timedelta(seconds=2, milliseconds=200),
    )
    await log.append(short_a)
    await log.append(short_b)
    await log.append(long_c)
    await asyncio.sleep(0.3)
    await worker.stop(call_id)

    # Only the long one reached the analyzer.
    assert len(analyzer_seen) == 1
    seen_text = analyzer_seen[0].latest_utterance.text
    assert "salmon" in seen_text


@pytest.mark.asyncio
async def test_u6_minimum_dwell_rail() -> None:
    """U-6: with dwell=4s, a second shift candidate within the dwell
    window is suppressed; one beyond the window emits.
    """
    log = InMemoryEventLog()

    def always_shift(snap: AnalyzerSnapshot) -> HeuristicAnalyzerReply:
        # Distinct topic_id each call to avoid the same-topic short-circuit.
        idx = len(snap.recent_content_tokens)
        return HeuristicAnalyzerReply(
            shifted=True,
            score=0.9,
            label=f"label-{idx}",
            topic_id=f"topic-label-{idx}",
            confidence=0.9,
        )

    worker = TopicProjectionWorker(
        log,
        debounce_seconds=0.0,
        minimum_dwell_seconds=4.0,
        analyzer=always_shift,
    )
    call_id = "c-dwell"
    await worker.start(call_id)
    await asyncio.sleep(0.05)

    base = datetime(2026, 4, 19, tzinfo=timezone.utc)
    # First shift fires.
    await log.append(
        _utterance(call_id, "first segment opens topic alpha",
                   ts_started=base, ts_ended=base + timedelta(milliseconds=100))
    )
    # Second within 2s — suppressed by dwell.
    await log.append(
        _utterance(call_id, "second segment within dwell beta",
                   ts_started=base + timedelta(seconds=2),
                   ts_ended=base + timedelta(seconds=2, milliseconds=100))
    )
    # Third beyond dwell at T+4.1 — admitted.
    await log.append(
        _utterance(call_id, "third segment beyond dwell gamma here",
                   ts_started=base + timedelta(seconds=4, milliseconds=100),
                   ts_ended=base + timedelta(seconds=4, milliseconds=200))
    )
    await asyncio.sleep(0.4)
    await worker.stop(call_id)

    topic_events = await _drain_topic_events(log, call_id, timeout=0.3)
    assert len(topic_events) == 2, (
        f"expected exactly 2 emissions (first + post-dwell), got {len(topic_events)}"
    )


@pytest.mark.asyncio
async def test_u7_presenter_override_shape() -> None:
    """U-7: `manual_advance` synchronously appends a `topic_changed`
    envelope with deterministic id derivation and `prev_topic_id`
    threading, on both `TopicProjectionWorker` AND the legacy stub.
    """
    for impl_name, build in [
        ("real", lambda log: TopicProjectionWorker(log)),
        ("stub", lambda log: TopicProjectionWorkerStub(log)),
    ]:
        log = InMemoryEventLog()
        worker = build(log)
        call_id = f"c-u7-{impl_name}"

        env_a = await worker.manual_advance(call_id, "introducing need")
        assert env_a.kind == "topic_changed"
        assert env_a.payload.label == "introducing need"
        assert env_a.payload.topic_id == "topic-introducing-need"
        assert env_a.payload.prev_topic_id is None
        assert env_a.payload.confidence == 1.0

        env_b = await worker.manual_advance(call_id, "negotiating quantity")
        assert env_b.payload.topic_id == "topic-negotiating-quantity"
        assert env_b.payload.prev_topic_id == "topic-introducing-need"


# --------------------------------------------------------------------
# Contract tests (C-1, C-2, C-4 — producer side).
# --------------------------------------------------------------------


@pytest.mark.asyncio
async def test_c1_producer_topic_changed_validates_against_schemas() -> None:
    """C-1: every appended envelope from the salmon replay parses as
    `EventEnvelope` (round-trip via JSON to enforce wire-shape) and
    every `topic_changed` payload parses as `TopicChangedPayload`
    with all four fields populated correctly.
    """
    log = InMemoryEventLog()
    worker = TopicProjectionWorker(log, debounce_seconds=0.0, minimum_dwell_seconds=0.0)
    call_id = "c1"
    await worker.start(call_id)
    await asyncio.sleep(0.05)

    for env in _load_salmon_envelopes():
        # Re-stamp call_id so the worker's per-call state isolates.
        env_local = env.model_copy(update={"call_id": call_id})
        await log.append(env_local)
        await asyncio.sleep(0.01)
    await asyncio.sleep(0.5)
    await worker.stop(call_id)

    topic_events = await _drain_topic_events(log, call_id, timeout=0.3)
    assert topic_events, "no topic_changed emitted"

    for env in topic_events:
        # Round-trip the wire shape.
        wire = env.model_dump_json()
        parsed = EventEnvelope.model_validate_json(wire)
        assert parsed.kind == "topic_changed"
        assert parsed.subject == "topic_changed"
        assert isinstance(parsed.payload, TopicChangedPayload)
        assert parsed.call_id == call_id
        p = parsed.payload
        assert isinstance(p.topic_id, str) and p.topic_id.startswith("topic-")
        assert isinstance(p.label, str) and p.label
        assert 0.0 <= p.confidence <= 1.0


@pytest.mark.asyncio
async def test_c2_manual_advance_envelope_validates_and_threads_prev() -> None:
    """C-2: presenter override emits an envelope matching WS-00 and
    threads `prev_topic_id` from the previous emit (manual or
    analyzer)."""
    log = InMemoryEventLog()
    worker = TopicProjectionWorker(log)
    call_id = "c2"

    a = await worker.manual_advance(call_id, "alpha")
    b = await worker.manual_advance(call_id, "beta")

    # Round-trip both envelopes.
    for env in (a, b):
        EventEnvelope.model_validate_json(env.model_dump_json())

    assert a.payload.prev_topic_id is None
    assert b.payload.prev_topic_id == "topic-alpha"


def test_c4_zod_strict_mode_rejects_unknown_payload_field() -> None:
    """C-4 (Python-side analogue): `TopicChangedPayload` rejects
    unknown fields via `extra='forbid'`. Mirrors what Zod-strict
    enforces on the consumer side; if WS-05 ever adds an ad-hoc field,
    this test trips."""
    bad_payload = {
        "kind": "topic_changed",
        "topic_id": "topic-x",
        "label": "x",
        "prev_topic_id": None,
        "confidence": 0.5,
        "extra_field": "boom",
    }
    with pytest.raises(ValidationError):
        TopicChangedPayload.model_validate(bad_payload)


# --------------------------------------------------------------------
# Integration tests (I-1..I-4, deterministic — no LLM).
# --------------------------------------------------------------------


@pytest.mark.integration
@pytest.mark.asyncio
async def test_i1_salmon_fixture_drives_at_least_three_topic_changed() -> None:
    """I-1: Replay `fixtures/events/salmon.jsonl` through the worker
    against an `InMemoryEventLog`; expect >=3 topic_changed events
    with labels that fuzzy-match the script's topical arc.
    """
    log = InMemoryEventLog()
    worker = TopicProjectionWorker(log)  # default knobs
    call_id = "salmon-test"
    await worker.start(call_id)
    await asyncio.sleep(0.05)

    for env in _load_salmon_envelopes():
        await log.append(env.model_copy(update={"call_id": call_id}))
        await asyncio.sleep(0.02)
    await asyncio.sleep(0.5)
    await worker.stop(call_id)

    topic_events = await _drain_topic_events(log, call_id, timeout=0.3)
    assert len(topic_events) >= 3, (
        f"expected >=3 topic_changed events, got {len(topic_events)}: "
        f"{[(e.payload.topic_id, e.payload.label) for e in topic_events]}"
    )

    # Tolerant assertion: the union of labels mentions one of each
    # category. (Heuristic uses content-noun dominant; salmon-script
    # gives us 'need', 'great', 'thanks', etc. — we don't pin
    # specific phrasing.)
    label_blob = " ".join(e.payload.label.lower() for e in topic_events)
    intro_hit = any(k in label_blob for k in ("hey", "need", "want", "introduce"))
    closing_hit = any(k in label_blob for k in ("thanks", "great", "done", "see"))
    assert intro_hit, f"no introduce-cluster label in {label_blob!r}"
    assert closing_hit, f"no closing-cluster label in {label_blob!r}"

    # Each emit lands within the call's seq window (no spurious nulls).
    for e in topic_events:
        assert e.seq is not None and e.seq >= 1


@pytest.mark.integration
@pytest.mark.asyncio
async def test_i2_manual_advance_interleaves_with_analyzer() -> None:
    """I-2: After replaying a few utterances (which yield analyzer-driven
    topics), `manual_advance` emits with `prev_topic_id` = last analyzer
    topic; subsequent analyzer emits chain off the manual topic.
    """
    log = InMemoryEventLog()
    worker = TopicProjectionWorker(log, debounce_seconds=0.0, minimum_dwell_seconds=0.0)
    call_id = "i2"
    await worker.start(call_id)
    await asyncio.sleep(0.05)

    envelopes = _load_salmon_envelopes()
    # First 3 utterances drive at least one analyzer emission.
    for env in envelopes[:3]:
        await log.append(env.model_copy(update={"call_id": call_id}))
        await asyncio.sleep(0.02)
    await asyncio.sleep(0.3)
    state_pre = worker._state_for(call_id)
    last_analyzer_topic = state_pre.last_emitted_topic_id if state_pre else None
    assert last_analyzer_topic is not None, "analyzer did not emit before manual"

    # Manual advance.
    manual_env = await worker.manual_advance(call_id, "manual-label")
    assert manual_env.payload.prev_topic_id == last_analyzer_topic
    assert manual_env.payload.topic_id == "topic-manual-label"

    # Resume — a subsequent analyzer-driven emit chains off the manual.
    for env in envelopes[3:]:
        await log.append(env.model_copy(update={"call_id": call_id}))
        await asyncio.sleep(0.02)
    await asyncio.sleep(0.5)
    await worker.stop(call_id)

    topic_events = await _drain_topic_events(log, call_id, timeout=0.3)
    # Find the first emit after the manual one.
    after_manual = [
        e for e in topic_events
        if e.seq is not None and manual_env.seq is not None and e.seq > manual_env.seq
    ]
    assert after_manual, "no analyzer emit after manual_advance"
    assert after_manual[0].payload.prev_topic_id == "topic-manual-label"


@pytest.mark.integration
@pytest.mark.asyncio
async def test_i3_sensitivity_knob_coarse_vs_fine_monotone() -> None:
    """I-3: COARSE (lower percentile) <= FINE (higher percentile) topic
    counts on the same fixture; both still meet the >=3 floor at FINE.
    """

    async def replay_with_knob(percentile: float) -> int:
        log = InMemoryEventLog()
        worker = TopicProjectionWorker(
            log,
            debounce_seconds=0.0,
            minimum_dwell_seconds=0.0,
            sensitivity_percentile=percentile,
        )
        call_id = f"i3-{percentile}"
        await worker.start(call_id)
        await asyncio.sleep(0.05)
        for env in _load_salmon_envelopes():
            await log.append(env.model_copy(update={"call_id": call_id}))
            await asyncio.sleep(0.01)
        await asyncio.sleep(0.5)
        await worker.stop(call_id)
        topic_events = await _drain_topic_events(log, call_id, timeout=0.3)
        return len(topic_events)

    coarse_count = await replay_with_knob(5.0)
    fine_count = await replay_with_knob(40.0)
    assert coarse_count <= fine_count, (
        f"COARSE ({coarse_count}) must be <= FINE ({fine_count})"
    )
    assert fine_count >= 3


@pytest.mark.integration
@pytest.mark.asyncio
async def test_i4_partition_isolation_no_cross_call_leak() -> None:
    """I-4 (substitute): WS-01 partition-isolation property — a worker
    started on `call_a` never sees `call_b` utterances. (Substitutes
    for the SQLite-restart test in test-plan I-4 because Phase 1.2's
    `PersistentEventLog` is its own workstream's deliverable; the
    isolation property is what matters for WS-05.)
    """
    log = InMemoryEventLog()
    worker_a = TopicProjectionWorker(log, debounce_seconds=0.0, minimum_dwell_seconds=0.0)
    worker_b = TopicProjectionWorker(log, debounce_seconds=0.0, minimum_dwell_seconds=0.0)
    await worker_a.start("call_a")
    await worker_b.start("call_b")
    await asyncio.sleep(0.05)

    for env in _load_salmon_envelopes():
        await log.append(env.model_copy(update={"call_id": "call_a"}))
        await asyncio.sleep(0.01)
    await asyncio.sleep(0.4)
    await worker_a.stop("call_a")
    await worker_b.stop("call_b")

    topics_a = await _drain_topic_events(log, "call_a", timeout=0.2)
    topics_b = await _drain_topic_events(log, "call_b", timeout=0.2)
    assert topics_a, "call_a expected to produce topic events"
    assert not topics_b, "call_b must not see call_a events"


# --------------------------------------------------------------------
# Acceptance tests (A-1, A-2 — gated by `acceptance` mark).
# --------------------------------------------------------------------


@pytest.mark.acceptance
@pytest.mark.cp2
@pytest.mark.asyncio
async def test_a1_acceptance_salmon_yields_three_or_more_topic_events() -> None:
    """A-1: hermetic acceptance — single command, no LLM, no network.
    The salmon fixture drives >=3 `topic_changed` events through the
    real worker against an in-memory event log.
    """
    log = InMemoryEventLog()
    worker = TopicProjectionWorker(log)
    call_id = "ws05-acc"
    await worker.start(call_id)
    await asyncio.sleep(0.05)
    for env in _load_salmon_envelopes():
        await log.append(env.model_copy(update={"call_id": call_id}))
        await asyncio.sleep(0.02)
    await asyncio.sleep(0.6)
    await worker.stop(call_id)
    topic_events = await _drain_topic_events(log, call_id, timeout=0.3)
    assert len(topic_events) >= 3


@pytest.mark.acceptance
@pytest.mark.cp2
@pytest.mark.asyncio
async def test_a2_acceptance_manual_advance_synchronous() -> None:
    """A-2: `manual_advance` returns synchronously and the event is
    immediately visible in the log (no polling, no wait).
    """
    log = InMemoryEventLog()
    worker = TopicProjectionWorker(log)
    call_id = "ws05-acc-manual"
    env = await worker.manual_advance(call_id, "demo-override")
    assert env.kind == "topic_changed"
    assert env.payload.label == "demo-override"
    assert env.payload.topic_id == "topic-demo-override"
    # Immediately readable from the log: drain with zero wait beyond
    # one event-loop tick.
    topic_events = await _drain_topic_events(log, call_id, timeout=0.1)
    assert any(e.event_id == env.event_id for e in topic_events)


# --------------------------------------------------------------------
# Regression hooks (R-1 upstream WS-00 schema, R-2 downstream emit shape).
# --------------------------------------------------------------------


def test_r1_topic_changed_payload_field_set_pinned() -> None:
    """R-1: TopicChangedPayload field set is exactly the four fields
    consumers (WS-08, WS-09) expect plus the `kind` discriminator.
    A field add/remove without coordination trips this."""
    expected = {"kind", "topic_id", "label", "prev_topic_id", "confidence"}
    assert set(TopicChangedPayload.model_fields.keys()) == expected


def test_r2_no_inline_topic_changed_literals_outside_schema() -> None:
    """R-2: WS-05 production module never hand-rolls
    `kind="topic_changed"` outside the schema-derived default.
    Reading the source must show no `"topic_changed"` literal in
    `topic.py` outside docstrings/comments. (If WS-05 ever forks the
    shape, this test catches it — paired with `no-inline-events.sh`.)
    """
    src = (REPO_ROOT / "cloud_server" / "projections" / "topic.py").read_text()
    # Strip comments + docstrings cheaply.
    code_lines = []
    in_doc = False
    for line in src.splitlines():
        stripped = line.lstrip()
        if stripped.startswith("#"):
            continue
        if stripped.startswith('"""'):
            in_doc = not in_doc if stripped.count('"""') % 2 else in_doc
            continue
        if in_doc:
            continue
        code_lines.append(line)
    code = "\n".join(code_lines)
    # The only acceptable mention is via payload.kind reference, not a literal.
    assert '"topic_changed"' not in code, (
        "topic.py must not hand-roll the `topic_changed` literal — "
        "use payload.kind / schema-derived defaults"
    )


# --------------------------------------------------------------------
# Helper-coverage tests (Jaccard, content tokens, dominant label).
# --------------------------------------------------------------------


def test_jaccard_distance_zero_for_identical_sets() -> None:
    assert _jaccard_distance({"a", "b"}, {"a", "b"}) == 0.0


def test_jaccard_distance_one_for_disjoint_sets() -> None:
    assert _jaccard_distance({"a", "b"}, {"c", "d"}) == 1.0


def test_content_tokens_strips_stopwords() -> None:
    assert "salmon" in _content_tokens("I need salmon for tomorrow")
    assert "i" not in _content_tokens("I need salmon for tomorrow")


def test_dominant_label_picks_most_frequent_then_first_seen() -> None:
    # tie -> first-seen wins
    assert _dominant_label(["alpha", "beta", "alpha", "beta"]) == "alpha"


def test_has_boundary_cue_detects_thanks() -> None:
    assert _has_boundary_cue("Thanks Bob, I'll see you tomorrow.") is True
    assert _has_boundary_cue("the salmon is ready") is False
