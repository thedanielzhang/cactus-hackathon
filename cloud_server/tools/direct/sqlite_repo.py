"""SQLite-backed `UserGoogleTokensRepo` impl for WS-11.

The `user_google_tokens` table is owned by WS-04's `db/schema.sql`
(rows 84-100). WS-11 only reads/writes through this repo — no DDL
lives here.

Production uses this repo; tests use `InMemoryUserGoogleTokensRepo`
from `oauth.py` (no sqlite required for unit / OAuth-flow tests).

The integration test at
`cloud_server/tests/ws_11_integration_user_google_tokens.py` exercises
this repo against a real (tmp-file) SQLite. Construction takes either a
path (str) or a live `sqlite3.Connection`; the path form opens its own
connection per call (read-mostly; cheap on SQLite).
"""

from __future__ import annotations

import sqlite3
import time
from typing import Iterable

from .oauth import (
    StoredToken,
    UnknownUserError,
    UserGoogleTokensRepo,
)


def _now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


class SqliteUserGoogleTokensRepo(UserGoogleTokensRepo):
    """SQLite-backed repo against `cloud_server/db/schema.sql`'s
    `user_google_tokens` table.

    The table joins `users(id)` so a user that doesn't exist must be
    rejected before write — `known_user(user_id)` checks the `users`
    table directly.
    """

    def __init__(self, conn: sqlite3.Connection) -> None:
        self._conn = conn
        # Always enforce FK so the REFERENCES on user_google_tokens.user_id
        # actually fires.
        self._conn.execute("PRAGMA foreign_keys = ON")

    def upsert(
        self, user_id: str, refresh_token: str, scopes: tuple[str, ...]
    ) -> None:
        if not self.known_user(user_id):
            raise UnknownUserError(user_id)
        scope_str = " ".join(sorted(set(scopes)))
        self._conn.execute(
            """
            INSERT INTO user_google_tokens
                (user_id, refresh_token, scopes, updated_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET
                refresh_token = excluded.refresh_token,
                scopes = excluded.scopes,
                updated_at = excluded.updated_at
            """,
            (user_id, refresh_token, scope_str, _now_iso()),
        )
        self._conn.commit()

    def get(self, user_id: str) -> StoredToken | None:
        row = self._conn.execute(
            """
            SELECT user_id, refresh_token, scopes, updated_at
            FROM user_google_tokens
            WHERE user_id = ?
            """,
            (user_id,),
        ).fetchone()
        if row is None:
            return None
        return StoredToken(
            user_id=row[0],
            refresh_token=row[1],
            scopes=tuple(s for s in (row[2] or "").split(" ") if s),
            updated_at=row[3],
        )

    def known_user(self, user_id: str) -> bool:
        row = self._conn.execute(
            "SELECT 1 FROM users WHERE id = ? LIMIT 1", (user_id,)
        ).fetchone()
        return row is not None

    # Test helper (not part of the protocol; used by integration tests)
    def all_user_ids(self) -> Iterable[str]:
        return [r[0] for r in self._conn.execute(
            "SELECT user_id FROM user_google_tokens"
        ).fetchall()]


__all__ = ["SqliteUserGoogleTokensRepo"]
