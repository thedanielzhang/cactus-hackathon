"""Pure (FastAPI-free) signaling call state machine + relay (R-02, WS-02).

This module factors the stateful core of the WebSocket signaling handler
out of the I/O layer so it can be exercised by fast pytest unit tests
(`cloud_server/tests/test_signaling_state.py`) with no ASGI / no real
sockets / no event log.

Surfaces:
  - `Action` — discriminated union of side effects the handler must
    enact: `EmitEventEnvelope`, `BroadcastSignalingMsg`, `RejectJoin`,
    `RejectFrame`, `DeferRelay`.
  - `CallStateMachine` — per-call state. `on_join(peer_id)` /
    `on_leave(peer_id, reason)` / `on_frame(peer_id, frame)` each return
    a `list[Action]` the handler then executes against the live socket
    pair and the event log.
  - `relay(state, from_peer_id, frame)` — convenience wrapper around
    `state.on_frame` so the test plan's `U-3.*` cases can target it
    directly.

Design pins (resolve test-plan-design-ws-02.md §U-1 ambiguities):

* `call_started` is emitted at the **second** peer join with both
  `caller_id` (1st joiner) and `callee_id` (2nd joiner) populated. The
  alternative — emit on first join with `callee_id=""` and patch later
  — would either require an amending event kind we do not have or would
  ship a wire payload with a placeholder field. Test plan §U-1.3
  explicitly pins option (b).

* For the U-1.5 "abandoned call" case (a single peer joins then leaves
  without a second peer ever joining), we still emit `call_ended` so
  the dashboard / projections see a closed call rather than a
  forever-open one. This produces a `call_ended` envelope without a
  matching `call_started` for that call_id — projections must tolerate
  it. (See DEC-009 / SUMMARY.md.)

* `RejectJoin(code=4001, reason="room_full")` for the third joiner —
  WebSocket application-range close code per U-1.6.

* `RejectFrame(code=1007)` for malformed JSON / missing `type` (U-4.2 /
  U-4.3); `RejectFrame(code=1009, reason="too_large")` for frames
  exceeding 64 KiB (U-3.6).

* Blind relay: every well-formed frame other than offer/answer/ice is
  still relayed verbatim (U-3.5) — the server is intentionally schema-
  blind on the relay path. Schema validation happens at the receiver.

* When only one peer is connected, an offer/answer/ice frame is
  buffered as `DeferRelay` and replayed on the next `on_join` (U-3.4).

* `on_leave` is idempotent (U-1.9) — calling it twice for the same
  peer_id produces no duplicate envelopes; the second call returns an
  empty list.

* After `call_ended` has fired, all subsequent `on_*` calls return `[]`
  (U-1.10) — no late envelopes, no late broadcasts.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Literal, Union
from uuid import uuid4

from cloud_server.events.schemas import (
    CallEndedPayload,
    CallStartedPayload,
    EventEnvelope,
)


# --------------------------------------------------------------------
# Action ADT — what the handler must do as a side effect.
# --------------------------------------------------------------------


@dataclass(frozen=True)
class EmitEventEnvelope:
    """Append `envelope` to the event log via `EventLogProtocol.append`."""

    envelope: EventEnvelope


@dataclass(frozen=True)
class BroadcastSignalingMsg:
    """Send `frame` to a specific peer (`to`) over their WebSocket.

    `to` is the peer_id of the recipient. The handler resolves it to the
    live `WebSocket` instance via its own per-call socket map.
    """

    to: str
    frame: dict[str, Any]


@dataclass(frozen=True)
class RejectJoin:
    """Close the joining socket with an application close code.

    Used when the call is at capacity (third joiner — code 4001).
    """

    code: int
    reason: str


@dataclass(frozen=True)
class RejectFrame:
    """Close the sending socket because its frame is unacceptable.

    Used for malformed JSON (1007), missing required fields (1007), or
    oversized frames (1009).
    """

    peer_id: str
    code: int
    reason: str


@dataclass(frozen=True)
class DeferRelay:
    """Buffer this frame until the second peer joins.

    Emitted by the relay path when only one peer is currently connected
    but the buffer has not yet been drained. `to` is the peer_id slot
    that the buffered frame should be delivered to once a second peer
    occupies it.
    """

    to: str
    frame: dict[str, Any]


Action = Union[
    EmitEventEnvelope,
    BroadcastSignalingMsg,
    RejectJoin,
    RejectFrame,
    DeferRelay,
]


# --------------------------------------------------------------------
# Wire-protocol literals (kept as module constants; matches stub.py).
# --------------------------------------------------------------------

PEER_JOINED = "peer_joined"
PEER_LEFT = "peer_left"
PEER_COUNT = "peer_count"

# Frame types the relay treats as "real" SDP/ICE traffic. Anything else
# is still relayed verbatim per U-3.5 (blind relay).
_KNOWN_RELAY_TYPES: frozenset[str] = frozenset({"offer", "answer", "ice"})

# 64 KiB per-frame ceiling. SDP offers run to a few KB; this is a
# generous-but-finite shield against a malicious client streaming an
# unbounded blob through the relay (U-3.6).
MAX_FRAME_BYTES = 64 * 1024


# --------------------------------------------------------------------
# State machine.
# --------------------------------------------------------------------


@dataclass
class CallStateMachine:
    """Per-call state. One instance per active `call_id`.

    Public methods all return a `list[Action]` the handler executes.
    No method touches I/O or the event log directly — that's the
    handler's job. This keeps the unit tests pure (`assert actions ==
    [...]` over the returned list).

    Lifecycle invariants:
      - `peers` is ordered by join time. Index 0 is the caller, index 1
        is the callee.
      - At most 2 peers; a 3rd join produces `RejectJoin`.
      - `started_emitted` flips True the moment we emit `call_started`;
        prevents U-1.1/U-1.3 from re-emitting on rejoin scenarios.
      - `ended_emitted` flips True the moment we emit `call_ended`;
        gates U-1.10 (late ops are no-ops).
      - `pending_relay` holds frames that arrived before the second peer
        joined; flushed by the next `on_join`.
    """

    call_id: str
    peers: list[str] = field(default_factory=list)
    started_emitted: bool = False
    ended_emitted: bool = False
    pending_relay: list[tuple[str, dict[str, Any]]] = field(default_factory=list)

    # ---- internal helpers ------------------------------------------

    def _peer_count_frame(self) -> dict[str, Any]:
        return {"type": PEER_COUNT, "count": len(self.peers)}

    def _broadcast_to_others(
        self, sender: str, frame: dict[str, Any]
    ) -> list[Action]:
        return [
            BroadcastSignalingMsg(to=p, frame=frame)
            for p in self.peers
            if p != sender
        ]

    def _broadcast_all(self, frame: dict[str, Any]) -> list[Action]:
        return [BroadcastSignalingMsg(to=p, frame=frame) for p in self.peers]

    def _now_envelope(
        self,
        kind: Literal["call_started", "call_ended"],
        payload: CallStartedPayload | CallEndedPayload,
    ) -> EventEnvelope:
        # Construct via the canonical schema so any drift in WS-00's
        # envelope shape fails here, not in the handler.
        return EventEnvelope(
            event_id=str(uuid4()),
            call_id=self.call_id,
            kind=kind,
            subject=kind,
            ts=datetime.now(timezone.utc),
            payload=payload,
        )

    # ---- public API ------------------------------------------------

    def on_join(self, peer_id: str) -> list[Action]:
        """Handle a new peer joining the call.

        Returns the actions the handler must execute (broadcast frames,
        emit envelopes, or reject the join).
        """
        if self.ended_emitted:
            # U-1.10 — call is closed; reject any further joins.
            return [RejectJoin(code=4001, reason="call_ended")]

        if peer_id in self.peers:
            # Duplicate join from the same peer_id — treat as no-op.
            return []

        if len(self.peers) >= 2:
            # U-1.6 — third joiner rejected with code 4001.
            return [RejectJoin(code=4001, reason="room_full")]

        self.peers.append(peer_id)
        actions: list[Action] = []

        # Broadcast peer_joined to the other peer (if any), then a
        # peer_count frame to ALL peers (the joiner included so it
        # knows where it stands).
        actions.extend(
            self._broadcast_to_others(peer_id, {"type": PEER_JOINED})
        )
        actions.extend(self._broadcast_all(self._peer_count_frame()))

        # Second-join only: emit call_started (option (b) in test plan).
        if len(self.peers) == 2 and not self.started_emitted:
            self.started_emitted = True
            payload = CallStartedPayload(
                caller_id=self.peers[0],
                callee_id=self.peers[1],
            )
            actions.append(
                EmitEventEnvelope(
                    envelope=self._now_envelope("call_started", payload)
                )
            )
            # Drain any frames buffered while we had only one peer (U-3.4).
            for from_peer, frame in self.pending_relay:
                actions.extend(self._broadcast_to_others(from_peer, frame))
            self.pending_relay.clear()

        return actions

    def on_leave(
        self,
        peer_id: str,
        reason: Literal["hangup", "error", "timeout"] = "hangup",
    ) -> list[Action]:
        """Handle a peer disconnect.

        Idempotent: a second call for the same peer_id (e.g., the WS
        close callback fires twice, U-1.9) is a no-op.
        """
        if self.ended_emitted:
            # U-1.10 — already closed; no further events.
            return [] if peer_id not in self.peers else []

        if peer_id not in self.peers:
            # Either an unknown peer or the second close-callback fired
            # after we already removed this peer (U-1.9). Either way,
            # no-op.
            return []

        self.peers.remove(peer_id)
        remaining = list(self.peers)
        actions: list[Action] = []

        # Broadcast peer_left + updated peer_count to the survivor (if
        # any). Note we send peer_count even when zero — the survivor
        # list may already be empty, in which case the broadcast list
        # is just empty.
        actions.extend(
            [BroadcastSignalingMsg(to=p, frame={"type": PEER_LEFT}) for p in remaining]
        )
        if remaining:
            actions.extend(
                [
                    BroadcastSignalingMsg(to=p, frame=self._peer_count_frame())
                    for p in remaining
                ]
            )

        # Emit call_ended on EVERY first-leave (even abandoned, U-1.5).
        # This keeps projections from seeing forever-open calls.
        self.ended_emitted = True
        actions.append(
            EmitEventEnvelope(
                envelope=self._now_envelope(
                    "call_ended", CallEndedPayload(reason=reason)
                )
            )
        )
        return actions

    def on_frame(self, peer_id: str, frame: dict[str, Any]) -> list[Action]:
        """Handle an incoming JSON frame from `peer_id`.

        Blind-relays to the other peer if there is one; buffers as
        `DeferRelay` if the second peer has not yet joined (U-3.4).
        Rejects malformed / missing-`type` / oversized frames.
        """
        if self.ended_emitted:
            return []

        if peer_id not in self.peers:
            # Frame from an unknown peer; reject the sender.
            return [
                RejectFrame(peer_id=peer_id, code=1007, reason="unknown_peer")
            ]

        # U-3.6 — oversized frame guard. Measure the JSON-encoded byte
        # length; encoding is identical to what we will send on the wire.
        try:
            encoded_len = len(json.dumps(frame).encode("utf-8"))
        except (TypeError, ValueError):
            return [
                RejectFrame(peer_id=peer_id, code=1007, reason="bad_json")
            ]
        if encoded_len > MAX_FRAME_BYTES:
            return [
                RejectFrame(peer_id=peer_id, code=1009, reason="too_large")
            ]

        # U-4.3 — missing `type` is a 1007 reject.
        if not isinstance(frame, dict) or "type" not in frame:
            return [
                RejectFrame(peer_id=peer_id, code=1007, reason="missing_type")
            ]

        # U-3.7 — never echo a frame back to its sender.
        others = [p for p in self.peers if p != peer_id]
        if not others:
            # Only one peer connected. Buffer iff this is a known SDP/ICE
            # type — buffering arbitrary frames is a memory-DoS vector
            # we don't need to take. Unknown-type frames in single-peer
            # state are simply dropped.
            if frame["type"] in _KNOWN_RELAY_TYPES:
                self.pending_relay.append((peer_id, dict(frame)))
                # Tell the handler we deferred (the test plan U-3.4
                # contract). The handler doesn't have to do anything
                # with this — the delivery happens via on_join's flush.
                return [DeferRelay(to="<pending>", frame=dict(frame))]
            return []

        # Normal blind relay path (U-3.1 / U-3.2 / U-3.3 / U-3.5).
        return self._broadcast_to_others(peer_id, dict(frame))


# --------------------------------------------------------------------
# Convenience function — mirror of the test-plan §U-3 surface.
# --------------------------------------------------------------------


def relay(
    state: CallStateMachine, from_peer_id: str, frame: dict[str, Any]
) -> list[Action]:
    """Pure relay function — thin wrapper around `state.on_frame`.

    Exposed so test-plan §U-3 cases can target `relay(state, ...)`
    directly without coupling the test to the class method name.
    """
    return state.on_frame(from_peer_id, frame)


__all__ = [
    "Action",
    "BroadcastSignalingMsg",
    "CallStateMachine",
    "DeferRelay",
    "EmitEventEnvelope",
    "MAX_FRAME_BYTES",
    "PEER_COUNT",
    "PEER_JOINED",
    "PEER_LEFT",
    "RejectFrame",
    "RejectJoin",
    "relay",
]
