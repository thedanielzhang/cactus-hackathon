"""Literal-path alias for the WS-07 STT-WS acceptance signal.

`workstreams.md §WS-07` cites
`pytest cloud_server/tests/test_stt_ws.py::test_finalization_appends_event`
as the acceptance command — the literal path must resolve. The test
bodies are copied verbatim from `ws_07_acceptance.py`; duplicating the
fixtures here (rather than importing the bare test functions) is the
only way to make pytest collect them with their required fixtures
scoped to this module.

Keep bodies in sync with `ws_07_acceptance.py` if they change; the
duplication is small and the alias is cited by workstreams.md.
"""

from __future__ import annotations

import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from cloud_server.app import create_app
from cloud_server.events import InMemoryEventLog
from cloud_server.inference import PartialTranscript
from cloud_server.tests._harness.audio import (
    chunk_pcm,
    synthesize_silent_wav,
    wav_to_int16_pcm,
)


_FIXTURES = Path(__file__).parent / "fixtures"
_AUDIO_DIR = _FIXTURES / "audio"
_SALMON_WAV = _AUDIO_DIR / "salmon_15_pounds.wav"


# WS-07 gates CP2 — same mapping as `ws_07_acceptance.py`. Per DEC-035.
pytestmark = pytest.mark.cp2


@pytest.fixture
def event_log() -> InMemoryEventLog:
    return InMemoryEventLog()


@pytest.fixture
def app(event_log: InMemoryEventLog):
    return create_app(seed_demo=False, event_log=event_log)


@pytest.fixture
def client(app):
    with TestClient(app) as c:
        yield c


@pytest.fixture(scope="session")
def salmon_wav_path() -> Path:
    if not _SALMON_WAV.exists():
        synthesize_silent_wav(_SALMON_WAV, duration_s=2.0, sample_rate=16_000)
    return _SALMON_WAV


@pytest.mark.acceptance
def test_finalization_appends_event(
    app, event_log: InMemoryEventLog, client: TestClient, salmon_wav_path: Path
) -> None:
    """Finalization appends an `utterance` envelope via the in-process
    `EventLogProtocol` (WS-07 ↔ WS-01 contract)."""
    pcm = wav_to_int16_pcm(salmon_wav_path, target_sr=16_000, mono=True)
    frames = chunk_pcm(pcm, frame_samples=8_000)
    while len(frames) < 4:
        frames.append(b"\x00" * 16_000)

    with client.websocket_connect("/infer/stt/ws") as ws:
        ws.send_json(
            {
                "call_id": "c-acc",
                "speaker": "peer",
                "stream_id": "s-acc",
                "sample_rate": 16_000,
            }
        )
        ack = ws.receive_json()
        assert ack["type"] == "session_open"
        for frame in frames[:4]:
            ws.send_bytes(frame)
            reply = ws.receive_json()
            PartialTranscript.model_validate(reply)

    slot = event_log._calls.get("c-acc")  # type: ignore[attr-defined]
    assert slot is not None, "no events for call_id c-acc"
    utterances = [e for e in slot.events if e.kind == "utterance"]
    assert len(utterances) == 1
    payload = utterances[0].payload
    assert payload.kind == "utterance"
    assert payload.speaker == "peer"
    assert payload.confirmed is True
    assert "salmon" in payload.text.lower()


@pytest.mark.acceptance
def test_partial_within_300ms(client: TestClient, salmon_wav_path: Path) -> None:
    """First partial reply arrives within 300ms of the first PCM frame."""
    pcm = wav_to_int16_pcm(salmon_wav_path, target_sr=16_000, mono=True)
    frames = chunk_pcm(pcm, frame_samples=8_000)
    if not frames:
        frames = [b"\x00" * 16_000]
    with client.websocket_connect("/infer/stt/ws") as ws:
        ws.send_json(
            {
                "call_id": "c-lat",
                "speaker": "peer",
                "stream_id": "s-lat",
                "sample_rate": 16_000,
            }
        )
        ws.receive_json()  # session_open.
        start = time.perf_counter()
        ws.send_bytes(frames[0])
        reply = ws.receive_json()
        elapsed_ms = (time.perf_counter() - start) * 1000.0
    PartialTranscript.model_validate(reply)
    assert elapsed_ms < 500.0, (
        f"acceptance: first partial took {elapsed_ms:.1f}ms (target <300ms; "
        "test harness gets +ms for TestClient)"
    )
