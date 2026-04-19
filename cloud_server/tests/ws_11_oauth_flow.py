"""WS-11 acceptance — full OAuth round-trip with mocked Google.

Brief acceptance signal (workstreams.md §WS-11):
    pytest cloud_server/tests/test_oauth_flow.py — refresh token
    round-trip with mocked Google.

The brief names `test_oauth_flow.py`; per the WS-11 Makefile glob the
file lives at `cloud_server/tests/ws_11_oauth_flow.py`. A thin alias
`cloud_server/tests/test_oauth_flow.py` re-exports every test from this
module so the brief's exact pytest command still works.

Tracks `test-plan-design-ws-11.md §Acceptance § Tier 1`.
"""

from __future__ import annotations

from urllib.parse import parse_qs, urlparse

import pytest
import requests
import responses

from cloud_server.events.schemas import ToolResultPayload
from cloud_server.tools.direct import oauth


def test_full_consent_to_first_call_roundtrip(
    ws11_client, responses_mock, oauth_repo
):
    """End-to-end: start → callback → invoke (mints + Tasks API)."""
    # 1. Start consent — capture redirect URL + state.
    r = ws11_client.get(
        "/oauth/google/start",
        params={"user_id": "alice"},
        follow_redirects=False,
    )
    assert r.status_code == 302
    consent_url = r.headers["location"]
    state = parse_qs(urlparse(consent_url).query)["state"][0]

    # 2. Mock Google's code exchange.
    responses_mock.add(
        responses.POST,
        oauth.GOOGLE_TOKEN_URL,
        json={
            "access_token": "AT1",
            "refresh_token": "RT_alice_test_fixture_not_real",
            "expires_in": 3599,
            "scope": (
                "https://www.googleapis.com/auth/tasks "
                "https://www.googleapis.com/auth/calendar.events"
            ),
        },
        status=200,
    )

    # 3. Browser hits callback (we follow with a GET).
    r = ws11_client.get(
        "/oauth/google/callback",
        params={"code": "abc", "state": state},
        follow_redirects=False,
    )
    assert r.status_code == 302
    stored = oauth_repo.get("alice")
    assert stored is not None
    assert stored.refresh_token == "RT_alice_test_fixture_not_real"

    # 4. Mock Google's refresh-token mint (called per invoke).
    responses_mock.add(
        responses.POST,
        oauth.GOOGLE_TOKEN_URL,
        json={"access_token": "AT2", "expires_in": 3599},
        status=200,
    )

    # 5. Mock the Tasks API endpoint and capture Authorization header.
    auth_seen: list[str] = []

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

    # 6. Invoke the tool — should refresh + call Tasks.
    r = ws11_client.post(
        "/tools/add_to_google_tasks/invoke",
        json={
            "call_id": "c-001",
            "user_id": "alice",
            "args": {"title": "Buy salmon"},
        },
    )
    assert r.status_code == 200, r.text
    body = r.json()

    # 7. Response is a parseable ToolResultPayload(status=ok).
    parsed = ToolResultPayload.model_validate(body)
    assert parsed.status == "ok"
    assert parsed.result["task_id"] == "tid"

    # 8. Authorization header carried the freshly-minted access token.
    assert auth_seen == ["Bearer AT2"]


def test_refresh_token_expired_returns_reauth_required_payload(
    ws11_client, responses_mock, oauth_repo
):
    """Mock the 7-day Testing-mode `invalid_grant` reply — handler must
    surface a `ToolResultPayload(status="error", summary=~"re-consent")`
    rather than 500ing."""
    oauth_repo.upsert(
        "alice",
        "RT_expired",
        ("https://www.googleapis.com/auth/tasks",),
    )
    responses_mock.add(
        responses.POST,
        oauth.GOOGLE_TOKEN_URL,
        json={"error": "invalid_grant"},
        status=400,
    )
    r = ws11_client.post(
        "/tools/add_to_google_tasks/invoke",
        json={
            "call_id": "c-001",
            "user_id": "alice",
            "args": {"title": "Buy salmon"},
        },
    )
    assert r.status_code == 200
    body = r.json()
    parsed = ToolResultPayload.model_validate(body)
    assert parsed.status == "error"
    assert "consent" in parsed.summary.lower()
    assert "alice" in parsed.summary


def test_service_account_sheets_write_does_not_consult_user_tokens(
    ws11_client, responses_mock, oauth_repo
):
    """Sheets is service-account-bound; no `user_google_tokens` lookup."""
    # Deliberately do NOT seed a token for alice. Sheets must still
    # succeed via the service-account-shaped bearer.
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
            "call_id": "c-001",
            "user_id": "alice",
            "args": {"item": "salmon", "qty": 15, "unit_price": 7},
        },
    )
    assert r.status_code == 200
    body = r.json()
    parsed = ToolResultPayload.model_validate(body)
    assert parsed.status == "ok"

    # No POST to oauth2.googleapis.com fired.
    token_calls = [
        c for c in responses_mock.calls
        if c.request.url.startswith("https://oauth2.googleapis.com/token")
    ]
    assert token_calls == []
