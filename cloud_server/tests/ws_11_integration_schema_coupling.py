"""WS-11 × WS-00 schema coupling tests.

Tracks `test-plan-design-ws-11.md §Integration tests § WS-11 × WS-00`.
Each handler emission is re-parsed through `ToolResultPayload` so a
WS-00 field rename breaks here.
"""

from __future__ import annotations

import pytest
import responses

from cloud_server.events.schemas import ToolResultPayload
from cloud_server.tools.direct import oauth


pytestmark = pytest.mark.integration


class TestToolResultPayloadProduction:
    def test_log_purchase_emits_parsable_ToolResultPayload(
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
                "args": {"item": "salmon", "qty": 15, "unit_price": 7},
            },
        )
        body = r.json()
        ToolResultPayload.model_validate(body)

    def test_add_to_google_tasks_emits_parsable_ToolResultPayload(
        self, ws11_client, responses_mock, oauth_repo
    ):
        oauth_repo.upsert(
            "alice", "RT_alice", ("https://www.googleapis.com/auth/tasks",)
        )
        responses_mock.add(
            responses.POST,
            oauth.GOOGLE_TOKEN_URL,
            json={"access_token": "AT", "expires_in": 3599},
            status=200,
        )
        responses_mock.add(
            responses.POST,
            "https://tasks.googleapis.com/tasks/v1/lists/@default/tasks",
            json={"id": "tid", "title": "x", "selfLink": "...", "updated": "2026-04-19T10:00:00Z", "status": "needsAction"},
            status=200,
        )
        r = ws11_client.post(
            "/tools/add_to_google_tasks/invoke",
            json={
                "call_id": "c1",
                "user_id": "alice",
                "args": {"title": "x"},
            },
        )
        ToolResultPayload.model_validate(r.json())

    def test_create_calendar_emits_parsable_ToolResultPayload(
        self, ws11_client, responses_mock, oauth_repo
    ):
        oauth_repo.upsert(
            "alice", "RT_alice", ("https://www.googleapis.com/auth/calendar.events",)
        )
        responses_mock.add(
            responses.POST,
            oauth.GOOGLE_TOKEN_URL,
            json={"access_token": "AT", "expires_in": 3599},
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
        ToolResultPayload.model_validate(r.json())


class TestStagingIdPropagation:
    def test_staging_id_echoed_from_request_to_result(
        self, ws11_client, responses_mock
    ):
        # Pop handler so the stub fires (the stub is the path that
        # echoes staging_id from the request body verbatim).
        from cloud_server.tools import registry

        registry.HANDLERS.pop("log_purchase_to_sheet")
        pinned = "abcdef012345"
        r = ws11_client.post(
            "/tools/log_purchase_to_sheet/invoke",
            json={
                "call_id": "c1",
                "user_id": "alice",
                "args": {"item": "x", "qty": 1, "unit_price": 1},
                "staging_id": pinned,
            },
        )
        assert r.json()["staging_id"] == pinned

    def test_staging_id_deterministic_for_real_handler_with_no_input(
        self, ws11_client, responses_mock
    ):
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
        # Two identical requests; each invocation derives its own
        # staging_id from (call_id, user_id, args). Same inputs ->
        # same staging_id.
        body = {
            "call_id": "c1",
            "user_id": "alice",
            "args": {"item": "salmon", "qty": 15, "unit_price": 7},
        }
        r1 = ws11_client.post("/tools/log_purchase_to_sheet/invoke", json=body)
        # Re-add the same mock for the second request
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
        r2 = ws11_client.post("/tools/log_purchase_to_sheet/invoke", json=body)
        assert r1.json()["staging_id"] == r2.json()["staging_id"]
        assert len(r1.json()["staging_id"]) == 12
