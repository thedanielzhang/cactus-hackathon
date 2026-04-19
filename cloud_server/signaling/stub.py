"""Localhost signaling stub for WS-03 to develop against (R-02, WS-02 mock).

A minimal FastAPI WebSocket endpoint at `/signaling/{call_id}` that
blind-relays JSON frames between the (up to) two connected peers.

What this stub IS:
  - A standalone, dependency-light WebSocket relay matching the M-2
    fixture-server contract from `test-plan-design-ws-02.md`.
  - Speaks the canonical `SignalingMsg` wire shape published in
    `packages/api-types/src/signaling.ts`.
  - Sends `peer_joined` + `peer_count` on join, `peer_left` + `peer_count`
    on leave, and rejects a third joiner with WebSocket close code 4001
    "room_full" (per U-1.6).
  - Echoes/relays every other frame verbatim to the other peer (per U-3).

What this stub is NOT (deferred to Phase 1.1):
  - No event-log emission. `call_started` / `call_ended` envelopes are
    NOT written here. The real signaling handler (Phase 1.1) integrates
    with WS-01's `EventLogProtocol.append`; the stub is intentionally
    event-log-free so WS-03 can develop before WS-01 lands.
  - No state machine factoring (`CallStateMachine`, `relay()`). The pure
    state-machine module ships in Phase 1.1 alongside the unit-test
    suite from test-plan-design-ws-02.md §U-1/U-3.
  - No persistence, no schema validation on incoming frames (blind
    relay) — the real handler runs Pydantic validation per C-2.

Usage:
    # Run on default port 8765 — matches WS-03's expected dev URL
    python -m cloud_server.signaling.stub

    # Or programmatically
    from cloud_server.signaling import create_stub_app
    app = create_stub_app()
    # uvicorn.run(app, ...)

WS-03 reference URL: ``ws://localhost:8765/signaling/<call_id>``.
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from starlette.websockets import WebSocketState

logger = logging.getLogger(__name__)

# Per-call peer registry. Dict keyed by call_id; value is a list of
# active WebSocket peers (max 2). Lives in module scope intentionally —
# the stub is a single-process, single-worker dev tool; concurrent
# access is serialized by asyncio's cooperative scheduling.
_PEERS: dict[str, list[WebSocket]] = {}
_LOCK = asyncio.Lock()

# Wire-protocol literals are kept as module-level constants here so the
# CI grep `scripts/no-inline-events.sh` (which only forbids inline
# *event-kind* literals from the R-27 set) does not get confused.
# `peer_joined` / `peer_left` / `peer_count` are signaling frames, not
# event-log envelopes; they are NOT in the no-inline-events.sh kind list.
PEER_JOINED = "peer_joined"
PEER_LEFT = "peer_left"
PEER_COUNT = "peer_count"


async def _broadcast_to_other(call_id: str, sender: WebSocket, frame: Any) -> None:
    """Send `frame` to every peer in the call EXCEPT the sender.

    Frame is sent as JSON. If the recipient socket is no longer in a
    state to receive (closed mid-flight), we silently drop — the leave
    handler will clean it up on its own coroutine.
    """
    peers = _PEERS.get(call_id, [])
    for peer in peers:
        if peer is sender:
            continue
        if peer.client_state != WebSocketState.CONNECTED:
            continue
        try:
            await peer.send_json(frame)
        except Exception:  # pragma: no cover — best-effort dev stub
            logger.exception("stub: failed to relay frame to peer in %s", call_id)


def create_stub_app() -> FastAPI:
    """Build the FastAPI app exposing `/signaling/{call_id}`.

    Returned app is suitable for `uvicorn.run(app, host="localhost",
    port=8765)`. No CORS middleware (WebSocket handshake does not
    require it for same-origin or localhost dev).
    """
    app = FastAPI(
        title="cactus-signaling-stub",
        description="WS-02 localhost signaling stub for WS-03 dev.",
    )

    @app.get("/health")
    async def health() -> dict[str, str]:
        return {"status": "ok", "role": "ws-02-stub"}

    @app.websocket("/signaling/{call_id}")
    async def signaling(ws: WebSocket, call_id: str) -> None:
        await ws.accept()

        # Enforce the "max 2 peers per call" rule per U-1.6 / U-3 of
        # the test plan. A third joiner is closed with code 4001.
        async with _LOCK:
            peers = _PEERS.setdefault(call_id, [])
            if len(peers) >= 2:
                # Code 4001 is the WS-02 contract for room_full.
                await ws.close(code=4001, reason="room_full")
                return
            peers.append(ws)
            count: int = len(peers)

        # Notify the joiner of its own count (mirrors the real handler's
        # producer-side C-1.1 / C-1.2 broadcasts).
        try:
            await _broadcast_to_other(call_id, ws, {"type": PEER_JOINED})
            count_frame = {"type": PEER_COUNT, "count": count}
            await ws.send_json(count_frame)
            await _broadcast_to_other(call_id, ws, count_frame)

            # Blind-relay loop. Every frame received is forwarded
            # verbatim to the other peer (or dropped if there is none —
            # the production handler buffers; the stub deliberately
            # drops to keep the impl small).
            while True:
                frame = await ws.receive_json()
                await _broadcast_to_other(call_id, ws, frame)
        except WebSocketDisconnect:
            pass
        except Exception:
            logger.exception("stub: signaling loop error for %s", call_id)
        finally:
            async with _LOCK:
                peers = _PEERS.get(call_id, [])
                if ws in peers:
                    peers.remove(ws)
                remaining = len(peers)
                if remaining == 0:
                    _PEERS.pop(call_id, None)
            # Tell the surviving peer (if any) that we left.
            await _broadcast_to_other(call_id, ws, {"type": PEER_LEFT})
            if remaining > 0:
                await _broadcast_to_other(
                    call_id, ws, {"type": PEER_COUNT, "count": remaining}
                )

    return app


def run_stub(host: str = "localhost", port: int = 8765) -> None:
    """Convenience runner used by `python -m cloud_server.signaling.stub`."""
    import uvicorn  # imported lazily so `import cloud_server.signaling` is cheap

    uvicorn.run(create_stub_app(), host=host, port=port, log_level="info")


if __name__ == "__main__":  # pragma: no cover — entrypoint
    run_stub()
