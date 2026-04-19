"""Phase J / DEC-050 — multi-device call rendezvous.

Adds three REST endpoints + one WebSocket so two iPhones running the
sample-app can find each other and start a shared call:

  POST /calls/start              {caller_id, callee_id} -> {call_id}
  POST /calls/{call_id}/accept   {user_id} -> {ok: true}
  POST /calls/{call_id}/decline  {user_id} -> {ok: true}
  WS   /users/{user_id}/inbox    server-pushes incoming-call notifications

State is in-process only (a `dict[user_id, asyncio.Queue]` for inbox
fanout, plus a `dict[call_id, dict]` of call metadata). Persistence and
multi-process scaling are out of scope for the hackathon. The server
process itself is the rendezvous broker.
"""

from __future__ import annotations

import asyncio
import secrets
import time
from typing import Optional

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from pydantic import BaseModel
from starlette.websockets import WebSocketState


class StartCallBody(BaseModel):
    caller_id: str
    callee_id: str


class StartCallResponse(BaseModel):
    call_id: str


class CallActionBody(BaseModel):
    user_id: str


class CallActionResponse(BaseModel):
    ok: bool


# ---------------------------------------------------------------------
# In-process state
# ---------------------------------------------------------------------

_inbox_queues: dict[str, list[asyncio.Queue[dict]]] = {}
_calls: dict[str, dict] = {}


def _enqueue_for_user(user_id: str, message: dict) -> None:
    queues = _inbox_queues.get(user_id, [])
    for q in queues:
        try:
            q.put_nowait(message)
        except asyncio.QueueFull:
            # tiny inbox — drop oldest if full
            try:
                q.get_nowait()
                q.put_nowait(message)
            except Exception:
                pass


def register_router(app: FastAPI) -> None:
    """Mount the Phase J endpoints on `app`. Idempotent — safe to call once."""

    @app.post("/calls/start", response_model=StartCallResponse)
    async def start_call(body: StartCallBody) -> StartCallResponse:
        if body.caller_id == body.callee_id:
            raise HTTPException(status_code=400, detail="cannot call yourself")

        # Look up callee display name from the seeded users table if available.
        callee_display = body.callee_id
        caller_display = body.caller_id
        try:
            db = app.state.db  # type: ignore[attr-defined]
            row = db.execute(
                "SELECT display_name FROM users WHERE id = ?",
                (body.callee_id,),
            ).fetchone()
            if row:
                callee_display = row[0]
            row = db.execute(
                "SELECT display_name FROM users WHERE id = ?",
                (body.caller_id,),
            ).fetchone()
            if row:
                caller_display = row[0]
        except Exception:
            # DB lookup is best-effort; the demo user list lives in apps anyway.
            pass

        call_id = secrets.token_urlsafe(8)
        _calls[call_id] = {
            "caller_id": body.caller_id,
            "callee_id": body.callee_id,
            "status": "ringing",
            "created_at": time.time(),
        }

        # Push the invite to the callee's inbox subscribers.
        _enqueue_for_user(
            body.callee_id,
            {
                "type": "incoming_call",
                "call_id": call_id,
                "from_user_id": body.caller_id,
                "from_display_name": caller_display,
            },
        )

        # Mirror an envelope to the caller too so they see "ringing" feedback.
        _enqueue_for_user(
            body.caller_id,
            {
                "type": "outgoing_call_ringing",
                "call_id": call_id,
                "to_user_id": body.callee_id,
                "to_display_name": callee_display,
            },
        )

        return StartCallResponse(call_id=call_id)

    @app.post("/calls/{call_id}/accept", response_model=CallActionResponse)
    async def accept_call(call_id: str, body: CallActionBody) -> CallActionResponse:
        call = _calls.get(call_id)
        if call is None:
            raise HTTPException(status_code=404, detail="unknown call_id")
        if body.user_id not in (call["caller_id"], call["callee_id"]):
            raise HTTPException(status_code=403, detail="not a participant")
        call["status"] = "active"

        # Notify both parties so the caller can transition out of "ringing".
        for participant in (call["caller_id"], call["callee_id"]):
            _enqueue_for_user(
                participant,
                {
                    "type": "call_accepted",
                    "call_id": call_id,
                    "by_user_id": body.user_id,
                },
            )
        return CallActionResponse(ok=True)

    @app.post("/calls/{call_id}/decline", response_model=CallActionResponse)
    async def decline_call(call_id: str, body: CallActionBody) -> CallActionResponse:
        call = _calls.get(call_id)
        if call is None:
            raise HTTPException(status_code=404, detail="unknown call_id")
        if body.user_id not in (call["caller_id"], call["callee_id"]):
            raise HTTPException(status_code=403, detail="not a participant")
        call["status"] = "declined"
        for participant in (call["caller_id"], call["callee_id"]):
            _enqueue_for_user(
                participant,
                {
                    "type": "call_declined",
                    "call_id": call_id,
                    "by_user_id": body.user_id,
                },
            )
        return CallActionResponse(ok=True)

    @app.websocket("/users/{user_id}/inbox")
    async def user_inbox(ws: WebSocket, user_id: str) -> None:
        await ws.accept()
        queue: asyncio.Queue[dict] = asyncio.Queue(maxsize=64)
        _inbox_queues.setdefault(user_id, []).append(queue)

        # Replay pending invites the user hasn't seen (inbox-of-1 semantics —
        # if a call is still ringing for this user, push it again on connect).
        for cid, call in list(_calls.items()):
            if call["status"] == "ringing" and call["callee_id"] == user_id:
                try:
                    queue.put_nowait(
                        {
                            "type": "incoming_call",
                            "call_id": cid,
                            "from_user_id": call["caller_id"],
                            "from_display_name": call["caller_id"],
                        }
                    )
                except Exception:
                    pass

        try:
            while True:
                # Send-pump: wait for messages or for client disconnect.
                msg_task = asyncio.create_task(queue.get())
                # Also poll the client for ping/disconnect to keep the
                # connection lively across NAT timeouts.
                recv_task = asyncio.create_task(ws.receive_text())

                done, pending = await asyncio.wait(
                    {msg_task, recv_task},
                    return_when=asyncio.FIRST_COMPLETED,
                )
                for t in pending:
                    t.cancel()
                if recv_task in done:
                    # client sent something (likely a keepalive); loop back
                    if msg_task in done:
                        # also got a message — send it
                        message = msg_task.result()
                        await ws.send_json(message)
                    continue
                message = msg_task.result()
                if ws.client_state != WebSocketState.CONNECTED:
                    break
                await ws.send_json(message)
        except WebSocketDisconnect:
            pass
        except Exception:
            # Any other error: close the connection silently
            pass
        finally:
            queues = _inbox_queues.get(user_id, [])
            if queue in queues:
                queues.remove(queue)
            if not queues:
                _inbox_queues.pop(user_id, None)


__all__ = ["register_router"]
