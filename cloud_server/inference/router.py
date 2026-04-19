"""FastAPI router for `/infer/llm`, `/infer/stt`, `/infer/stt/ws` (R-04, R-13, R-25).

The router is engine-agnostic: it binds to the `LlmEngine` / `SttEngine`
protocols defined in `cloud_server.inference.engine`, plus an
`EventLogProtocol` (WS-01) for the streaming-STT finalization path.

`build_router(...)` is the only public entry point. The app factory
(`cloud_server.app.create_app`) instantiates engines, an
`EventLogProtocol` (in-memory in dev / SQLite in production), and a
`SessionRegistry`, then mounts the returned router under no prefix
(routes are pre-prefixed with `/infer`).

Wire shapes (do NOT drift):
- `POST /infer/llm` body  : `CactusLMCompleteRequest`  -> `CactusLMCompleteResult`.
- `POST /infer/stt` body  : `SttPostRequest`           -> `SttResponse`.
- `WS  /infer/stt/ws`     : first text frame `SttSessionOpen`,
                            ack `{"type":"session_open","stream_id":...}`,
                            then binary PCM frames in / `SttResponse` JSON out;
                            on segment finalization the server append()s
                            an `UtterancePayload{speaker:"peer"}` envelope
                            via the injected `EventLogProtocol` (in-process,
                            NOT an HTTP roundtrip).

Finalization-side payload shape (DEC-004 + DEC-005):
  EventEnvelope(
      call_id   = session.call_id,
      kind      = UTTERANCE,             # imported from cloud_server.events
      subject   = UTTERANCE,             # DEC-004 invariant (subject == kind)
      seq       = None,                  # DEC-005 — server assigns
      ts        = utcnow(),
      payload   = UtterancePayload(
                       speaker     = "peer",  # WS-07 contract: server-side STT == peer
                       text        = <confirmed transcript>,
                       confirmed   = True,
                       ts_started  = <session-open utc>,
                       ts_ended    = <utcnow>,
                  ),
  )

Error semantics:
- `POST /infer/llm` rejects shape drift with HTTP 422 (FastAPI default).
- `POST /infer/stt` same.
- `WS /infer/stt/ws` closes with code 1008 on a malformed first frame
  or a duplicate `stream_id`. PCM frames before the session-open are
  treated as malformed (close 1008).
"""

from __future__ import annotations

import asyncio
import base64
import logging
from datetime import datetime, timezone
from typing import Awaitable, Callable

from fastapi import APIRouter, FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from pydantic import ValidationError
from starlette.websockets import WebSocketState

from cloud_server.events import (
    UTTERANCE,
    EventEnvelope,
    EventLogProtocol,
    UtterancePayload,
)
from cloud_server.inference.engine import LlmEngine, SttEngine
from cloud_server.inference.schemas import (
    CactusLMCompleteRequest,
    CactusLMCompleteResult,
    SttPostRequest,
    SttResponse,
    SttSessionOpen,
)
from cloud_server.inference.session import (
    DuplicateStreamError,
    Session,
    SessionRegistry,
    UnknownStreamError,
)


__all__ = ["build_router", "register"]


logger = logging.getLogger(__name__)


# Close codes for the WS path. 1008 = "policy violation" — the closest
# stock close code for "the client's first frame did not match the
# session-open schema" or "the client tried to reuse an open stream_id".
_WS_CLOSE_POLICY = 1008


def _utcnow() -> datetime:
    """Single hookable wall-clock — easy to monkeypatch in tests."""
    return datetime.now(timezone.utc)


def build_router(
    *,
    llm_engine: LlmEngine,
    stt_engine: SttEngine,
    event_log: EventLogProtocol,
    session_registry: SessionRegistry | None = None,
    now: Callable[[], datetime] = _utcnow,
) -> APIRouter:
    """Construct an `APIRouter` mounting `/infer/llm`, `/infer/stt`,
    `/infer/stt/ws`, all bound to the supplied engines + event log.

    The registry can be passed in (some tests want to inspect it
    cross-router); otherwise a fresh one is created per router.
    """
    registry = session_registry or SessionRegistry()
    router = APIRouter(prefix="/infer", tags=["inference"])

    # ----------------------------------------------------------------
    # POST /infer/llm
    # ----------------------------------------------------------------

    @router.post("/llm", response_model=CactusLMCompleteResult)
    async def post_llm(request: CactusLMCompleteRequest) -> CactusLMCompleteResult:
        return await llm_engine.complete(request)

    # ----------------------------------------------------------------
    # POST /infer/stt — non-streaming fallback (R-04).
    # ----------------------------------------------------------------

    @router.post("/stt", response_model=SttResponse)
    async def post_stt(request: SttPostRequest) -> SttResponse:
        try:
            pcm = base64.b64decode(request.pcm_b64, validate=True)
        except (ValueError, TypeError) as exc:
            raise HTTPException(status_code=400, detail=f"invalid pcm_b64: {exc}") from exc
        # Open an ephemeral session for this one-shot decode if the
        # caller hasn't pre-opened a streaming one with the same id.
        try:
            session = registry.lookup(request.stream_id)
            owns_session = False
        except UnknownStreamError:
            session = await registry.register(
                SttSessionOpen(
                    call_id=request.call_id,
                    speaker=request.speaker,
                    stream_id=request.stream_id,
                    sample_rate=request.sample_rate,
                )
            )
            owns_session = True
        try:
            async with session.lock:
                result = await stt_engine.decode_chunk(session.stream_id, pcm)
        finally:
            if owns_session:
                # One-shot path: don't leak the registry entry.
                await stt_engine.close(session.stream_id)
                try:
                    await registry.close(session.stream_id)
                except UnknownStreamError:
                    pass
        return result.transcript

    # ----------------------------------------------------------------
    # WS /infer/stt/ws — streaming STT (R-25).
    # ----------------------------------------------------------------

    @router.websocket("/stt/ws")
    async def ws_stt(ws: WebSocket) -> None:
        await ws.accept()
        # ---- 1. session-open handshake -----------------------------
        try:
            first = await ws.receive_json()
        except WebSocketDisconnect:
            return
        except Exception:  # noqa: BLE001 — receive_json may raise json.JSONDecodeError
            await ws.close(code=_WS_CLOSE_POLICY, reason="malformed_first_frame")
            return
        try:
            open_frame = SttSessionOpen.model_validate(first)
        except ValidationError as exc:
            logger.info("ws_stt: malformed first frame: %s", exc)
            await ws.close(code=_WS_CLOSE_POLICY, reason="invalid_session_open")
            return
        try:
            session = await registry.register(open_frame)
        except DuplicateStreamError as exc:
            logger.info("ws_stt: %s", exc)
            await ws.close(code=_WS_CLOSE_POLICY, reason="duplicate_stream_id")
            return
        ts_started = now()
        try:
            await ws.send_json({"type": "session_open", "stream_id": session.stream_id})
            # ---- 2. PCM streaming loop -----------------------------
            await _drain_pcm(
                ws=ws,
                session=session,
                stt_engine=stt_engine,
                event_log=event_log,
                ts_started=ts_started,
                now=now,
            )
        except WebSocketDisconnect:
            pass
        except Exception:  # pragma: no cover — defensive log
            logger.exception("ws_stt: unhandled error on stream_id=%s", session.stream_id)
        finally:
            await stt_engine.close(session.stream_id)
            try:
                await registry.close(session.stream_id)
            except UnknownStreamError:
                pass
            if ws.client_state == WebSocketState.CONNECTED:
                try:
                    await ws.close()
                except Exception:  # pragma: no cover — best effort
                    pass

    return router


async def _drain_pcm(
    *,
    ws: WebSocket,
    session: Session,
    stt_engine: SttEngine,
    event_log: EventLogProtocol,
    ts_started: datetime,
    now: Callable[[], datetime],
) -> None:
    """Consume binary PCM frames; reply per-chunk; on finalization,
    append an `UtterancePayload{speaker:"peer"}` to the event log
    in-process.

    The engine's `is_final` flag is the sole finalization trigger. We
    do NOT inspect transcript text to decide finalization — that's
    the engine's responsibility (real-engine path uses Moonshine's
    segment-boundary detector; stub-engine path uses a chunk index).
    """
    while True:
        try:
            msg = await ws.receive()
        except WebSocketDisconnect:
            return
        msg_type = msg.get("type")
        if msg_type == "websocket.disconnect":
            return
        # Binary PCM frame.
        pcm = msg.get("bytes")
        if pcm is None:
            # Non-binary frame in the streaming phase. Tolerated: we
            # close politely with a policy code — the contract is
            # "binary PCM frames after session open".
            await ws.close(code=_WS_CLOSE_POLICY, reason="expected_binary_pcm")
            return
        async with session.lock:
            result = await stt_engine.decode_chunk(session.stream_id, pcm)
        await ws.send_json(result.transcript.model_dump(mode="json"))
        if result.is_final and result.transcript.confirmed:
            await _emit_finalization(
                event_log=event_log,
                session=session,
                text=result.transcript.confirmed,
                ts_started=ts_started,
                ts_ended=now(),
            )


async def _emit_finalization(
    *,
    event_log: EventLogProtocol,
    session: Session,
    text: str,
    ts_started: datetime,
    ts_ended: datetime,
) -> None:
    """Build and append the finalized utterance envelope to WS-01.

    DEC-004: `subject == kind`. DEC-005: `seq=None` on input — the log
    assigns. The speaker is `"peer"` because the WS-07 server-side
    transcribes the *remote* track from the desktop client's POV (the
    desktop's own mic is transcribed by the desktop's local
    `AudioWorkletNode → /infer/stt/ws` pipe with `speaker:"self"`,
    but on this server-side appender the speaker is fixed to whatever
    the client tagged in its session-open frame).
    """
    envelope = EventEnvelope(
        call_id=session.call_id,
        kind=UTTERANCE,
        subject=UTTERANCE,
        ts=ts_ended,
        payload=UtterancePayload(
            speaker=session.speaker,
            text=text,
            confirmed=True,
            ts_started=ts_started,
            ts_ended=ts_ended,
        ),
    )
    await event_log.append(envelope)


def register(
    app: FastAPI,
    *,
    llm_engine: LlmEngine,
    stt_engine: SttEngine,
    event_log: EventLogProtocol,
    session_registry: SessionRegistry | None = None,
) -> SessionRegistry:
    """Mount the inference router on `app` and return the registry.

    Returning the registry lets the app factory store it on
    `app.state.session_registry` for cross-route inspection (e.g., a
    health check that reports `open_count`).
    """
    registry = session_registry or SessionRegistry()
    router = build_router(
        llm_engine=llm_engine,
        stt_engine=stt_engine,
        event_log=event_log,
        session_registry=registry,
    )
    app.include_router(router)
    return registry
