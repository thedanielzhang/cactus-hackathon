"""HTTP + WebSocket surfaces for WS-01 (R-12).

Three endpoints exposed via a `register(app, event_log)` mount helper:

  - ``GET  /calls/{call_id}/events?after_seq=N`` -> JSON list of every
    `EventEnvelope` for that call with seq > N (replay endpoint).
  - ``POST /calls/{call_id}/events`` -> body is one `EventEnvelope`
    (with ``seq=None``); response is ``{"seq": <assigned>}``. Used by
    WS-06 (self utterances), WS-09 (tool events), WS-15 (desktop
    dispatcher).
  - ``WS   /calls/{call_id}/events/ws?from_seq=N`` -> live stream of
    every `EventEnvelope` matching call_id; replays buffered envelopes
    with seq > N first, then live-streams as appends fire.

Mount:

    from fastapi import FastAPI
    from cloud_server.events.persistence import PersistentEventLog
    from cloud_server.events.http import register

    app = FastAPI()
    log = PersistentEventLog("./events.db")
    register(app, log)

The route handlers receive the `event_log` via closure so multiple
calls to `register(app, log_a)` + `register(app2, log_b)` don't
share state. This is what the acceptance test exercises (one log per
uvicorn subprocess, both pointed at the same SQLite file).

Validation rules (per test-plan §"Contract 3 — POST"):
  - 400 if body's ``call_id`` does not match path's ``call_id``.
  - 400 if body carries non-None ``seq`` (server-assigned per DEC-005).
  - 422 if body fails Pydantic validation (FastAPI default).
"""

from __future__ import annotations

import asyncio
import json
import logging
from typing import Any

from fastapi import (
    APIRouter,
    FastAPI,
    HTTPException,
    Query,
    WebSocket,
    WebSocketDisconnect,
)
from pydantic import ValidationError

from cloud_server.events.schemas import EventEnvelope
from cloud_server.events.stub import EventLogProtocol


__all__ = ["register", "create_router"]


logger = logging.getLogger(__name__)


def create_router(event_log: EventLogProtocol) -> APIRouter:
    """Build a FastAPI router that wires the three event-log endpoints
    to the supplied `event_log`.

    Separated from `register` so tests can mount the router onto a
    bare `FastAPI()` without going through the full app factory.
    """
    router = APIRouter()

    @router.get("/calls/{call_id}/events")
    async def get_events(
        call_id: str,
        after_seq: int = Query(0, ge=0, description="Return envelopes with seq > N."),
    ) -> list[dict[str, Any]]:
        """Replay endpoint. Returns ``[]`` for unknown ``call_id``.

        Response is a JSON array of envelopes serialized via
        `EventEnvelope.model_dump(mode="json")` so the wire shape
        matches WS-00's pinned schema byte-for-byte.
        """
        get_events_method = getattr(event_log, "get_events", None)
        if get_events_method is None:
            # In-memory stubs don't expose `get_events` — we drain the
            # internal buffer directly for compatibility. Tests that
            # mount the in-memory stub also exercise this branch.
            slot = getattr(event_log, "_calls", {}).get(call_id)
            envelopes = list(getattr(slot, "events", [])) if slot is not None else []
            envelopes = [
                e for e in envelopes if e.seq is not None and e.seq > after_seq
            ]
        else:
            envelopes = await get_events_method(call_id, after_seq)
        return [e.model_dump(mode="json") for e in envelopes]

    @router.post("/calls/{call_id}/events")
    async def post_event(call_id: str, body: dict[str, Any]) -> dict[str, int]:
        """Append an envelope. Body is parsed as `EventEnvelope`.

        Returns ``{"seq": <assigned>}`` on success.
        """
        # Parse manually so we can return our own 400 messages for
        # call_id mismatch + explicit seq before Pydantic's 422s fire.
        try:
            envelope = EventEnvelope.model_validate(body)
        except ValidationError as exc:
            raise HTTPException(status_code=422, detail=exc.errors()) from exc

        if envelope.call_id != call_id:
            raise HTTPException(
                status_code=400,
                detail=(
                    f"envelope.call_id ({envelope.call_id!r}) does not match "
                    f"path call_id ({call_id!r})"
                ),
            )
        if envelope.seq is not None:
            raise HTTPException(
                status_code=400,
                detail="seq is server-assigned; envelope.seq must be null on POST",
            )

        try:
            assigned = await event_log.append(envelope)
        except ValueError as exc:
            # `append` itself enforces the seq=None invariant; surface
            # as 400 to be consistent.
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {"seq": assigned}

    @router.websocket("/calls/{call_id}/events/ws")
    async def ws_events(websocket: WebSocket, call_id: str) -> None:
        """Live-streaming endpoint with replay-from-seq support.

        Query param ``from_seq`` (default 0): replay envelopes with
        ``seq > from_seq`` first, then stream live.

        Frame shape: each frame is the JSON-encoded envelope (the same
        shape as the GET response's array elements). Clients parse
        with WS-00's Zod ``EventEnvelopeSchema``.
        """
        from_seq_raw = websocket.query_params.get("from_seq", "0")
        try:
            from_seq = int(from_seq_raw)
            if from_seq < 0:
                raise ValueError("from_seq must be >= 0")
        except ValueError:
            await websocket.close(code=4400, reason="invalid from_seq")
            return

        await websocket.accept()
        agen = event_log.wait_for_events(call_id, after_seq=from_seq)
        try:
            async for envelope in agen:
                await websocket.send_text(envelope.model_dump_json())
        except WebSocketDisconnect:
            # Client closed cleanly — nothing to do.
            pass
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001 — log + close on unexpected error
            logger.exception("ws_events handler crashed for call_id=%s", call_id)
            try:
                await websocket.close(code=1011, reason="server error")
            except Exception:  # noqa: BLE001
                pass
        finally:
            close_method = getattr(agen, "aclose", None)
            if close_method is not None:
                try:
                    await close_method()
                except Exception:  # noqa: BLE001
                    pass

    return router


def register(app: FastAPI, event_log: EventLogProtocol) -> None:
    """Mount the WS-01 events router onto ``app`` wired to ``event_log``.

    Idempotent? **No.** Calling `register` twice mounts two routers,
    which means duplicate route entries. Don't.
    """
    app.include_router(create_router(event_log))
