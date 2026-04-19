"""Acceptance test for WS-02 — autonomous replacement for the
"two wscat clients" smoke described in workstreams.md §WS-02.

Per `test-plan-design-ws-02.md` §"Acceptance test", we replace the
human-driven `wscat` flow with two `Starlette.testclient.TestClient`
WebSockets driven from a `ThreadPoolExecutor` (one thread per peer).
The full offer/answer round-trip exercises the real wire path; the
final REST assertion against `GET /calls/{call_id}/events` validates
that the server emitted `call_started` then `call_ended` in order.

Single `pytest` invocation, completes well under 10 s, no external
processes, no `wscat`.
"""

from __future__ import annotations

import json
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import pytest
from fastapi import FastAPI
from starlette.testclient import TestClient

from cloud_server.events.stub import InMemoryEventLog
from cloud_server.signaling import register


# Caller script: send the offer, expect the answer, then hang up.
CALLER_SCRIPT: list[dict[str, Any]] = [
    {"action": "expect_type", "type": "peer_count"},  # initial peer_count: 1
    {"action": "wait_for_type", "type": "peer_joined"},
    {"action": "send", "frame": {"type": "offer", "sdp": "v=0...caller"}},
    {"action": "wait_for_type", "type": "answer"},
]

# Callee script: drain the join broadcasts, wait for offer, send answer,
# hang up.
CALLEE_SCRIPT: list[dict[str, Any]] = [
    {"action": "wait_for_type", "type": "offer"},
    {"action": "send", "frame": {"type": "answer", "sdp": "v=0...callee"}},
]


def _drive_peer(
    app: FastAPI, user_id: str, script: list[dict[str, Any]]
) -> dict[str, Any]:
    """Run one peer's script in a dedicated thread.

    Returns a dict of `{frames_sent, frames_received}` so the test
    body can assert on them.
    """
    sent: list[dict[str, Any]] = []
    received: list[dict[str, Any]] = []
    client = TestClient(app)
    with client.websocket_connect(
        f"/signaling/call_test?user_id={user_id}"
    ) as ws:
        for step in script:
            action = step["action"]
            if action == "send":
                ws.send_text(json.dumps(step["frame"]))
                sent.append(step["frame"])
            elif action == "expect_type":
                frame = ws.receive_json()
                received.append(frame)
                assert frame["type"] == step["type"], (
                    f"{user_id}: expected {step['type']!r}, "
                    f"got {frame['type']!r} (full: {frame!r})"
                )
            elif action == "wait_for_type":
                # Drain frames until the expected one shows up. Bounded
                # loop guards against the test hanging on a server bug.
                for _ in range(20):
                    frame = ws.receive_json()
                    received.append(frame)
                    if frame.get("type") == step["type"]:
                        break
                else:
                    raise AssertionError(
                        f"{user_id}: never saw frame of type "
                        f"{step['type']!r} after 20 reads "
                        f"(received: {received!r})"
                    )
            else:  # pragma: no cover — script bug
                raise AssertionError(f"unknown script action {action!r}")
    return {"sent": sent, "received": received}


@pytest.mark.acceptance
@pytest.mark.cp1
def test_two_peer_acceptance() -> None:
    """End-to-end two-peer signaling acceptance.

    1. Build a fresh FastAPI app + InMemoryEventLog.
    2. Drive two peers (alice = caller, bob = callee) in parallel
       threads through their script.
    3. Both disconnect.
    4. Hit GET /calls/call_test/events and assert
       [call_started, call_ended] in order.
    """
    app = FastAPI()
    log = InMemoryEventLog()
    register(app, log)

    with ThreadPoolExecutor(max_workers=2) as ex:
        f_alice = ex.submit(_drive_peer, app, "alice", CALLER_SCRIPT)
        f_bob = ex.submit(_drive_peer, app, "bob", CALLEE_SCRIPT)
        alice_result = f_alice.result(timeout=10)
        bob_result = f_bob.result(timeout=10)

    # Alice should have sent the offer; bob should have received it
    # AND sent the answer; alice should have received the answer.
    alice_received_types = [f["type"] for f in alice_result["received"]]
    bob_received_types = [f["type"] for f in bob_result["received"]]
    assert "answer" in alice_received_types
    assert "offer" in bob_received_types

    # And the offer/answer SDPs round-tripped verbatim.
    offer_at_bob = next(f for f in bob_result["received"] if f["type"] == "offer")
    answer_at_alice = next(
        f for f in alice_result["received"] if f["type"] == "answer"
    )
    assert offer_at_bob == {"type": "offer", "sdp": "v=0...caller"}
    assert answer_at_alice == {"type": "answer", "sdp": "v=0...callee"}

    # REST assertion — pull events for the call and check order.
    rest_client = TestClient(app)
    resp = rest_client.get("/calls/call_test/events")
    assert resp.status_code == 200
    events = resp.json()
    kinds = [e["kind"] for e in events]
    assert kinds == ["call_started", "call_ended"], (
        f"expected [call_started, call_ended], got {kinds!r}"
    )
    # Caller / callee correctness on the started event.
    started_payload = events[0]["payload"]
    assert started_payload["caller_id"] == "alice"
    assert started_payload["callee_id"] == "bob"
    # Reason on the ended event.
    ended_payload = events[1]["payload"]
    assert ended_payload["reason"] == "hangup"


if __name__ == "__main__":  # pragma: no cover
    pytest.main([__file__, "-v"])
