"""SQLite read helpers for the WS-13 merged-view endpoint.

WS-04 owns the schema; WS-13 only READS from it. Two helpers:

  - `user_exists(conn, user_id)` — `SELECT 1 FROM users WHERE id = ?`.
    Drives the 404 path on `GET /users/{user_id}/tools` (test-plan
    C5 / I4).

  - `read_user_tool_configs(conn, user_id)` — list of dicts shaped
    `{tool_name, enabled, trigger_override}`, one per row, used as
    the `config_rows` argument to `merge_tools`.

Connection management:
  Helpers take an open `sqlite3.Connection`. The router resolves the
  connection from a FastAPI dependency (`get_db_conn`) so tests can
  inject an in-memory connection without monkey-patching module
  globals.

Robustness:
  Both helpers return defensively when the WS-04 schema isn't applied
  yet (tables absent → empty list / "user not found"). This keeps the
  WS-13 router from crashing on a fresh app where WS-04 is still
  mocks-only.
"""

from __future__ import annotations

import sqlite3
from typing import Any


def user_exists(conn: sqlite3.Connection, user_id: str) -> bool:
    """True iff `user_id` is a row in `users`. False otherwise.

    Tolerates a missing `users` table (returns False) so a stripped-
    down test app that mounts the WS-13 router without applying
    `schema.sql` doesn't 500. The acceptance tests apply the schema
    so this fallback never fires in the green path.
    """
    try:
        cur = conn.execute(
            "SELECT 1 FROM users WHERE id = ? LIMIT 1", (user_id,)
        )
    except sqlite3.OperationalError:
        return False
    row = cur.fetchone()
    return row is not None


def read_user_tool_configs(
    conn: sqlite3.Connection, user_id: str
) -> list[dict[str, Any]]:
    """Return every `user_tool_configs` row for `user_id`.

    Each row is shaped `{tool_name, enabled, trigger_override}` — the
    exact dict shape `merge_tools` expects. `enabled` is normalised
    to Python `bool` (SQLite stores 0/1 INTEGER).

    Returns an empty list when the table is absent or there are no
    rows for `user_id`.
    """
    try:
        cur = conn.execute(
            "SELECT tool_name, enabled, trigger_override "
            "FROM user_tool_configs WHERE user_id = ?",
            (user_id,),
        )
    except sqlite3.OperationalError:
        return []

    out: list[dict[str, Any]] = []
    for row in cur.fetchall():
        # Support both Row factory (dict-like) and tuple defaults.
        if isinstance(row, sqlite3.Row):
            tool_name = row["tool_name"]
            enabled_raw = row["enabled"]
            trigger_override = row["trigger_override"]
        else:
            tool_name, enabled_raw, trigger_override = row
        out.append(
            {
                "tool_name": tool_name,
                "enabled": bool(enabled_raw),
                "trigger_override": trigger_override,
            }
        )
    return out


__all__ = ["read_user_tool_configs", "user_exists"]
