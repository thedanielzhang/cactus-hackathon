"""WS-04 acceptance test — `pytest cloud_server/tests/test_rest.py`.

Pinned as the WS-04 acceptance command in `workstreams.md` §WS-04.
Covers every REST endpoint the dashboard backend exposes:

  GET    /users
  GET    /users/{user_id}
  GET    /users/{user_id}/contacts
  POST   /users/{user_id}/contacts
  PUT    /users/{user_id}/contacts/{contact_id}
  DELETE /users/{user_id}/contacts/{contact_id}
  GET    /users/{user_id}/tool-config
  PUT    /users/{user_id}/tool-config
  GET    /users/{user_id}/calls
  GET    /calls/{call_id}
  GET    /oauth/google/start
  GET    /oauth/google/callback

Runs against an in-memory SQLite seeded with Alice + Bob + reciprocal
contacts + the six MVP tool rows (per `cloud_server/db/seeds.py`). No
network is touched: the OAuth callback POST to
`https://oauth2.googleapis.com/token` is intercepted via `respx` so the
token-exchange path runs end-to-end against a canned Google reply.

Determinism notes:
  - SQLite is `:memory:` per test — no shared on-disk state.
  - State-signing secret is deterministic (`OAUTH_STATE_SECRET` env
    var; defaults to a fixed dev string via `_state_secret()`).
  - No wall-clock assertions; every timestamp-equality check is
    structural ("same ISO-8601 shape"), not value-identity.
  - `mount_inference=False` on every `create_app` call so WS-07 stub
    engine import (and its CACTUS dylib path) stays out of this test's
    boot time.
"""

from __future__ import annotations

import json
from typing import Iterator

import httpx
import pytest
import respx
from fastapi.testclient import TestClient

from cloud_server.app import create_app
from cloud_server.auth.oauth import GOOGLE_TOKEN_URL, make_state


# --------------------------------------------------------------------
# Fixtures
# --------------------------------------------------------------------


@pytest.fixture
def app():
    """Fresh in-memory SQLite + WS-04 router; OAuth test credentials injected."""
    return create_app(
        database_url="sqlite:///:memory:",
        seed_demo=True,
        mount_rest=True,
        mount_inference=False,
        google_client_id="fake-client-id",
        google_client_secret="fake-client-secret",
        google_redirect_uri="http://localhost:8000/oauth/google/callback",
    )


@pytest.fixture
def client(app) -> Iterator[TestClient]:
    with TestClient(app) as c:
        yield c


# --------------------------------------------------------------------
# Users
# --------------------------------------------------------------------


def test_get_users_returns_alice_and_bob(client: TestClient) -> None:
    """Seed presence + shape: `GET /users` returns Alice + Bob as UserOut."""
    resp = client.get("/users")
    assert resp.status_code == 200
    body = resp.json()
    assert isinstance(body, list)
    assert len(body) == 2
    ids = {u["id"] for u in body}
    names = {u["display_name"] for u in body}
    assert ids == {"alice", "bob"}
    assert names == {"Alice", "Bob"}
    # Every entry carries exactly the UserOut shape — no bonus fields.
    for row in body:
        assert set(row.keys()) == {"id", "display_name"}


def test_get_user_by_id_returns_user(client: TestClient) -> None:
    resp = client.get("/users/alice")
    assert resp.status_code == 200
    assert resp.json() == {"id": "alice", "display_name": "Alice"}


def test_get_user_unknown_returns_404(client: TestClient) -> None:
    resp = client.get("/users/does-not-exist")
    assert resp.status_code == 404
    assert resp.json() == {"detail": "user not found"}


# --------------------------------------------------------------------
# Contacts
# --------------------------------------------------------------------


def test_get_contacts_returns_reciprocal_seed(client: TestClient) -> None:
    """Alice's seed contacts include Bob (and only Bob)."""
    resp = client.get("/users/alice/contacts")
    assert resp.status_code == 200
    body = resp.json()
    assert len(body) == 1
    contact = body[0]
    assert contact["owner_id"] == "alice"
    assert contact["peer_id"] == "bob"
    assert contact["display_name"] == "Bob"
    assert set(contact.keys()) == {"id", "owner_id", "peer_id", "display_name"}


def test_get_contacts_for_unknown_user_returns_404(client: TestClient) -> None:
    resp = client.get("/users/nope/contacts")
    assert resp.status_code == 404
    assert resp.json() == {"detail": "user not found"}


def test_create_update_delete_contact_roundtrip(client: TestClient) -> None:
    """POST → GET → PUT → GET → DELETE → GET covers the whole CRUD loop.

    The POST peer is Bob (seed already owns `alice→bob`, so we create
    a *new* user Dave first via direct DB insert and use that as the
    peer — POST against an existing edge would trip the
    `UNIQUE(owner_id, peer_id)` constraint and 409.
    """
    # Add Dave directly to the users table so Alice can befriend him.
    conn = client.app.state.db
    conn.execute(
        "INSERT INTO users (id, display_name) VALUES (?, ?)",
        ("dave", "Dave"),
    )
    conn.commit()

    # POST.
    resp = client.post(
        "/users/alice/contacts",
        json={"peer_id": "dave", "display_name": "Dave"},
    )
    assert resp.status_code == 201, resp.text
    created = resp.json()
    assert created["owner_id"] == "alice"
    assert created["peer_id"] == "dave"
    assert created["display_name"] == "Dave"
    contact_id = created["id"]

    # GET lists it.
    listed = client.get("/users/alice/contacts").json()
    assert any(c["id"] == contact_id for c in listed)

    # PUT renames.
    resp = client.put(
        f"/users/alice/contacts/{contact_id}",
        json={"peer_id": "dave", "display_name": "Davey"},
    )
    assert resp.status_code == 200
    assert resp.json()["display_name"] == "Davey"

    # DELETE.
    resp = client.delete(f"/users/alice/contacts/{contact_id}")
    assert resp.status_code == 204

    # Subsequent GET no longer lists it.
    listed = client.get("/users/alice/contacts").json()
    assert not any(c["id"] == contact_id for c in listed)


def test_post_contact_self_reference_rejected(client: TestClient) -> None:
    resp = client.post(
        "/users/alice/contacts",
        json={"peer_id": "alice", "display_name": "Self"},
    )
    assert resp.status_code == 400


def test_post_contact_missing_peer_rejected(client: TestClient) -> None:
    resp = client.post(
        "/users/alice/contacts",
        json={"peer_id": "nobody", "display_name": "Ghost"},
    )
    assert resp.status_code == 404


def test_delete_unknown_contact_returns_404(client: TestClient) -> None:
    resp = client.delete("/users/alice/contacts/not-a-real-id")
    assert resp.status_code == 404


# --------------------------------------------------------------------
# Tool config
# --------------------------------------------------------------------


def test_get_tool_config_returns_six_seeded_rows(client: TestClient) -> None:
    resp = client.get("/users/alice/tool-config")
    assert resp.status_code == 200
    entries = resp.json()
    assert len(entries) == 6
    names = {e["tool_name"] for e in entries}
    assert names == {
        "add_to_google_tasks",
        "check_local_inventory",
        "create_google_calendar_event",
        "debug_oncall_issue",
        "log_purchase_to_sheet",
        "update_local_todo",
    }
    # Default seed = enabled + no override.
    assert all(e["enabled"] is True for e in entries)
    assert all(e["trigger_override"] is None for e in entries)
    # Ordered alphabetically by tool_name for determinism.
    assert [e["tool_name"] for e in entries] == sorted(names)


def test_put_tool_config_mutates_one_row(client: TestClient) -> None:
    resp = client.put(
        "/users/alice/tool-config",
        json={
            "tool_name": "log_purchase_to_sheet",
            "enabled": False,
            "trigger_override": "when the user confirms a purchase",
        },
    )
    assert resp.status_code == 200
    updated = resp.json()
    assert updated["enabled"] is False
    assert updated["trigger_override"] == "when the user confirms a purchase"

    # Subsequent GET reflects the mutation.
    entries = client.get("/users/alice/tool-config").json()
    match = next(e for e in entries if e["tool_name"] == "log_purchase_to_sheet")
    assert match["enabled"] is False
    assert match["trigger_override"] == "when the user confirms a purchase"


def test_put_tool_config_unknown_user_returns_404(client: TestClient) -> None:
    resp = client.put(
        "/users/nope/tool-config",
        json={"tool_name": "update_local_todo", "enabled": True, "trigger_override": None},
    )
    assert resp.status_code == 404


# --------------------------------------------------------------------
# Calls
# --------------------------------------------------------------------


def test_get_calls_for_user_empty_by_default(client: TestClient) -> None:
    """Seed plants no calls; endpoint returns [] not 404."""
    resp = client.get("/users/alice/calls")
    assert resp.status_code == 200
    assert resp.json() == []


def test_get_calls_for_user_includes_seeded_row(client: TestClient) -> None:
    conn = client.app.state.db
    conn.execute(
        "INSERT INTO calls (id, caller_id, callee_id, started_at, ended_at, status) "
        "VALUES (?, ?, ?, ?, ?, ?)",
        (
            "call_123",
            "alice",
            "bob",
            "2026-04-19T12:00:00Z",
            "2026-04-19T12:03:00Z",
            "ended",
        ),
    )
    conn.commit()

    resp = client.get("/users/alice/calls")
    assert resp.status_code == 200
    body = resp.json()
    assert len(body) == 1
    row = body[0]
    assert row["id"] == "call_123"
    assert row["caller_id"] == "alice"
    assert row["callee_id"] == "bob"
    assert row["status"] == "ended"

    # Same call also shows up for Bob (callee).
    bob_calls = client.get("/users/bob/calls").json()
    assert len(bob_calls) == 1
    assert bob_calls[0]["id"] == "call_123"


def test_get_call_by_id_returns_summary(client: TestClient) -> None:
    conn = client.app.state.db
    conn.execute(
        "INSERT INTO calls (id, caller_id, callee_id, started_at, ended_at, status) "
        "VALUES (?, ?, ?, ?, ?, ?)",
        (
            "call_abc",
            "alice",
            "bob",
            "2026-04-19T12:00:00Z",
            None,
            "ringing",
        ),
    )
    conn.commit()
    resp = client.get("/calls/call_abc")
    assert resp.status_code == 200
    body = resp.json()
    assert body["id"] == "call_abc"
    assert body["status"] == "ringing"
    assert body["ended_at"] is None


def test_get_call_unknown_returns_404(client: TestClient) -> None:
    resp = client.get("/calls/missing")
    assert resp.status_code == 404


# --------------------------------------------------------------------
# OAuth
# --------------------------------------------------------------------


def test_oauth_start_redirects_to_google(client: TestClient) -> None:
    resp = client.get(
        "/oauth/google/start?user_id=alice", follow_redirects=False
    )
    assert resp.status_code == 302
    location = resp.headers["location"]
    assert location.startswith("https://accounts.google.com/o/oauth2/v2/auth?")
    assert "state=" in location
    assert "client_id=fake-client-id" in location
    assert "access_type=offline" in location
    assert "prompt=consent" in location


def test_oauth_start_unknown_user_returns_404(client: TestClient) -> None:
    resp = client.get(
        "/oauth/google/start?user_id=nobody", follow_redirects=False
    )
    assert resp.status_code == 404


def test_oauth_callback_writes_refresh_token(client: TestClient) -> None:
    """End-to-end: valid state + mocked Google token reply → row in
    `user_google_tokens`.
    """
    state = make_state("alice")

    fake_token_response = {
        "access_token": "ya29.fake-access-token-for-tests",
        "expires_in": 3600,
        "refresh_token": "1//fake-refresh-token-for-tests",
        "scope": "https://www.googleapis.com/auth/tasks https://www.googleapis.com/auth/calendar.events",
        "token_type": "Bearer",
    }

    with respx.mock(assert_all_called=False) as mock:
        mock.post(GOOGLE_TOKEN_URL).mock(
            return_value=httpx.Response(200, json=fake_token_response)
        )
        resp = client.get(
            f"/oauth/google/callback?state={state}&code=fake_authorization_code"
        )

    assert resp.status_code == 200, resp.text
    assert resp.json() == {"ok": True, "user_id": "alice"}

    conn = client.app.state.db
    row = conn.execute(
        "SELECT user_id, refresh_token, access_token, scopes "
        "FROM user_google_tokens WHERE user_id = ?",
        ("alice",),
    ).fetchone()
    assert row is not None
    assert row["user_id"] == "alice"
    assert row["refresh_token"] == "1//fake-refresh-token-for-tests"
    assert row["access_token"] == "ya29.fake-access-token-for-tests"
    assert "tasks" in row["scopes"] and "calendar.events" in row["scopes"]


def test_oauth_callback_invalid_state_rejected(client: TestClient) -> None:
    """A malformed state should 400; no network call made."""
    with respx.mock(assert_all_called=False) as mock:
        # Register a handler that would blow up the test if hit — the
        # callback must reject the state *before* attempting the token
        # exchange.
        mock.post(GOOGLE_TOKEN_URL).mock(
            return_value=httpx.Response(
                500, json={"error": "should not have been called"}
            )
        )
        resp = client.get(
            "/oauth/google/callback?state=not-a-real-state&code=irrelevant"
        )
    assert resp.status_code == 400
    assert "detail" in resp.json()


# --------------------------------------------------------------------
# Seed smoke (the WS-04 brief's "curl /users returns Alice + Bob" gate)
# --------------------------------------------------------------------


def test_seed_smoke_alice_bob_and_reciprocal_contacts(client: TestClient) -> None:
    """Single bundled assertion that encodes the WS-04 brief's
    acceptance gate: seed runs, curl returns Alice + Bob.
    """
    users_body = client.get("/users").json()
    assert {u["id"] for u in users_body} == {"alice", "bob"}

    alice_contacts = client.get("/users/alice/contacts").json()
    bob_contacts = client.get("/users/bob/contacts").json()

    assert len(alice_contacts) == 1 and alice_contacts[0]["peer_id"] == "bob"
    assert len(bob_contacts) == 1 and bob_contacts[0]["peer_id"] == "alice"


# --------------------------------------------------------------------
# Public surface — explicit module __all__ for anyone importing these
# directly (`test_oauth_flow.py` style re-export pattern).
# --------------------------------------------------------------------

__all__ = [
    "test_create_update_delete_contact_roundtrip",
    "test_delete_unknown_contact_returns_404",
    "test_get_call_by_id_returns_summary",
    "test_get_call_unknown_returns_404",
    "test_get_calls_for_user_empty_by_default",
    "test_get_calls_for_user_includes_seeded_row",
    "test_get_contacts_for_unknown_user_returns_404",
    "test_get_contacts_returns_reciprocal_seed",
    "test_get_tool_config_returns_six_seeded_rows",
    "test_get_user_by_id_returns_user",
    "test_get_user_unknown_returns_404",
    "test_get_users_returns_alice_and_bob",
    "test_oauth_callback_invalid_state_rejected",
    "test_oauth_callback_writes_refresh_token",
    "test_oauth_start_redirects_to_google",
    "test_oauth_start_unknown_user_returns_404",
    "test_post_contact_missing_peer_rejected",
    "test_post_contact_self_reference_rejected",
    "test_put_tool_config_mutates_one_row",
    "test_put_tool_config_unknown_user_returns_404",
    "test_seed_smoke_alice_bob_and_reciprocal_contacts",
]
