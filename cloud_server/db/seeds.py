"""Demo-data seeds for WS-04.

Idempotent. Safe to call multiple times against the same `sqlite3.Connection`.
The function takes an existing connection so the caller controls
`schema.sql` application, transaction boundaries, and cleanup.

Scope:
  - `users` + `contacts` rows: Alice + Bob + reciprocal contact edges.
  - `user_tool_configs`: one row per (user, tool) for the six MVP tools
    so the dashboard tool-config screen and the agent-side merged-view
    endpoint (WS-13) have something real to read on day 1. All entries
    default to `enabled=1, trigger_override=NULL`.
  - No `calls` rows seeded — calls are created by the signaling /
    event log path, not by the REST seed.
  - No `user_google_tokens` rows — tokens arrive via the OAuth
    callback flow.

Usage sketch:

    import sqlite3
    from pathlib import Path
    from cloud_server.db.seeds import seed_demo_data

    conn = sqlite3.connect("users.db")
    conn.executescript(Path("cloud_server/db/schema.sql").read_text())
    seed_demo_data(conn)
    conn.commit()

Downstream consumers (WS-14/15/16) develop against the MSW handlers in
`packages/api-types/src/msw/handlers.ts`, whose fixtures mirror what
this seed produces.
"""

from __future__ import annotations

import sqlite3
from typing import Iterable

# --------------------------------------------------------------------
# Seed data constants. Mirrored in packages/api-types/fixtures/{users,
# contacts}.json + packages/api-types/src/msw/handlers.ts — keep in
# lockstep.
# --------------------------------------------------------------------

SEED_USERS: tuple[tuple[str, str], ...] = (
    ("daniel", "Daniel"),
    ("rhea", "Rhea"),
)

# Symmetric contact edges: Daniel <-> Rhea, so both screens show each other.
SEED_CONTACTS: tuple[tuple[str, str, str, str], ...] = (
    # (id, owner_id, peer_id, display_name)
    ("c1", "daniel", "rhea", "Rhea"),
    ("c2", "rhea", "daniel", "Daniel"),
)

# The six MVP tools (two on-device from WS-10, four cloud from WS-11
# + WS-12). `seed_demo_data` writes one `user_tool_configs` row per
# (user, tool) on first boot so the WS-19 dashboard tool-config screen
# and the WS-13 merged-view endpoint never face an empty table. The
# canonical names match `cloud_server/tools/registry.py` (WS-13) and
# the agent-tick prompt builder (WS-06).
SEED_TOOL_NAMES: tuple[str, ...] = (
    "add_to_google_tasks",
    "check_local_inventory",
    "create_google_calendar_event",
    "debug_oncall_issue",
    "log_purchase_to_sheet",
    "update_local_todo",
)


# --------------------------------------------------------------------
# Public API
# --------------------------------------------------------------------


def seed_demo_data(conn: sqlite3.Connection) -> None:
    """Idempotently seed Alice + Bob, reciprocal contacts, and a default
    tool-config row per (user, tool) for the six MVP tools.

    Safe to call more than once per connection — uses `INSERT OR IGNORE`
    throughout, so primary-key and uniqueness conflicts silently no-op.
    Does NOT `commit`; caller owns the transaction boundary.
    """
    _seed_users(conn, SEED_USERS)
    _seed_contacts(conn, SEED_CONTACTS)
    _seed_tool_configs(conn, SEED_USERS, SEED_TOOL_NAMES)


# --------------------------------------------------------------------
# Internal helpers
# --------------------------------------------------------------------


def _seed_users(
    conn: sqlite3.Connection, rows: Iterable[tuple[str, str]]
) -> None:
    conn.executemany(
        "INSERT OR IGNORE INTO users (id, display_name) VALUES (?, ?)",
        list(rows),
    )


def _seed_contacts(
    conn: sqlite3.Connection, rows: Iterable[tuple[str, str, str, str]]
) -> None:
    conn.executemany(
        (
            "INSERT OR IGNORE INTO contacts "
            "(id, owner_id, peer_id, display_name) VALUES (?, ?, ?, ?)"
        ),
        list(rows),
    )


def _seed_tool_configs(
    conn: sqlite3.Connection,
    users: Iterable[tuple[str, str]],
    tool_names: Iterable[str],
) -> None:
    """One `enabled=1, trigger_override=NULL` row per (user, tool).

    `INSERT OR IGNORE` honours the `(user_id, tool_name)` PK so a user's
    later customisations are never clobbered by re-seeding.
    """
    rows: list[tuple[str, str]] = [
        (uid, tool_name)
        for uid, _display in users
        for tool_name in tool_names
    ]
    conn.executemany(
        (
            "INSERT OR IGNORE INTO user_tool_configs "
            "(user_id, tool_name, enabled, trigger_override) "
            "VALUES (?, ?, 1, NULL)"
        ),
        rows,
    )


__all__ = [
    "SEED_CONTACTS",
    "SEED_TOOL_NAMES",
    "SEED_USERS",
    "seed_demo_data",
]
