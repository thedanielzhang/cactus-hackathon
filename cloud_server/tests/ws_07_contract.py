"""WS-07 contract tests — FastAPI `TestClient` against `create_app()`.

Producer-side contract tests for `/infer/llm`, `/infer/stt`, and
`/infer/stt/ws`. The Cactus engines are replaced by the in-process
stubs (the `create_app` factory defaults to stub mode unless
`CACTUS_HACK_USE_STUB=0` is set in the env). No dylib load.

Mirrors `test-plan-design-ws-07.md` §"Contract tests".
"""

from __future__ import annotations

import base64
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from cloud_server.app import create_app
from cloud_server.events import InMemoryEventLog
from cloud_server.inference import CactusLMCompleteResult


_FIXTURES = Path(__file__).parent / "fixtures"


@pytest.fixture
def event_log() -> InMemoryEventLog:
    return InMemoryEventLog()


@pytest.fixture
def app(event_log: InMemoryEventLog):
    return create_app(seed_demo=False, event_log=event_log)


@pytest.fixture
def client(app):
    # `with TestClient(app):` runs FastAPI lifespan events; we don't
    # need them here but it keeps WebSocket support enabled.
    with TestClient(app) as c:
        yield c


# ====================================================================
# /infer/llm
# ====================================================================


def test_llm_accepts_exact_ios_request_shape(client: TestClient) -> None:
    """POST the unmodified iOS fixture; assert response keys and shape."""
    payload = json.loads((_FIXTURES / "llm_request_ios.json").read_text())
    response = client.post("/infer/llm", json=payload)
    assert response.status_code == 200
    body = response.json()
    parsed = CactusLMCompleteResult.model_validate(body)
    assert parsed.functionCalls is not None
    assert parsed.functionCalls[0].name == "STAGE_CALLS"
    assert "topic_guess" in parsed.functionCalls[0].arguments


def test_llm_response_carries_canonical_shape_keys(client: TestClient) -> None:
    """Every key WS-15's parser keys off must be present in the response.

    Optional fields may be absent or null; required fields must be
    present with the right runtime types.
    """
    payload = json.loads((_FIXTURES / "llm_request_ios.json").read_text())
    body = client.post("/infer/llm", json=payload).json()
    assert isinstance(body["response"], str)
    assert isinstance(body["timeToFirstTokenMs"], (int, float))
    assert isinstance(body["totalTimeMs"], (int, float))


def test_llm_rejects_drift(client: TestClient) -> None:
    """Bad type for `options.temperature` (string instead of number) → 422."""
    payload = json.loads((_FIXTURES / "llm_request_ios.json").read_text())
    payload["options"]["temperature"] = "0"  # wrong: string.
    response = client.post("/infer/llm", json=payload)
    assert response.status_code == 422
    body = response.json()
    assert "temperature" in json.dumps(body)


def test_llm_rejects_unknown_field(client: TestClient) -> None:
    """`extra="forbid"` on the request — unknown top-level field is 422."""
    payload = json.loads((_FIXTURES / "llm_request_ios.json").read_text())
    payload["bogus_field"] = 1
    response = client.post("/infer/llm", json=payload)
    assert response.status_code == 422


# ====================================================================
# /infer/stt (non-streaming)
# ====================================================================


def test_post_stt_returns_canned_transcript(client: TestClient) -> None:
    """POST one chunk; expect the first stub script entry."""
    body = {
        "call_id": "c1",
        "speaker": "peer",
        "stream_id": "post-1",
        "sample_rate": 16_000,
        "pcm_b64": base64.b64encode(b"\x00" * 16_000).decode("ascii"),
    }
    r = client.post("/infer/stt", json=body)
    assert r.status_code == 200
    data = r.json()
    assert set(data.keys()) >= {"confirmed", "pending", "confidence"}
    assert data["pending"] == "I need"


def test_post_stt_rejects_bad_pcm_b64(client: TestClient) -> None:
    body = {
        "call_id": "c1",
        "speaker": "peer",
        "stream_id": "post-2",
        "sample_rate": 16_000,
        "pcm_b64": "!!!not_base64!!!",
    }
    r = client.post("/infer/stt", json=body)
    assert r.status_code == 400


# ====================================================================
# /infer/stt/ws
# ====================================================================


def test_ws_first_frame_schema(client: TestClient) -> None:
    """Valid first frame → `session_open` ack."""
    with client.websocket_connect("/infer/stt/ws") as ws:
        ws.send_json(
            {"call_id": "c1", "speaker": "peer", "stream_id": "s-ws-1", "sample_rate": 16_000}
        )
        ack = ws.receive_json()
        assert ack["type"] == "session_open"
        assert ack["stream_id"] == "s-ws-1"


def test_ws_chunk_reply_shape(client: TestClient) -> None:
    """After session-open, send a binary PCM frame; reply matches `SttResponse`."""
    with client.websocket_connect("/infer/stt/ws") as ws:
        ws.send_json(
            {"call_id": "c1", "speaker": "peer", "stream_id": "s-ws-2", "sample_rate": 16_000}
        )
        ws.receive_json()  # session_open ack.
        ws.send_bytes(b"\x00" * 16_000)
        reply = ws.receive_json()
        assert set(reply.keys()) >= {"confirmed", "pending", "confidence"}
        assert reply["pending"] == "I need"


def test_ws_malformed_first_frame_closes_1008(client: TestClient) -> None:
    """Missing `sample_rate` in first frame → close with policy code."""
    from starlette.websockets import WebSocketDisconnect

    with client.websocket_connect("/infer/stt/ws") as ws:
        ws.send_json({"call_id": "c1", "speaker": "peer", "stream_id": "s-ws-3"})
        # Server closes; receive_json raises WebSocketDisconnect.
        with pytest.raises(WebSocketDisconnect) as excinfo:
            ws.receive_json()
        assert excinfo.value.code == 1008


def test_ws_finalization_writes_utterance_via_event_log(
    app, event_log: InMemoryEventLog, client: TestClient
) -> None:
    """Drive 4 chunks through; assert finalization appends to the log.

    Crucially this asserts via the in-process `event_log.append` path
    (the same `EventLogProtocol` instance the app is constructed with),
    NOT via an HTTP roundtrip back to the server. That's the WS-07 ↔
    WS-01 contract.
    """
    with client.websocket_connect("/infer/stt/ws") as ws:
        ws.send_json(
            {
                "call_id": "c-final",
                "speaker": "peer",
                "stream_id": "s-final",
                "sample_rate": 16_000,
            }
        )
        ws.receive_json()  # session_open.
        # 4 chunks: triggers the finalization at chunk 4.
        for _ in range(4):
            ws.send_bytes(b"\x00" * 16_000)
            ws.receive_json()
    # The in-memory log should have exactly one envelope with kind='utterance'.
    slot = event_log._calls.get("c-final")  # type: ignore[attr-defined]
    assert slot is not None
    utts = [e for e in slot.events if e.kind == "utterance"]
    assert len(utts) == 1
    payload = utts[0].payload
    assert payload.kind == "utterance"
    assert payload.speaker == "peer"
    assert payload.confirmed is True
    assert "salmon" in payload.text.lower()


def test_ws_session_id_collision_closes(client: TestClient) -> None:
    """Two sockets opening with the same `stream_id` — second is rejected.

    First socket opens cleanly; second's session-open is rejected with
    code 1008 because the stream_id is already in the registry.
    """
    from starlette.websockets import WebSocketDisconnect

    with client.websocket_connect("/infer/stt/ws") as ws_a:
        ws_a.send_json(
            {"call_id": "c1", "speaker": "self", "stream_id": "dup", "sample_rate": 16_000}
        )
        ws_a.receive_json()  # session_open ack on the first socket.

        with client.websocket_connect("/infer/stt/ws") as ws_b:
            ws_b.send_json(
                {"call_id": "c1", "speaker": "peer", "stream_id": "dup", "sample_rate": 16_000}
            )
            with pytest.raises(WebSocketDisconnect) as excinfo:
                ws_b.receive_json()
            assert excinfo.value.code == 1008
