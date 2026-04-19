"""WS-11 unit tests — OAuth state token, code exchange, refresh mint.

Tracks `test-plan-design-ws-11.md §Unit tests §3`. All Google HTTP is
mocked via `responses`. Repo is `InMemoryUserGoogleTokensRepo`.
"""

from __future__ import annotations

import time

import pytest
import responses
from responses import matchers

from cloud_server.tools.direct import oauth


# ---------------------------------------------------------------------
# State token
# ---------------------------------------------------------------------


class TestOAuthState:
    def test_make_and_verify_round_trip(self):
        s = oauth.make_state("alice")
        assert oauth.verify_state(s) == "alice"

    def test_state_includes_user_id(self):
        s = oauth.make_state("alice")
        assert s.split("|", 1)[0] == "alice"

    def test_callback_rejects_missing_state(self):
        with pytest.raises(oauth.InvalidStateError):
            oauth.verify_state(None)
        with pytest.raises(oauth.InvalidStateError):
            oauth.verify_state("")

    def test_callback_rejects_tampered_state(self):
        s = oauth.make_state("alice")
        # Replace the trailing HMAC byte
        bad = s[:-1] + ("a" if s[-1] != "a" else "b")
        with pytest.raises(oauth.InvalidStateError):
            oauth.verify_state(bad)

    def test_callback_rejects_wrong_user_id_field(self):
        s = oauth.make_state("alice")
        # Swap user_id but keep HMAC — should fail HMAC check
        parts = s.split("|")
        parts[0] = "bob"
        with pytest.raises(oauth.InvalidStateError):
            oauth.verify_state("|".join(parts))

    def test_callback_rejects_expired_state(self):
        ancient = oauth.make_state(
            "alice", ts=int(time.time()) - oauth.STATE_TTL_SECONDS - 60
        )
        with pytest.raises(oauth.InvalidStateError):
            oauth.verify_state(ancient)

    def test_callback_rejects_malformed_state(self):
        with pytest.raises(oauth.InvalidStateError):
            oauth.verify_state("not-pipe-delimited")
        with pytest.raises(oauth.InvalidStateError):
            oauth.verify_state("alice|nonce|abc|sig")


# ---------------------------------------------------------------------
# Consent URL
# ---------------------------------------------------------------------


class TestConsentUrl:
    def test_consent_url_has_required_params(self):
        url = oauth.make_consent_url("alice")
        assert url.startswith("https://accounts.google.com/o/oauth2/v2/auth?")
        assert "client_id=" in url
        assert "redirect_uri=" in url
        assert "response_type=code" in url
        assert "access_type=offline" in url
        assert "prompt=consent" in url
        assert "scope=" in url
        assert "state=" in url

    def test_consent_url_carries_state_with_user_id(self):
        url = oauth.make_consent_url("alice")
        # State is URL-encoded — pull it out manually.
        from urllib.parse import parse_qs, urlparse

        q = parse_qs(urlparse(url).query)
        state_token = q["state"][0]
        assert oauth.verify_state(state_token) == "alice"


# ---------------------------------------------------------------------
# Code exchange
# ---------------------------------------------------------------------


class TestCodeExchange:
    @responses.activate
    def test_valid_code_exchange_persists_refresh_token(self, oauth_repo):
        responses.add(
            responses.POST,
            oauth.GOOGLE_TOKEN_URL,
            json={
                "access_token": "AT_alice",
                "refresh_token": "RT_alice",
                "expires_in": 3599,
                "scope": (
                    "https://www.googleapis.com/auth/tasks "
                    "https://www.googleapis.com/auth/calendar.events"
                ),
            },
            status=200,
        )
        # Re-install session so `responses` patches it.
        import requests

        oauth.set_http(requests.Session())
        state = oauth.make_state("alice")
        stored = oauth.handle_oauth_callback(code="abc", state=state)
        assert stored.user_id == "alice"
        assert stored.refresh_token == "RT_alice"
        assert "https://www.googleapis.com/auth/tasks" in stored.scopes

    @responses.activate
    def test_exchange_5xx_raises_OAuthExchangeError(self, oauth_repo):
        responses.add(
            responses.POST,
            oauth.GOOGLE_TOKEN_URL,
            status=503,
            json={"error": "service_unavailable"},
        )
        import requests

        oauth.set_http(requests.Session())
        state = oauth.make_state("alice")
        with pytest.raises(oauth.OAuthExchangeError):
            oauth.handle_oauth_callback(code="abc", state=state)

    @responses.activate
    def test_exchange_invalid_grant_raises_OAuthExchangeError(self, oauth_repo):
        responses.add(
            responses.POST,
            oauth.GOOGLE_TOKEN_URL,
            status=400,
            json={"error": "invalid_grant"},
        )
        import requests

        oauth.set_http(requests.Session())
        state = oauth.make_state("alice")
        with pytest.raises(oauth.OAuthExchangeError):
            oauth.handle_oauth_callback(code="bad", state=state)

    @responses.activate
    def test_exchange_unknown_user_id_rejected(self, oauth_repo):
        responses.add(
            responses.POST,
            oauth.GOOGLE_TOKEN_URL,
            json={
                "access_token": "AT",
                "refresh_token": "RT",
                "expires_in": 3599,
                "scope": "",
            },
            status=200,
        )
        import requests

        oauth.set_http(requests.Session())
        state = oauth.make_state("nobody")
        with pytest.raises(oauth.UnknownUserError):
            oauth.handle_oauth_callback(code="abc", state=state)

    @responses.activate
    def test_rotates_existing_refresh_token(self, oauth_repo):
        # First exchange
        responses.add(
            responses.POST,
            oauth.GOOGLE_TOKEN_URL,
            json={
                "access_token": "AT_v1",
                "refresh_token": "RT_v1",
                "expires_in": 3599,
                "scope": "https://www.googleapis.com/auth/tasks",
            },
            status=200,
        )
        # Second exchange (re-consent)
        responses.add(
            responses.POST,
            oauth.GOOGLE_TOKEN_URL,
            json={
                "access_token": "AT_v2",
                "refresh_token": "RT_v2",
                "expires_in": 3599,
                "scope": "https://www.googleapis.com/auth/tasks",
            },
            status=200,
        )
        import requests

        oauth.set_http(requests.Session())
        state1 = oauth.make_state("alice")
        oauth.handle_oauth_callback(code="abc", state=state1)
        state2 = oauth.make_state("alice")
        oauth.handle_oauth_callback(code="def", state=state2)
        stored = oauth_repo.get("alice")
        assert stored is not None
        assert stored.refresh_token == "RT_v2"


# ---------------------------------------------------------------------
# Refresh mint
# ---------------------------------------------------------------------


class TestRefreshMint:
    @responses.activate
    def test_mint_access_token_from_stored_refresh(self, oauth_repo):
        oauth_repo.upsert(
            "alice",
            "RT_alice",
            ("https://www.googleapis.com/auth/tasks",),
        )
        responses.add(
            responses.POST,
            oauth.GOOGLE_TOKEN_URL,
            json={"access_token": "AT2", "expires_in": 3599},
            status=200,
            match=[
                matchers.urlencoded_params_matcher(
                    {
                        "client_id": "DEMO_CLIENT_ID",
                        "client_secret": "DEMO_CLIENT_SECRET",
                        "refresh_token": "RT_alice",
                        "grant_type": "refresh_token",
                    }
                )
            ],
        )
        import requests

        oauth.set_http(requests.Session())
        token = oauth.mint_google_access_token("alice")
        assert token == "AT2"

    @responses.activate
    def test_mint_propagates_invalid_grant_as_ReauthRequired(self, oauth_repo):
        oauth_repo.upsert(
            "alice", "RT_alice", ("https://www.googleapis.com/auth/tasks",)
        )
        responses.add(
            responses.POST,
            oauth.GOOGLE_TOKEN_URL,
            json={"error": "invalid_grant"},
            status=400,
        )
        import requests

        oauth.set_http(requests.Session())
        with pytest.raises(oauth.ReauthRequired) as exc:
            oauth.mint_google_access_token("alice")
        assert exc.value.user_id == "alice"
        # Row should NOT be deleted on invalid_grant — operator
        # re-runs consent which overwrites in place.
        assert oauth_repo.get("alice") is not None

    def test_mint_for_user_with_no_token_raises_ReauthRequired(self, oauth_repo):
        with pytest.raises(oauth.ReauthRequired) as exc:
            oauth.mint_google_access_token("alice")
        assert exc.value.user_id == "alice"

    @responses.activate
    def test_mint_5xx_raises_OAuthExchangeError(self, oauth_repo):
        oauth_repo.upsert(
            "alice", "RT_alice", ("https://www.googleapis.com/auth/tasks",)
        )
        responses.add(
            responses.POST, oauth.GOOGLE_TOKEN_URL, status=502
        )
        import requests

        oauth.set_http(requests.Session())
        with pytest.raises(oauth.OAuthExchangeError):
            oauth.mint_google_access_token("alice")
