"""SQL query helpers for the WS-04 dashboard REST endpoints.

Thin functions that build + execute the parameterised SQL the FastAPI
router needs. Kept separate from `cloud_server.rest.routes` so:

  - the SQL is testable without spinning up FastAPI;
  - the router stays readable as plain control flow over typed records;
  - any future caller (CLI, projection back-fill) can reuse the same
    queries.

Everything is parameterised — no string interpolation of user input
into SQL. Tests check this explicitly via a regex on `?`-count vs.
positional-arg count (test-plan-design-ws-04.md U-2).

Return type policy:
  - `select_*` helpers return `list[sqlite3.Row]` (or `Row | None` for
    single-row reads). The router maps rows into Pydantic DTOs at the
    boundary — query helpers don't touch Pydantic.
  - `insert_*` / `update_*` / `delete_*` return either the new/updated
    row, the affected `rowcount`, or `None`, depending on what the
    router needs.

A couple of design choices worth flagging up-front:

1. Contact IDs are minted server-side via `uuid4().hex[:12]` (12-char
   slug, plenty of entropy at hackathon scale; matches WS-00's
   `staging_id` length so the dashboard's table columns line up
   visually). The minted id flows back in the response body.

2. `user_tool_configs.upsert` uses SQLite's `INSERT ... ON CONFLICT
   (user_id, tool_name) DO UPDATE` — one round trip per row, no
   read-then-write race.

3. `select_calls_for_user` joins on `caller_id = ? OR callee_id = ?`,
   so Alice sees calls she received as well as calls she placed.
   `ORDER BY started_at DESC` gives the dashboard list view its
   newest-first ordering for free.
"""

from __future__ import annotations

import sqlite3
import uuid


# --------------------------------------------------------------------
# Users
# --------------------------------------------------------------------


def select_users(conn: sqlite3.Connection) -> list[sqlite3.Row]:
    """All users, ordered by `id` for deterministic output."""
    return list(
        conn.execute("SELECT id, display_name FROM users ORDER BY id")
    )


def select_user(conn: sqlite3.Connection, user_id: str) -> sqlite3.Row | None:
    """One user by id, or None when missing."""
    cur = conn.execute(
        "SELECT id, display_name FROM users WHERE id = ?", (user_id,)
    )
    return cur.fetchone()


def user_exists(conn: sqlite3.Connection, user_id: str) -> bool:
    """Cheap existence check — used by foreign-keyed routes (contacts,
    calls, tool-config) that 404 when the parent user is missing."""
    cur = conn.execute("SELECT 1 FROM users WHERE id = ?", (user_id,))
    return cur.fetchone() is not None


# --------------------------------------------------------------------
# Contacts
# --------------------------------------------------------------------


def select_contacts_for_user(
    conn: sqlite3.Connection, owner_id: str
) -> list[sqlite3.Row]:
    """All contact rows owned by `owner_id`, ordered by `display_name`.

    Empty list if the user has no contacts (or doesn't exist —
    existence-check belongs in the router).
    """
    return list(
        conn.execute(
            (
                "SELECT id, owner_id, peer_id, display_name FROM contacts "
                "WHERE owner_id = ? ORDER BY display_name"
            ),
            (owner_id,),
        )
    )


def select_contact(
    conn: sqlite3.Connection, contact_id: str
) -> sqlite3.Row | None:
    cur = conn.execute(
        "SELECT id, owner_id, peer_id, display_name FROM contacts WHERE id = ?",
        (contact_id,),
    )
    return cur.fetchone()


def insert_contact(
    conn: sqlite3.Connection,
    *,
    owner_id: str,
    peer_id: str,
    display_name: str,
    contact_id: str | None = None,
) -> sqlite3.Row:
    """Create a contact row and return its full record.

    `contact_id` is optional — when omitted, we mint a 12-char uuid4
    slug. Tests pass an explicit id so they can assert against fixtures;
    real callers let us mint.
    """
    cid = contact_id or uuid.uuid4().hex[:12]
    conn.execute(
        (
            "INSERT INTO contacts (id, owner_id, peer_id, display_name) "
            "VALUES (?, ?, ?, ?)"
        ),
        (cid, owner_id, peer_id, display_name),
    )
    row = select_contact(conn, cid)
    assert row is not None  # we just inserted it
    return row


def update_contact(
    conn: sqlite3.Connection,
    *,
    contact_id: str,
    display_name: str,
) -> sqlite3.Row | None:
    """Patch the `display_name` of an existing contact. Returns the
    updated row or None if the contact didn't exist."""
    cur = conn.execute(
        "UPDATE contacts SET display_name = ? WHERE id = ?",
        (display_name, contact_id),
    )
    if cur.rowcount == 0:
        return None
    return select_contact(conn, contact_id)


def delete_contact(
    conn: sqlite3.Connection, *, contact_id: str
) -> int:
    """Delete by id. Returns affected rowcount (0 = not found)."""
    cur = conn.execute("DELETE FROM contacts WHERE id = ?", (contact_id,))
    return cur.rowcount


# --------------------------------------------------------------------
# Tool configs
# --------------------------------------------------------------------


def select_tool_config(
    conn: sqlite3.Connection, user_id: str
) -> list[sqlite3.Row]:
    """All tool-config rows for a user, ordered by `tool_name`."""
    return list(
        conn.execute(
            (
                "SELECT user_id, tool_name, enabled, trigger_override "
                "FROM user_tool_configs WHERE user_id = ? "
                "ORDER BY tool_name"
            ),
            (user_id,),
        )
    )


def upsert_tool_config(
    conn: sqlite3.Connection,
    *,
    user_id: str,
    tool_name: str,
    enabled: bool,
    trigger_override: str | None,
) -> sqlite3.Row:
    """Create-or-update a single tool-config row, return the persisted row.

    Empty-string trigger_override normalises to NULL — the
    `cloud_server.db.schemas.UserToolConfigUpdate` Pydantic model
    accepts both shapes, but we only store NULL on disk so list views
    don't render an empty bubble.
    """
    if trigger_override == "":
        trigger_override = None
    conn.execute(
        (
            "INSERT INTO user_tool_configs "
            "(user_id, tool_name, enabled, trigger_override) "
            "VALUES (?, ?, ?, ?) "
            "ON CONFLICT(user_id, tool_name) DO UPDATE SET "
            "enabled = excluded.enabled, "
            "trigger_override = excluded.trigger_override, "
            "updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')"
        ),
        (user_id, tool_name, 1 if enabled else 0, trigger_override),
    )
    cur = conn.execute(
        (
            "SELECT user_id, tool_name, enabled, trigger_override "
            "FROM user_tool_configs WHERE user_id = ? AND tool_name = ?"
        ),
        (user_id, tool_name),
    )
    row = cur.fetchone()
    assert row is not None  # we just upserted it
    return row


# --------------------------------------------------------------------
# Calls
# --------------------------------------------------------------------


def select_calls_for_user(
    conn: sqlite3.Connection, user_id: str
) -> list[sqlite3.Row]:
    """Calls where `user_id` is either the caller or the callee, newest first."""
    return list(
        conn.execute(
            (
                "SELECT id, caller_id, callee_id, started_at, ended_at, status "
                "FROM calls WHERE caller_id = ? OR callee_id = ? "
                "ORDER BY started_at DESC"
            ),
            (user_id, user_id),
        )
    )


def select_call(
    conn: sqlite3.Connection, call_id: str
) -> sqlite3.Row | None:
    cur = conn.execute(
        (
            "SELECT id, caller_id, callee_id, started_at, ended_at, status "
            "FROM calls WHERE id = ?"
        ),
        (call_id,),
    )
    return cur.fetchone()


def insert_call(
    conn: sqlite3.Connection,
    *,
    call_id: str,
    caller_id: str,
    callee_id: str,
    started_at: str,
    ended_at: str | None,
    status: str,
) -> sqlite3.Row:
    """Insert a call row. Used by tests and the future signaling-side
    bookkeeping path; the REST layer itself doesn't expose a `POST /calls`
    endpoint at this stage.

    `started_at` / `ended_at` are ISO-8601 strings (UTC, suffix `Z`).
    """
    conn.execute(
        (
            "INSERT INTO calls (id, caller_id, callee_id, started_at, ended_at, status) "
            "VALUES (?, ?, ?, ?, ?, ?)"
        ),
        (call_id, caller_id, callee_id, started_at, ended_at, status),
    )
    row = select_call(conn, call_id)
    assert row is not None
    return row


# --------------------------------------------------------------------
# OAuth tokens (shared with WS-11)
# --------------------------------------------------------------------


def upsert_google_token(
    conn: sqlite3.Connection,
    *,
    user_id: str,
    refresh_token: str,
    access_token: str | None,
    expires_at: str | None,
    scopes: str,
) -> None:
    """Create-or-replace the user_google_tokens row for `user_id`.

    `scopes` is a space-separated string mirroring Google's serialisation.
    Refresh-token rotation rules: Google may or may not return a new
    refresh_token in subsequent flows; if the caller passes a non-empty
    refresh_token we always overwrite — re-consent is the canonical
    way to force a new one.
    """
    conn.execute(
        (
            "INSERT INTO user_google_tokens "
            "(user_id, refresh_token, access_token, expires_at, scopes) "
            "VALUES (?, ?, ?, ?, ?) "
            "ON CONFLICT(user_id) DO UPDATE SET "
            "refresh_token = excluded.refresh_token, "
            "access_token = excluded.access_token, "
            "expires_at = excluded.expires_at, "
            "scopes = excluded.scopes, "
            "updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')"
        ),
        (user_id, refresh_token, access_token, expires_at, scopes),
    )


def select_google_token(
    conn: sqlite3.Connection, user_id: str
) -> sqlite3.Row | None:
    cur = conn.execute(
        (
            "SELECT user_id, refresh_token, access_token, expires_at, scopes "
            "FROM user_google_tokens WHERE user_id = ?"
        ),
        (user_id,),
    )
    return cur.fetchone()


__all__ = [
    "delete_contact",
    "insert_call",
    "insert_contact",
    "select_call",
    "select_calls_for_user",
    "select_contact",
    "select_contacts_for_user",
    "select_google_token",
    "select_tool_config",
    "select_user",
    "select_users",
    "update_contact",
    "upsert_google_token",
    "upsert_tool_config",
    "user_exists",
]
