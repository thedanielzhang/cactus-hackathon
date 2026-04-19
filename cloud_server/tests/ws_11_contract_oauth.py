"""WS-11 producer contract — OAuth start / callback endpoints.

Tracks `test-plan-design-ws-11.md §Contract tests § Producer contract:
OAuth start/callback`.
"""

from __future__ import annotations

from urllib.parse import parse_qs, urlparse

import responses

from cloud_server.tools.direct import oauth


class TestOAuthStartEndpoint:
    def test_start_redirects_to_google_with_required_params(self, ws11_client):
        r = ws11_client.get(
            "/oauth/google/start",
            params={"user_id": "alice"},
            follow_redirects=False,
        )
        assert r.status_code == 302
        loc = r.headers["location"]
        u = urlparse(loc)
        assert u.netloc == "accounts.google.com"
        assert u.path == "/o/oauth2/v2/auth"
        q = parse_qs(u.query)
        for key in (
            "client_id",
            "redirect_uri",
            "response_type",
            "access_type",
            "prompt",
            "scope",
            "state",
        ):
            assert key in q, f"missing {key} in consent URL"
        assert q["response_type"] == ["code"]
        assert q["access_type"] == ["offline"]
        assert q["prompt"] == ["consent"]
        # Scopes: space-separated string
        assert "https://www.googleapis.com/auth/tasks" in q["scope"][0]
        assert "https://www.googleapis.com/auth/calendar.events" in q["scope"][0]

    def test_start_requires_user_id(self, ws11_client):
        r = ws11_client.get("/oauth/google/start", follow_redirects=False)
        assert r.status_code == 422

    def test_start_unknown_user_returns_404(self, ws11_client):
        r = ws11_client.get(
            "/oauth/google/start",
            params={"user_id": "nobody-here"},
            follow_redirects=False,
        )
        assert r.status_code == 404


class TestOAuthCallbackEndpoint:
    def test_callback_persists_token_and_redirects_to_dashboard(
        self, ws11_client, responses_mock, oauth_repo
    ):
        responses_mock.add(
            responses.POST,
            oauth.GOOGLE_TOKEN_URL,
            json={
                "access_token": "AT",
                "refresh_token": "RT",
                "expires_in": 3599,
                "scope": (
                    "https://www.googleapis.com/auth/tasks "
                    "https://www.googleapis.com/auth/calendar.events"
                ),
            },
            status=200,
        )
        state = oauth.make_state("alice")
        r = ws11_client.get(
            "/oauth/google/callback",
            params={"code": "abc", "state": state},
            follow_redirects=False,
        )
        assert r.status_code == 302
        assert r.headers["location"].endswith("/dashboard")
        stored = oauth_repo.get("alice")
        assert stored is not None
        assert stored.refresh_token == "RT"

    def test_callback_invalid_code_returns_400(
        self, ws11_client, responses_mock, oauth_repo
    ):
        responses_mock.add(
            responses.POST,
            oauth.GOOGLE_TOKEN_URL,
            status=400,
            json={"error": "invalid_grant"},
        )
        state = oauth.make_state("alice")
        r = ws11_client.get(
            "/oauth/google/callback",
            params={"code": "bad", "state": state},
            follow_redirects=False,
        )
        assert r.status_code == 400

    def test_callback_missing_state_returns_400(self, ws11_client):
        r = ws11_client.get(
            "/oauth/google/callback",
            params={"code": "abc"},
            follow_redirects=False,
        )
        assert r.status_code == 400

    def test_callback_tampered_state_returns_400(self, ws11_client):
        state = oauth.make_state("alice")
        bad = state[:-1] + ("a" if state[-1] != "a" else "b")
        r = ws11_client.get(
            "/oauth/google/callback",
            params={"code": "abc", "state": bad},
            follow_redirects=False,
        )
        assert r.status_code == 400

    def test_callback_google_error_param_returns_400(self, ws11_client):
        r = ws11_client.get(
            "/oauth/google/callback",
            params={"error": "access_denied"},
            follow_redirects=False,
        )
        assert r.status_code == 400
