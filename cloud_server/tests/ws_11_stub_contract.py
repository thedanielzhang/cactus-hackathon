"""WS-11 stub-shape regression — guards `ToolResultPayload` drift.

Tracks `test-plan-design-ws-11.md §Mock contract § Stub contract
invariants`. If WS-00 changes `ToolResultPayload`, these break loudly.
"""

from __future__ import annotations

from cloud_server.events.schemas import ToolResultPayload


def test_stub_returns_ToolResultPayload_shape(ws11_client):
    """When no handler is registered, the canned stub matches WS-00."""
    from cloud_server.tools import registry

    # Pop the real handler so the stub fallback fires.
    registry.HANDLERS.pop("log_purchase_to_sheet")
    r = ws11_client.post(
        "/tools/log_purchase_to_sheet/invoke",
        json={
            "call_id": "c1",
            "user_id": "alice",
            "args": {"item": "x", "qty": 1, "unit_price": 1},
        },
    )
    assert r.status_code == 200
    body = r.json()
    # MUST round-trip through WS-00's canonical Pydantic model.
    parsed = ToolResultPayload.model_validate(body)
    assert parsed.kind == "tool_result"
    assert parsed.status == "ok"


def test_stub_echoes_staging_id_from_request(ws11_client):
    from cloud_server.tools import registry

    registry.HANDLERS.pop("add_to_google_tasks")
    pinned = "deadbeef0011"
    r = ws11_client.post(
        "/tools/add_to_google_tasks/invoke",
        json={
            "call_id": "c1",
            "user_id": "alice",
            "args": {"title": "x"},
            "staging_id": pinned,
        },
    )
    assert r.status_code == 200
    body = r.json()
    assert body["staging_id"] == pinned


def test_stub_synthesizes_default_staging_id_when_absent(ws11_client):
    from cloud_server.tools import registry

    registry.HANDLERS.pop("create_google_calendar_event")
    r = ws11_client.post(
        "/tools/create_google_calendar_event/invoke",
        json={
            "call_id": "c1",
            "user_id": "alice",
            "args": {
                "title": "x",
                "start": "2026-04-19T10:00:00-07:00",
                "end": "2026-04-19T11:00:00-07:00",
            },
        },
    )
    assert r.status_code == 200
    body = r.json()
    # 12 chars (DEC-002), zeroes are the documented default.
    assert len(body["staging_id"]) == 12
    assert body["staging_id"] == "000000000000"
