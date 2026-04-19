"""Cloud signaling package (R-02, WS-02).

Houses the FastAPI WebSocket relay for `/signaling/{call_id}` and the
event-log-integrated call lifecycle.

Public surface (Phase 1.2):
  - `register(app, event_log)` — production mount helper that wires
    the real signaling handler against an `EventLogProtocol` instance.
    Emits `CallStartedPayload` (second-join) and `CallEndedPayload`
    (disconnect) envelopes into the log.
  - `SignalingRouter` — the per-process router instance returned by
    `register`; held by tests / the create_app factory for inspection.
  - `CallStateMachine`, `relay`, plus the `Action` ADT — the pure
    state-machine layer. Useful for unit tests and for any future
    out-of-process scaleout that wants to swap I/O without rewriting
    the lifecycle logic.

Mocks-only surface (still on disk for WS-03's pure-relay dev loop):
  - `create_stub_app`, `run_stub` — standalone FastAPI app exposing
    `/signaling/{call_id}` with NO event-log integration. WS-03 uses
    this to develop independently of WS-01's persistence path.
"""

from cloud_server.signaling.handler import SignalingRouter, register
from cloud_server.signaling.state import (
    Action,
    BroadcastSignalingMsg,
    CallStateMachine,
    DeferRelay,
    EmitEventEnvelope,
    RejectFrame,
    RejectJoin,
    relay,
)
from cloud_server.signaling.stub import create_stub_app, run_stub

__all__ = [
    # Production handler
    "SignalingRouter",
    "register",
    # State machine (pure)
    "Action",
    "BroadcastSignalingMsg",
    "CallStateMachine",
    "DeferRelay",
    "EmitEventEnvelope",
    "RejectFrame",
    "RejectJoin",
    "relay",
    # Mocks-only (kept for WS-03 dev loop)
    "create_stub_app",
    "run_stub",
]
