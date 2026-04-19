"""WS-11 × WS-04 integration — `user_google_tokens` against real SQLite.

Tracks `test-plan-design-ws-11.md §Integration tests § WS-11 × WS-04`.
Marker: `integration` (still default-run; no real network — `responses`
mocks Google + sqlite is a tmp file).
"""

from __future__ import annotations

import pytest
import responses

from cloud_server.tools.direct import oauth
from cloud_server.tools.direct.sqlite_repo import SqliteUserGoogleTokensRepo


pytestmark = pytest.mark.integration


@pytest.fixture
def sqlite_repo(sqlite_with_schema):
    """SQLite-backed repo wired into the WS-11 oauth module."""
    repo = SqliteUserGoogleTokensRepo(sqlite_with_schema)
    oauth.set_repo(repo)
    return repo


# ---------------------------------------------------------------------
# Persistence
# ---------------------------------------------------------------------


class TestOAuthCallbackPersistence:
    @responses.activate
    def test_callback_writes_row_to_real_sqlite(self, sqlite_repo):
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
        import requests

        oauth.set_http(requests.Session())
        state = oauth.make_state("alice")
        oauth.handle_oauth_callback(code="abc", state=state)
        stored = sqlite_repo.get("alice")
        assert stored is not None
        assert stored.refresh_token == "RT_alice"
        assert "https://www.googleapis.com/auth/tasks" in stored.scopes
        # Row is in `user_google_tokens`
        assert "alice" in list(sqlite_repo.all_user_ids())

    @responses.activate
    def test_callback_upsert_rotates_refresh_token(self, sqlite_repo):
        for refresh in ("RT_v1", "RT_v2"):
            responses.add(
                responses.POST,
                oauth.GOOGLE_TOKEN_URL,
                json={
                    "access_token": "AT",
                    "refresh_token": refresh,
                    "expires_in": 3599,
                    "scope": "https://www.googleapis.com/auth/tasks",
                },
                status=200,
            )
        import requests

        oauth.set_http(requests.Session())
        oauth.handle_oauth_callback(
            code="abc", state=oauth.make_state("alice")
        )
        oauth.handle_oauth_callback(
            code="def", state=oauth.make_state("alice")
        )
        stored = sqlite_repo.get("alice")
        assert stored is not None
        assert stored.refresh_token == "RT_v2"

    @responses.activate
    def test_callback_rejects_unknown_user_id(self, sqlite_repo):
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
        # No user "ghost" in users table
        with pytest.raises(oauth.UnknownUserError):
            oauth.handle_oauth_callback(
                code="abc", state=oauth.make_state("ghost")
            )


# ---------------------------------------------------------------------
# Mint from DB
# ---------------------------------------------------------------------


class TestMintAccessTokenFromDb:
    @responses.activate
    def test_mint_uses_stored_refresh_token_for_user(self, sqlite_repo):
        sqlite_repo.upsert(
            "alice", "RT_alice_db", ("https://www.googleapis.com/auth/tasks",)
        )
        responses.add(
            responses.POST,
            oauth.GOOGLE_TOKEN_URL,
            json={"access_token": "AT_minted", "expires_in": 3599},
            status=200,
        )
        import requests

        oauth.set_http(requests.Session())
        token = oauth.mint_google_access_token("alice")
        assert token == "AT_minted"

    def test_mint_for_unknown_user_raises_ReauthRequired(self, sqlite_repo):
        with pytest.raises(oauth.ReauthRequired):
            oauth.mint_google_access_token("alice")

    @responses.activate
    def test_mint_after_invalid_grant_does_not_clear_row(self, sqlite_repo):
        sqlite_repo.upsert(
            "alice", "RT_alice_db", ("https://www.googleapis.com/auth/tasks",)
        )
        responses.add(
            responses.POST,
            oauth.GOOGLE_TOKEN_URL,
            json={"error": "invalid_grant"},
            status=400,
        )
        import requests

        oauth.set_http(requests.Session())
        with pytest.raises(oauth.ReauthRequired):
            oauth.mint_google_access_token("alice")
        # Stale row remains so the operator can re-run consent.
        assert sqlite_repo.get("alice") is not None


# ---------------------------------------------------------------------
# Foreign-key enforcement
# ---------------------------------------------------------------------


class TestForeignKeyEnforcement:
    def test_upsert_rejects_unknown_user_id(self, sqlite_repo):
        with pytest.raises(oauth.UnknownUserError):
            sqlite_repo.upsert(
                "ghost",
                "RT",
                ("https://www.googleapis.com/auth/tasks",),
            )
