"""WS-11 × WS-04 × WS-01 — full router end-to-end with stubs.

Tracks `test-plan-design-ws-11.md §Integration tests § WS-11 × WS-04 ×
WS-01`. Real FastAPI app; SQLite-backed `user_google_tokens`; mocked
Google.
"""

from __future__ import annotations

import pytest
import responses
from fastapi import FastAPI
from fastapi.testclient import TestClient

from cloud_server.events.schemas import ToolResultPayload
from cloud_server.tools import direct
from cloud_server.tools.direct import oauth
from cloud_server.tools.direct.sqlite_repo import SqliteUserGoogleTokensRepo


pytestmark = pytest.mark.integration


@pytest.fixture
def app_with_sqlite(sqlite_with_schema):
    """FastAPI app + SQLite-backed repo."""
    app = FastAPI()
    direct.register_routers(app)
    oauth.set_repo(SqliteUserGoogleTokensRepo(sqlite_with_schema))
    return app


@pytest.fixture
def client_with_sqlite(app_with_sqlite):
    return TestClient(app_with_sqlite)


def test_invoke_log_purchase_happy_path_mocked_google(
    client_with_sqlite, responses_mock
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
    r = client_with_sqlite.post(
        "/tools/log_purchase_to_sheet/invoke",
        json={
            "call_id": "c-001",
            "user_id": "alice",
            "args": {"item": "salmon", "qty": 15, "unit_price": 7},
        },
    )
    assert r.status_code == 200
    body = r.json()
    parsed = ToolResultPayload.model_validate(body)
    assert parsed.status == "ok"
    assert parsed.result["row"] == 2


def test_invoke_add_tasks_mints_access_token_from_db(
    client_with_sqlite, responses_mock, sqlite_with_schema
):
    # Pre-seed token directly in DB
    repo = SqliteUserGoogleTokensRepo(sqlite_with_schema)
    repo.upsert("alice", "RT_alice", ("https://www.googleapis.com/auth/tasks",))
    oauth.set_repo(repo)

    # Capture the outbound Authorization header
    minted_token = "AT_minted_from_db"
    responses_mock.add(
        responses.POST,
        oauth.GOOGLE_TOKEN_URL,
        json={"access_token": minted_token, "expires_in": 3599},
        status=200,
    )
    auth_seen = []

    def _capture(request):
        auth_seen.append(request.headers.get("Authorization", ""))
        return (
            200,
            {},
            (
                '{"id":"tid","title":"Buy salmon","selfLink":"...",'
                '"updated":"2026-04-19T10:00:00Z","status":"needsAction"}'
            ),
        )

    responses_mock.add_callback(
        responses.POST,
        "https://tasks.googleapis.com/tasks/v1/lists/@default/tasks",
        callback=_capture,
        content_type="application/json",
    )
    r = client_with_sqlite.post(
        "/tools/add_to_google_tasks/invoke",
        json={
            "call_id": "c-001",
            "user_id": "alice",
            "args": {"title": "Buy salmon"},
        },
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["status"] == "ok"
    assert auth_seen == [f"Bearer {minted_token}"]


def test_invoke_create_calendar_mints_access_token_from_db(
    client_with_sqlite, responses_mock, sqlite_with_schema
):
    repo = SqliteUserGoogleTokensRepo(sqlite_with_schema)
    repo.upsert(
        "alice",
        "RT_alice",
        ("https://www.googleapis.com/auth/calendar.events",),
    )
    oauth.set_repo(repo)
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
    r = client_with_sqlite.post(
        "/tools/create_google_calendar_event/invoke",
        json={
            "call_id": "c-001",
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


def test_invoke_tool_without_consented_user_returns_error_payload(
    client_with_sqlite, responses_mock
):
    """No token row for `bob` → handler returns ToolResultPayload(status=error)."""
    r = client_with_sqlite.post(
        "/tools/add_to_google_tasks/invoke",
        json={
            "call_id": "c-001",
            "user_id": "bob",
            "args": {"title": "x"},
        },
    )
    assert r.status_code == 200
    body = r.json()
    parsed = ToolResultPayload.model_validate(body)
    assert parsed.status == "error"
    assert "google consent required" in parsed.summary
    assert "bob" in parsed.summary


def test_invoke_after_google_500_returns_error_payload(
    client_with_sqlite, responses_mock, sqlite_with_schema
):
    repo = SqliteUserGoogleTokensRepo(sqlite_with_schema)
    repo.upsert("alice", "RT_alice", ("https://www.googleapis.com/auth/tasks",))
    oauth.set_repo(repo)
    responses_mock.add(
        responses.POST,
        oauth.GOOGLE_TOKEN_URL,
        json={"access_token": "AT", "expires_in": 3599},
        status=200,
    )
    responses_mock.add(
        responses.POST,
        "https://tasks.googleapis.com/tasks/v1/lists/@default/tasks",
        status=500,
        json={"error": {"code": 500, "message": "internal"}},
    )
    r = client_with_sqlite.post(
        "/tools/add_to_google_tasks/invoke",
        json={
            "call_id": "c-001",
            "user_id": "alice",
            "args": {"title": "Buy salmon"},
        },
    )
    assert r.status_code == 200  # NOT a 500
    body = r.json()
    parsed = ToolResultPayload.model_validate(body)
    assert parsed.status == "error"
    assert "HTTP 500" in parsed.summary
