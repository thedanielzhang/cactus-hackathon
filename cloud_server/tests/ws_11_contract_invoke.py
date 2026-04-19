"""WS-11 producer contract — `POST /tools/{tool_name}/invoke`.

Tracks `test-plan-design-ws-11.md §Contract tests § Producer contract:
POST /tools/{tool_name}/invoke`. Uses `fastapi.testclient.TestClient`
with `responses` library around Google clients.
"""

from __future__ import annotations

import pytest
import responses

from cloud_server.events.schemas import ToolResultPayload
from cloud_server.tools.direct import oauth


# ---------------------------------------------------------------------
# Body shape
# ---------------------------------------------------------------------


class TestInvokeBodyShape:
    def test_request_body_requires_call_id_user_id_args(self, ws11_client):
        # Missing user_id
        r = ws11_client.post(
            "/tools/log_purchase_to_sheet/invoke",
            json={"call_id": "c1", "args": {"item": "x", "qty": 1, "unit_price": 1}},
        )
        assert r.status_code == 422
        # Missing call_id
        r = ws11_client.post(
            "/tools/log_purchase_to_sheet/invoke",
            json={"user_id": "alice", "args": {"item": "x", "qty": 1, "unit_price": 1}},
        )
        assert r.status_code == 422
        # Missing args
        r = ws11_client.post(
            "/tools/log_purchase_to_sheet/invoke",
            json={"call_id": "c1", "user_id": "alice"},
        )
        assert r.status_code == 422

    def test_request_body_rejects_unknown_tool(self, ws11_client):
        r = ws11_client.post(
            "/tools/nonsense_tool_xyz/invoke",
            json={"call_id": "c1", "user_id": "alice", "args": {}},
        )
        assert r.status_code == 404

    def test_request_body_rejects_extra_fields(self, ws11_client):
        r = ws11_client.post(
            "/tools/log_purchase_to_sheet/invoke",
            json={
                "call_id": "c1",
                "user_id": "alice",
                "args": {"item": "x", "qty": 1, "unit_price": 1},
                "bogus_top_level_key": True,
            },
        )
        assert r.status_code == 422

    def test_request_body_conversation_context_optional(
        self, ws11_client, responses_mock
    ):
        responses_mock.add(
            responses.POST,
            (
                "https://sheets.googleapis.com/v4/spreadsheets/"
                "demo-sheet-id/values/Sheet1!A:D:append"
            ),
            json={"updates": {"updatedRange": "Sheet1!A2:D2", "updatedRows": 1}},
            status=200,
            match_querystring=False,
        )
        r = ws11_client.post(
            "/tools/log_purchase_to_sheet/invoke",
            json={
                "call_id": "c1",
                "user_id": "alice",
                "args": {"item": "x", "qty": 1, "unit_price": 1},
            },
        )
        assert r.status_code == 200, r.text

    def test_response_is_ToolResultPayload_shape(
        self, ws11_client, responses_mock
    ):
        responses_mock.add(
            responses.POST,
            (
                "https://sheets.googleapis.com/v4/spreadsheets/"
                "demo-sheet-id/values/Sheet1!A:D:append"
            ),
            json={"updates": {"updatedRange": "Sheet1!A7:D7", "updatedRows": 1}},
            status=200,
            match_querystring=False,
        )
        r = ws11_client.post(
            "/tools/log_purchase_to_sheet/invoke",
            json={
                "call_id": "c1",
                "user_id": "alice",
                "args": {"item": "salmon", "qty": 15, "unit_price": 7},
            },
        )
        assert r.status_code == 200
        body = r.json()
        # Required keys
        for k in ("kind", "staging_id", "status", "result", "summary"):
            assert k in body, f"missing {k!r} in {body}"
        assert body["kind"] == "tool_result"
        assert body["status"] in ("ok", "error")
        # Round-trips through the WS-00 model.
        ToolResultPayload.model_validate(body)


# ---------------------------------------------------------------------
# Router dispatch
# ---------------------------------------------------------------------


class TestRouterDispatch:
    def test_log_purchase_routes_to_handler(self, ws11_client, responses_mock):
        responses_mock.add(
            responses.POST,
            (
                "https://sheets.googleapis.com/v4/spreadsheets/"
                "demo-sheet-id/values/Sheet1!A:D:append"
            ),
            json={"updates": {"updatedRange": "Sheet1!A1:D1", "updatedRows": 1}},
            status=200,
            match_querystring=False,
        )
        r = ws11_client.post(
            "/tools/log_purchase_to_sheet/invoke",
            json={
                "call_id": "c1",
                "user_id": "alice",
                "args": {"item": "x", "qty": 1, "unit_price": 1},
            },
        )
        body = r.json()
        # NOT the canned stub
        assert body["result"] != {"mocked": True, "tool": "log_purchase_to_sheet"}
        assert body["status"] == "ok"
        assert "row" in body["result"]

    def test_add_to_google_tasks_routes_to_handler(
        self, ws11_client, responses_mock, oauth_repo
    ):
        oauth_repo.upsert(
            "alice", "RT_alice", ("https://www.googleapis.com/auth/tasks",)
        )
        responses_mock.add(
            responses.POST,
            oauth.GOOGLE_TOKEN_URL,
            json={"access_token": "AT2", "expires_in": 3599},
            status=200,
        )
        responses_mock.add(
            responses.POST,
            "https://tasks.googleapis.com/tasks/v1/lists/@default/tasks",
            json={
                "kind": "tasks#task",
                "id": "tid-1",
                "title": "Buy salmon",
                "selfLink": "https://...",
                "updated": "2026-04-19T10:00:00Z",
                "status": "needsAction",
            },
            status=200,
        )
        r = ws11_client.post(
            "/tools/add_to_google_tasks/invoke",
            json={
                "call_id": "c1",
                "user_id": "alice",
                "args": {"title": "Buy salmon"},
            },
        )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["status"] == "ok"
        assert body["result"]["task_id"] == "tid-1"

    def test_create_calendar_routes_to_handler(
        self, ws11_client, responses_mock, oauth_repo
    ):
        oauth_repo.upsert(
            "alice", "RT_alice", ("https://www.googleapis.com/auth/calendar.events",)
        )
        responses_mock.add(
            responses.POST,
            oauth.GOOGLE_TOKEN_URL,
            json={"access_token": "AT2", "expires_in": 3599},
            status=200,
        )
        responses_mock.add(
            responses.POST,
            "https://www.googleapis.com/calendar/v3/calendars/primary/events",
            json={
                "id": "evt-1",
                "htmlLink": "https://calendar.google.com/event?eid=X",
                "summary": "Demo",
                "start": {"dateTime": "2026-04-19T10:00:00-07:00"},
                "end": {"dateTime": "2026-04-19T11:00:00-07:00"},
            },
            status=200,
        )
        r = ws11_client.post(
            "/tools/create_google_calendar_event/invoke",
            json={
                "call_id": "c1",
                "user_id": "alice",
                "args": {
                    "title": "Demo",
                    "start": "2026-04-19T10:00:00-07:00",
                    "end": "2026-04-19T11:00:00-07:00",
                },
            },
        )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["status"] == "ok"
        assert body["result"]["event_id"] == "evt-1"

    def test_unregistered_tool_falls_back_to_stub(self, ws11_client):
        """Unknown tool name → 404. Known tool with no handler → stub.

        The Phase 1.2 registry has handlers for all three direct-API
        tools. To exercise the stub fallback path we temporarily pop
        a handler from the registry.
        """
        from cloud_server.tools import registry

        registry.HANDLERS.pop("add_to_google_tasks")
        r = ws11_client.post(
            "/tools/add_to_google_tasks/invoke",
            json={"call_id": "c1", "user_id": "alice", "args": {"title": "x"}},
        )
        assert r.status_code == 200
        body = r.json()
        assert body["result"] == {"mocked": True, "tool": "add_to_google_tasks"}
        assert body["summary"].startswith("stub")


# ---------------------------------------------------------------------
# Fixture round-trip
# ---------------------------------------------------------------------


class TestInvokeFixtureRoundTrip:
    def test_request_body_parses_with_pydantic(self):
        from cloud_server.tools.direct.stub import ToolInvokeRequest

        # Verify the canonical shape is parseable.
        body = {
            "call_id": "abc",
            "user_id": "alice",
            "args": {"item": "salmon", "qty": 15, "unit_price": 7},
            "conversation_context": {"topic": "groceries"},
            "staging_id": "deadbeef0011",
        }
        parsed = ToolInvokeRequest.model_validate(body)
        assert parsed.call_id == "abc"
        assert parsed.staging_id == "deadbeef0011"

    def test_response_body_round_trips_through_WS00_payload(self):
        # Construct + dump via WS-00's ToolResultPayload, then re-parse.
        original = ToolResultPayload(
            staging_id="abcdef012345",
            status="ok",
            result={"row": 7, "range": "Sheet1!A7:D7"},
            summary="Logged salmon x 15 @ $7 to row 7",
        )
        as_dict = original.model_dump()
        again = ToolResultPayload.model_validate(as_dict)
        assert again == original
        assert again.kind == "tool_result"
