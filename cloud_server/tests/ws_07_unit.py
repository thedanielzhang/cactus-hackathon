"""WS-07 unit tests — Pydantic shapes, session map, lock handling, audio harness.

Pure Python only: no Cactus dylib, no FastAPI runtime, no network. The
suite mirrors `test-plan-design-ws-07.md` §"Unit tests" — every test
in that section maps to a function here (or to a deliberate gap noted
in `Coverage gaps` of the verif worklog).

Imports always go through `cloud_server.inference` so a rename in
`schemas.py` flips this file red — DEC-005 / DEC-004 drift detection
on the WS-00 ↔ WS-07 seam.
"""

from __future__ import annotations

import asyncio
import json
import time
from datetime import datetime, timezone
from pathlib import Path

import pytest

from cloud_server.events import EventEnvelope, InMemoryEventLog, UtterancePayload
from cloud_server.inference import (
    CactusLMCompleteRequest,
    CactusLMCompleteResult,
    DuplicateStreamError,
    SessionRegistry,
    SttResponse,
    SttSessionOpen,
    StubLlmEngine,
    StubSttEngine,
    UnknownStreamError,
    stub_llm_complete,
)
from cloud_server.tests._harness.audio import (
    chunk_pcm,
    synthesize_silent_wav,
    wav_to_int16_pcm,
)


# --------------------------------------------------------------------
# LLM request/response validators (R-13 wire shape).
# --------------------------------------------------------------------


_FIXTURES = Path(__file__).parent / "fixtures"


def test_llm_request_accepts_ios_fixture() -> None:
    """`CactusLMCompleteRequest` parses the captured iOS request verbatim."""
    payload = json.loads((_FIXTURES / "llm_request_ios.json").read_text())
    parsed = CactusLMCompleteRequest.model_validate(payload)
    # Round-trip into a Python dict — drop None defaults so we compare
    # only the fields the fixture actually carries.
    dumped = parsed.model_dump(exclude_none=True)
    assert dumped["messages"][0]["role"] == "system"
    assert dumped["options"]["temperature"] == 0
    assert dumped["options"]["forceTools"] is True
    assert dumped["tools"][0]["name"] == "STAGE_CALLS"


def test_llm_request_rejects_missing_tools() -> None:
    """Drop `tools`; expect `ValidationError` on missing required field."""
    payload = json.loads((_FIXTURES / "llm_request_ios.json").read_text())
    payload.pop("tools")
    with pytest.raises(Exception) as excinfo:
        CactusLMCompleteRequest.model_validate(payload)
    assert "tools" in str(excinfo.value)


def test_llm_request_rejects_wrong_stop_sequences_type() -> None:
    """`stopSequences:"string"` must fail (strict list)."""
    payload = json.loads((_FIXTURES / "llm_request_ios.json").read_text())
    payload["options"]["stopSequences"] = "stop"
    with pytest.raises(Exception):
        CactusLMCompleteRequest.model_validate(payload)


def test_llm_response_matches_cactus_shape() -> None:
    """`CactusLMCompleteResult` validates the canonical stub response.

    Optional fields (`functionCalls`, `thinking`, `confidence`,
    `cloud_handoff`) all accept `None` / absent.
    """
    payload = json.loads((_FIXTURES / "llm_response_stub.json").read_text())
    parsed = CactusLMCompleteResult.model_validate(payload)
    assert parsed.functionCalls is not None
    assert parsed.functionCalls[0].name == "STAGE_CALLS"
    assert parsed.cloud_handoff is None


def test_stub_llm_complete_matches_fixture() -> None:
    """The Python stub's return is byte-equal to the committed fixture.

    Drift between `cloud_server.inference.stub.stub_llm_complete` and
    `cloud_server/tests/fixtures/llm_response_stub.json` is a bug —
    the fixture is the canonical wire shape; the stub is the in-process
    emitter. Keeping them in lock-step is what makes WS-15's CP2 dev
    loop reliable.
    """
    fixture = json.loads((_FIXTURES / "llm_response_stub.json").read_text())
    emitted = stub_llm_complete({"messages": [], "options": {}, "tools": []})
    assert emitted == fixture


# --------------------------------------------------------------------
# Session map logic for `/infer/stt/ws`.
# --------------------------------------------------------------------


def _open_frame(stream_id: str = "s1", speaker: str = "self") -> SttSessionOpen:
    return SttSessionOpen(
        call_id="c1",
        speaker=speaker,  # type: ignore[arg-type]
        stream_id=stream_id,
        sample_rate=16_000,
    )


@pytest.mark.asyncio
async def test_session_map_keyed_by_stream_id() -> None:
    """Two open sessions with disjoint stream_ids coexist."""
    reg = SessionRegistry()
    s1 = await reg.register(_open_frame("s1", "self"))
    s2 = await reg.register(_open_frame("s2", "peer"))
    assert s1.stream_id == "s1"
    assert s2.stream_id == "s2"
    assert reg.lookup("s1") is s1
    assert reg.lookup("s2") is s2
    assert reg.open_count() == 2


@pytest.mark.asyncio
async def test_session_map_rejects_duplicate_stream_id() -> None:
    """Re-opening the same `stream_id` raises `DuplicateStreamError`."""
    reg = SessionRegistry()
    await reg.register(_open_frame("s1"))
    with pytest.raises(DuplicateStreamError):
        await reg.register(_open_frame("s1"))


@pytest.mark.asyncio
async def test_session_close_releases_handle() -> None:
    """After `close(stream_id)`, lookup raises `UnknownStreamError`."""
    reg = SessionRegistry()
    await reg.register(_open_frame("s1"))
    await reg.close("s1")
    with pytest.raises(UnknownStreamError):
        reg.lookup("s1")
    with pytest.raises(UnknownStreamError):
        await reg.close("s1")  # second close is unknown.


# --------------------------------------------------------------------
# WAV → Int16 PCM chunking helpers.
# --------------------------------------------------------------------


def test_wav_to_pcm16_16k_mono(tmp_path) -> None:
    """`wav_to_int16_pcm` returns even-length Int16 bytes at the target rate."""
    wav = synthesize_silent_wav(tmp_path / "x.wav", duration_s=1.0, sample_rate=16_000)
    pcm = wav_to_int16_pcm(wav, target_sr=16_000, mono=True)
    # 1 second @ 16 kHz, mono, 16-bit = 32_000 bytes.
    assert len(pcm) == 32_000
    assert len(pcm) % 2 == 0


def test_chunk_into_frames_500ms_at_16k() -> None:
    """3-second buffer (48_000 samples @ 16 kHz) yields 6 frames of 8_000 samples each.

    NOTE: `test-plan-design-ws-07.md` says "3-second PCM buffer
    (96_000 samples)" — that's a plan-doc unit slip (96_000 samples
    @ 16 kHz is 6 seconds). The acceptance is 6 frames; we use the
    arithmetically-correct sample count.
    """
    pcm = b"\x00\x00" * 48_000  # 48_000 samples @ 16 kHz = 3.0 s.
    frames = chunk_pcm(pcm, frame_samples=8_000)
    assert len(frames) == 6
    assert all(len(f) == 16_000 for f in frames)


def test_chunk_zero_pads_partial_final_frame() -> None:
    """A partial final frame is zero-padded to a full frame."""
    pcm = b"\x00\x00" * 9_000  # 9_000 samples = 1.125 frames at 8_000 samples.
    frames = chunk_pcm(pcm, frame_samples=8_000)
    assert len(frames) == 2
    assert all(len(f) == 16_000 for f in frames)
    # Last frame: first 1_000 samples are real (2_000 bytes), rest zero.
    assert frames[1][2_000:] == b"\x00" * 14_000


def test_chunk_preserves_byte_order() -> None:
    """PCM16LE: first sample 0x1234 lands as 0x34 0x12 in the first chunk."""
    # Two-sample buffer, just to make the assertion clear.
    pcm = bytes([0x34, 0x12, 0x00, 0x00])
    frames = chunk_pcm(pcm, frame_samples=8_000)
    assert frames[0][:2] == b"\x34\x12"


# --------------------------------------------------------------------
# Per-session lock handling.
# --------------------------------------------------------------------


@pytest.mark.asyncio
async def test_per_session_lock_serializes_same_stream() -> None:
    """Two coroutines decoding the SAME stream must serialize."""
    reg = SessionRegistry()
    sess = await reg.register(_open_frame("s1"))
    engine = StubSttEngine(decode_latency_ms=50.0)
    timeline: list[tuple[str, float]] = []

    async def task(label: str) -> None:
        async with sess.lock:
            timeline.append((f"{label}-enter", time.perf_counter()))
            await engine.decode_chunk("s1", b"\x00" * 16_000)
            timeline.append((f"{label}-exit", time.perf_counter()))

    await asyncio.gather(task("a"), task("b"))
    # Reconstruct (enter, exit) pairs and assert no overlap.
    enters = sorted(t for label, t in timeline if label.endswith("-enter"))
    exits = sorted(t for label, t in timeline if label.endswith("-exit"))
    # Pair them up: first enter must come before first exit, second
    # enter must come at-or-after first exit (no overlap).
    assert enters[1] >= exits[0] - 0.001  # ~1 ms tolerance for scheduler jitter.


@pytest.mark.asyncio
async def test_per_session_lock_parallel_different_streams() -> None:
    """Two coroutines on DIFFERENT streams overlap (lock is per-session)."""
    reg = SessionRegistry()
    s1 = await reg.register(_open_frame("s1"))
    s2 = await reg.register(_open_frame("s2", "peer"))
    engine = StubSttEngine(decode_latency_ms=50.0)
    timeline: list[tuple[str, float]] = []

    async def task(label: str, sess) -> None:
        async with sess.lock:
            timeline.append((f"{label}-enter", time.perf_counter()))
            await engine.decode_chunk(sess.stream_id, b"\x00" * 16_000)
            timeline.append((f"{label}-exit", time.perf_counter()))

    await asyncio.gather(task("a", s1), task("b", s2))
    # Both must be inside their critical section concurrently.
    enters = sorted(t for label, t in timeline if label.endswith("-enter"))
    exits = sorted(t for label, t in timeline if label.endswith("-exit"))
    # enter[1] before exit[0] = overlap observed.
    assert enters[1] < exits[0]


@pytest.mark.asyncio
async def test_llm_global_lock_serializes_all_calls() -> None:
    """LLM engine holds a single asyncio.Lock; concurrent completes serialize.

    Acceptance is wall-clock-based: two ~50 ms `complete()` calls
    issued concurrently must take ≥100 ms total when serialized
    (parallel execution would be ~50 ms). We don't try to peek at
    the timestamps inside `complete()` because the lock acquisition
    happens before our outer `enter` marker — using elapsed time is
    the cleanest invariant the protocol guarantees.
    """
    engine = StubLlmEngine(sleep_ms=50.0)
    payload = json.loads((_FIXTURES / "llm_request_ios.json").read_text())
    request = CactusLMCompleteRequest.model_validate(payload)

    async def call() -> None:
        await engine.complete(request)

    start = time.perf_counter()
    await asyncio.gather(call(), call())
    elapsed = time.perf_counter() - start
    # Two serial 50ms sleeps = ≥100ms total. Parallel would be ~50ms.
    assert elapsed >= 0.095, (
        f"LLM lock did not serialize: total elapsed {elapsed*1000:.1f}ms "
        "(expected ≥95 ms for two 50 ms sleeps)"
    )


# --------------------------------------------------------------------
# StubSttEngine state-machine.
# --------------------------------------------------------------------


@pytest.mark.asyncio
async def test_stub_stt_advances_through_5_step_script() -> None:
    """Chunks 1–4 follow the canned salmon script; chunk 4 finalizes."""
    engine = StubSttEngine(decode_latency_ms=0.0)
    results = []
    for _ in range(5):
        results.append(await engine.decode_chunk("s1", b"\x00" * 16_000))
    assert results[0].transcript.pending == "I need"
    assert results[1].transcript.pending == "I need 15"
    assert results[2].transcript.pending == "I need 15 pounds"
    assert results[3].transcript.confirmed == "I need 15 pounds of salmon"
    assert results[3].is_final is True
    # Subsequent chunk: idle reply, no second finalization.
    assert results[4].is_final is False
    assert results[4].transcript.confirmed == ""


@pytest.mark.asyncio
async def test_stub_stt_state_per_stream_id() -> None:
    """Two streams advance independently."""
    engine = StubSttEngine(decode_latency_ms=0.0)
    a = await engine.decode_chunk("a", b"\x00")
    b = await engine.decode_chunk("b", b"\x00")
    assert a.transcript.pending == "I need"
    assert b.transcript.pending == "I need"
    a2 = await engine.decode_chunk("a", b"\x00")
    assert a2.transcript.pending == "I need 15"


# --------------------------------------------------------------------
# DEC-004 / DEC-005: finalization envelope shape.
# --------------------------------------------------------------------


def test_finalization_envelope_shape_matches_dec004_dec005() -> None:
    """Envelope built for the finalization path satisfies WS-00 invariants."""
    ts = datetime(2026, 4, 19, 12, 0, 0, tzinfo=timezone.utc)
    env = EventEnvelope(
        call_id="c-test",
        kind="utterance",
        subject="utterance",  # DEC-004: subject == kind.
        seq=None,             # DEC-005: server-assigned.
        ts=ts,
        payload=UtterancePayload(
            speaker="peer",
            text="I need 15 pounds of salmon",
            confirmed=True,
            ts_started=ts,
            ts_ended=ts,
        ),
    )
    assert env.subject == env.kind == "utterance"
    assert env.seq is None
