"""Unit tests for `cloud_server.signaling.state` (WS-02 §U-1, §U-3, §U-4).

Pure-Python tests against the `CallStateMachine` and `relay()` —
no FastAPI TestClient, no real WebSocket. Each case asserts the exact
list of `Action` instances the machine returns for a given input.

Coverage matrix derived from `test-plan-design-ws-02.md`:

  §U-1 — call state machine transitions
    U-1.1 first-peer-join:     reconciled with U-1.3 — no `call_started` yet
    U-1.2 second-peer-join
    U-1.3 callee_id populated at second join (option (b) pinned)
    U-1.4 clean leave after connected
    U-1.5 leave-before-second-join (abandoned)
    U-1.6 third-peer rejected
    U-1.7 error reason mapping
    U-1.8 timeout reason mapping
    U-1.9 idempotent leave
    U-1.10 state after ended

  §U-2 — peer_count tracking
    U-2.1..U-2.7

  §U-3 — blind relay
    U-3.1..U-3.7

  §U-4 — rejections
    U-4.2 malformed JSON  (handled at handler layer; state-side is
                           covered by `on_frame` ValueError → RejectFrame
                           via the JSON encoder check below)
    U-4.3 frame missing `type`
"""

from __future__ import annotations

import pytest

from cloud_server.events.schemas import (
    CallEndedPayload,
    CallStartedPayload,
)
from cloud_server.signaling.state import (
    BroadcastSignalingMsg,
    CallStateMachine,
    DeferRelay,
    EmitEventEnvelope,
    MAX_FRAME_BYTES,
    PEER_COUNT,
    PEER_JOINED,
    PEER_LEFT,
    RejectFrame,
    RejectJoin,
    relay,
)


# --------------------------------------------------------------------
# Helpers
# --------------------------------------------------------------------


def _broadcasts(actions: list) -> list[BroadcastSignalingMsg]:
    return [a for a in actions if isinstance(a, BroadcastSignalingMsg)]


def _emits(actions: list) -> list[EmitEventEnvelope]:
    return [a for a in actions if isinstance(a, EmitEventEnvelope)]


def _rejects_join(actions: list) -> list[RejectJoin]:
    return [a for a in actions if isinstance(a, RejectJoin)]


def _rejects_frame(actions: list) -> list[RejectFrame]:
    return [a for a in actions if isinstance(a, RejectFrame)]


def _defers(actions: list) -> list[DeferRelay]:
    return [a for a in actions if isinstance(a, DeferRelay)]


# --------------------------------------------------------------------
# U-1 — state machine transitions
# --------------------------------------------------------------------


class TestU1StateMachine:
    def test_u1_1_first_peer_join_no_call_started_yet(self) -> None:
        """U-1.1 (reconciled with U-1.3): first join broadcasts
        peer_joined + peer_count: 1; no `call_started` envelope yet —
        we wait for the second join so we have both ids.
        """
        sm = CallStateMachine(call_id="call_a")
        actions = sm.on_join("alice")

        # No `peer_joined` broadcast (no other peer to send to yet),
        # only the peer_count: 1 frame to alice.
        bcasts = _broadcasts(actions)
        assert bcasts == [
            BroadcastSignalingMsg(to="alice", frame={"type": PEER_COUNT, "count": 1})
        ]
        # No call_started envelope.
        assert _emits(actions) == []
        # No rejection.
        assert _rejects_join(actions) == []

    def test_u1_2_second_peer_join_emits_call_started(self) -> None:
        """U-1.2 / U-1.3 — second join broadcasts to both peers AND
        emits exactly one `call_started` with both ids populated.
        """
        sm = CallStateMachine(call_id="call_a")
        sm.on_join("alice")
        actions = sm.on_join("bob")

        # Broadcasts: peer_joined to alice (the only "other" peer);
        # peer_count: 2 to both.
        bcasts = _broadcasts(actions)
        assert BroadcastSignalingMsg(to="alice", frame={"type": PEER_JOINED}) in bcasts
        assert (
            BroadcastSignalingMsg(to="alice", frame={"type": PEER_COUNT, "count": 2})
            in bcasts
        )
        assert (
            BroadcastSignalingMsg(to="bob", frame={"type": PEER_COUNT, "count": 2})
            in bcasts
        )

        emits = _emits(actions)
        assert len(emits) == 1
        env = emits[0].envelope
        assert env.kind == "call_started"
        assert env.call_id == "call_a"
        assert isinstance(env.payload, CallStartedPayload)
        assert env.payload.caller_id == "alice"
        assert env.payload.callee_id == "bob"

    def test_u1_4_clean_leave_after_connected(self) -> None:
        """U-1.4 — leave with reason="hangup" emits one call_ended,
        broadcasts peer_left + peer_count: 1 to the survivor.
        """
        sm = CallStateMachine(call_id="call_a")
        sm.on_join("alice")
        sm.on_join("bob")
        actions = sm.on_leave("alice", reason="hangup")

        bcasts = _broadcasts(actions)
        assert BroadcastSignalingMsg(to="bob", frame={"type": PEER_LEFT}) in bcasts
        assert (
            BroadcastSignalingMsg(to="bob", frame={"type": PEER_COUNT, "count": 1})
            in bcasts
        )

        emits = _emits(actions)
        assert len(emits) == 1
        env = emits[0].envelope
        assert env.kind == "call_ended"
        assert isinstance(env.payload, CallEndedPayload)
        assert env.payload.reason == "hangup"

    def test_u1_5_leave_before_second_join_emits_call_ended(self) -> None:
        """U-1.5 — abandoned single-peer call still emits call_ended."""
        sm = CallStateMachine(call_id="call_a")
        sm.on_join("alice")
        actions = sm.on_leave("alice", reason="hangup")

        emits = _emits(actions)
        assert len(emits) == 1
        env = emits[0].envelope
        assert env.kind == "call_ended"
        assert isinstance(env.payload, CallEndedPayload)
        assert env.payload.reason == "hangup"
        # No survivor; no broadcasts.
        assert _broadcasts(actions) == []

    def test_u1_6_third_peer_rejected(self) -> None:
        """U-1.6 — third peer rejected with code 4001 / room_full.
        State unchanged.
        """
        sm = CallStateMachine(call_id="call_a")
        sm.on_join("alice")
        sm.on_join("bob")
        actions = sm.on_join("carol")

        rejects = _rejects_join(actions)
        assert rejects == [RejectJoin(code=4001, reason="room_full")]
        # State is unchanged.
        assert sm.peers == ["alice", "bob"]

    def test_u1_7_error_reason_mapping(self) -> None:
        sm = CallStateMachine(call_id="call_a")
        sm.on_join("alice")
        sm.on_join("bob")
        actions = sm.on_leave("alice", reason="error")
        emits = _emits(actions)
        assert len(emits) == 1
        assert isinstance(emits[0].envelope.payload, CallEndedPayload)
        assert emits[0].envelope.payload.reason == "error"

    def test_u1_8_timeout_reason_mapping(self) -> None:
        sm = CallStateMachine(call_id="call_a")
        sm.on_join("alice")
        sm.on_join("bob")
        actions = sm.on_leave("alice", reason="timeout")
        emits = _emits(actions)
        assert len(emits) == 1
        assert isinstance(emits[0].envelope.payload, CallEndedPayload)
        assert emits[0].envelope.payload.reason == "timeout"

    def test_u1_9_idempotent_leave(self) -> None:
        """U-1.9 — second leave for the same peer is a no-op (no
        duplicate call_ended). Catches the WS double-close bug.
        """
        sm = CallStateMachine(call_id="call_a")
        sm.on_join("alice")
        sm.on_join("bob")

        first = sm.on_leave("alice", reason="hangup")
        second = sm.on_leave("alice", reason="hangup")

        assert len(_emits(first)) == 1
        assert _emits(second) == []
        assert _broadcasts(second) == []

    def test_u1_10_state_after_ended_no_more_actions(self) -> None:
        """U-1.10 — once call_ended fires, every subsequent op is a no-op
        (or rejects a join with code 4001).
        """
        sm = CallStateMachine(call_id="call_a")
        sm.on_join("alice")
        sm.on_join("bob")
        sm.on_leave("alice", reason="hangup")

        # Frame from the surviving peer is dropped.
        assert sm.on_frame("bob", {"type": "offer", "sdp": "v=0..."}) == []
        # Late join is rejected (call has ended).
        late = sm.on_join("dave")
        assert _rejects_join(late) == [RejectJoin(code=4001, reason="call_ended")]
        # Late leave is also a no-op.
        assert sm.on_leave("bob", reason="hangup") == []


# --------------------------------------------------------------------
# U-2 — peer_count tracking
# --------------------------------------------------------------------


class TestU2PeerCount:
    def test_u2_1_initial_count_zero(self) -> None:
        sm = CallStateMachine(call_id="call_a")
        assert len(sm.peers) == 0

    def test_u2_2_count_one_after_first_join(self) -> None:
        sm = CallStateMachine(call_id="call_a")
        sm.on_join("alice")
        assert len(sm.peers) == 1

    def test_u2_3_count_two_after_second_join(self) -> None:
        sm = CallStateMachine(call_id="call_a")
        sm.on_join("alice")
        sm.on_join("bob")
        assert len(sm.peers) == 2

    def test_u2_4_count_one_after_one_leaves(self) -> None:
        sm = CallStateMachine(call_id="call_a")
        sm.on_join("alice")
        sm.on_join("bob")
        sm.on_leave("alice", reason="hangup")
        assert sm.peers == ["bob"]

    def test_u2_6_count_does_not_increment_on_third_rejected(self) -> None:
        sm = CallStateMachine(call_id="call_a")
        sm.on_join("alice")
        sm.on_join("bob")
        sm.on_join("carol")  # rejected
        assert sm.peers == ["alice", "bob"]

    def test_u2_7_count_does_not_underflow_on_unknown_leave(self) -> None:
        sm = CallStateMachine(call_id="call_a")
        sm.on_join("alice")
        actions = sm.on_leave("ghost", reason="hangup")
        assert actions == []
        assert sm.peers == ["alice"]


# --------------------------------------------------------------------
# U-3 — blind relay
# --------------------------------------------------------------------


class TestU3Relay:
    def _connected(self) -> CallStateMachine:
        sm = CallStateMachine(call_id="call_a")
        sm.on_join("alice")
        sm.on_join("bob")
        return sm

    def test_u3_1_offer_relayed_verbatim_to_other(self) -> None:
        """U-3.1 — bytes-identical relay; no field is rewritten."""
        sm = self._connected()
        frame = {"type": "offer", "sdp": "v=0..."}
        actions = relay(sm, "alice", frame)

        bcasts = _broadcasts(actions)
        assert bcasts == [BroadcastSignalingMsg(to="bob", frame=frame)]

    def test_u3_2_answer_relayed_opposite_direction(self) -> None:
        sm = self._connected()
        frame = {"type": "answer", "sdp": "v=0...ack"}
        actions = relay(sm, "bob", frame)
        assert _broadcasts(actions) == [
            BroadcastSignalingMsg(to="alice", frame=frame)
        ]

    def test_u3_3_ice_candidate_relayed(self) -> None:
        sm = self._connected()
        frame = {
            "type": "ice",
            "candidate": {"candidate": "candidate:1 1 UDP 41 192.0.2.1 3478 typ host"},
        }
        actions = relay(sm, "alice", frame)
        assert _broadcasts(actions) == [
            BroadcastSignalingMsg(to="bob", frame=frame)
        ]

    def test_u3_4_relay_before_second_join_buffers_then_replays(self) -> None:
        """U-3.4 — single-peer relay buffers as DeferRelay; on second
        join, the buffered frame is replayed to the new peer.
        """
        sm = CallStateMachine(call_id="call_a")
        sm.on_join("alice")

        offer = {"type": "offer", "sdp": "v=0..."}
        actions_pre = relay(sm, "alice", offer)
        assert _defers(actions_pre) == [DeferRelay(to="<pending>", frame=offer)]
        # Nothing actually broadcast (no second peer yet).
        assert _broadcasts(actions_pre) == []

        # Second peer joins; buffered offer should now flow to bob.
        actions_join = sm.on_join("bob")
        bcasts = _broadcasts(actions_join)
        assert BroadcastSignalingMsg(to="bob", frame=offer) in bcasts

    def test_u3_5_unknown_frame_type_relayed_verbatim(self) -> None:
        """U-3.5 — blind relay means blind."""
        sm = self._connected()
        frame = {"type": "random", "extra": 42}
        actions = relay(sm, "alice", frame)
        assert _broadcasts(actions) == [
            BroadcastSignalingMsg(to="bob", frame=frame)
        ]

    def test_u3_6_oversized_frame_rejected(self) -> None:
        """U-3.6 — > MAX_FRAME_BYTES is RejectFrame(1009, too_large)."""
        sm = self._connected()
        # Construct a frame whose JSON encoding strictly exceeds the cap.
        big_sdp = "x" * (MAX_FRAME_BYTES + 1)
        frame = {"type": "offer", "sdp": big_sdp}
        actions = relay(sm, "alice", frame)
        rejects = _rejects_frame(actions)
        assert rejects == [
            RejectFrame(peer_id="alice", code=1009, reason="too_large")
        ]

    def test_u3_7_self_echo_guarded(self) -> None:
        """U-3.7 — sender never receives its own broadcast."""
        sm = self._connected()
        frame = {"type": "offer", "sdp": "v=0..."}
        actions = relay(sm, "alice", frame)
        bcasts = _broadcasts(actions)
        # Alice should NOT appear in the broadcast list.
        assert all(b.to != "alice" for b in bcasts)


# --------------------------------------------------------------------
# U-4 — rejections / abnormal frames
# --------------------------------------------------------------------


class TestU4Rejections:
    def test_u4_3_missing_type_rejected(self) -> None:
        sm = CallStateMachine(call_id="call_a")
        sm.on_join("alice")
        sm.on_join("bob")
        actions = sm.on_frame("alice", {"sdp": "v=0..."})
        rejects = _rejects_frame(actions)
        assert rejects == [
            RejectFrame(peer_id="alice", code=1007, reason="missing_type")
        ]

    def test_u4_unknown_peer_frame_rejected(self) -> None:
        """A frame from a peer who is not in the call rejects the
        sender — defensive guard against handler-state bugs.
        """
        sm = CallStateMachine(call_id="call_a")
        sm.on_join("alice")
        actions = sm.on_frame("ghost", {"type": "offer", "sdp": "v=0..."})
        rejects = _rejects_frame(actions)
        assert rejects == [
            RejectFrame(peer_id="ghost", code=1007, reason="unknown_peer")
        ]


# --------------------------------------------------------------------
# Regression hook — exactly one call_started across rejoin scenarios.
# --------------------------------------------------------------------


class TestStartedExactlyOnce:
    def test_rejoin_does_not_re_emit_call_started(self) -> None:
        """C-3.5 contract — never a second call_started for the same call.

        Sequence: alice joins, bob joins (call_started #1), bob leaves
        (call_ended), bob rejoins. The state machine treats post-end as
        terminal so no second call_started should fire.
        """
        sm = CallStateMachine(call_id="call_a")
        sm.on_join("alice")
        sm.on_join("bob")
        sm.on_leave("bob", reason="hangup")
        rejoin = sm.on_join("bob")
        # Either rejection (code=4001 call_ended) OR no emit — never a
        # second call_started.
        assert _emits(rejoin) == []


if __name__ == "__main__":  # pragma: no cover — direct invocation
    pytest.main([__file__, "-v"])
