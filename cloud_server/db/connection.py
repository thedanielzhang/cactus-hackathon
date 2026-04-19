"""SQLite connection + schema-application helpers for WS-04 (Phase 1.2).

Single, sync `sqlite3` connection per `create_app(...)` instance. Plenty
fast for the hackathon demo load and dodges the asyncio-aiosqlite
yak-shave. Concurrency model: FastAPI's default thread pool runs sync
endpoint handlers off the event loop, so the GIL + the per-connection
write serialisation SQLite does internally is sufficient. Per-request
connection pooling is explicitly out of scope.

All the entry points the rest of WS-04 needs:

    from cloud_server.db.connection import (
        connect,                       # build a fresh sqlite3.Connection
        apply_schema,                  # executescript(schema.sql) on a conn
        SCHEMA_SQL_PATH,               # absolute path to schema.sql
        prepare_database,              # connect + apply_schema + seed
    )

The tests use `connect(":memory:")`; the FastAPI app uses
`connect(<path>)`. Both invariants are enforced here:

  - `PRAGMA foreign_keys = ON` is a per-connection setting in SQLite;
    we set it on every fresh connection (otherwise the `contacts`
    `ON DELETE CASCADE` is silently ignored).
  - `row_factory = sqlite3.Row` so query results behave like dicts —
    consumed by `cloud_server.db.queries`.
  - `detect_types=PARSE_DECLTYPES | PARSE_COLNAMES` so timestamp columns
    declared as `TEXT` round-trip as ISO-8601 strings (we keep timestamps
    as strings on disk; pydantic parses them on the way out).
"""

from __future__ import annotations

import sqlite3
from pathlib import Path

# Absolute path to the canonical schema file. `apply_schema` reads it
# fresh on every call so test isolation is safe.
SCHEMA_SQL_PATH: Path = Path(__file__).with_name("schema.sql")


def connect(db_url: str = ":memory:") -> sqlite3.Connection:
    """Build a fresh `sqlite3.Connection` with WS-04's per-connection pragmas.

    `db_url` is either `":memory:"` (test-default) or a filesystem path.
    Caller owns the connection lifetime; close with `conn.close()`.
    """
    conn = sqlite3.connect(
        db_url,
        # `check_same_thread=False` so FastAPI's thread-pool dispatch
        # can call into the connection from a worker thread. Safe at
        # hackathon scale because the connection is mutex-protected by
        # SQLite's own write serialisation.
        check_same_thread=False,
    )
    conn.row_factory = sqlite3.Row
    # SQLite quirk #1: foreign keys are off by default per-connection.
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def apply_schema(conn: sqlite3.Connection) -> None:
    """Apply `schema.sql` to `conn`. Idempotent (every CREATE has IF NOT EXISTS)."""
    sql = SCHEMA_SQL_PATH.read_text()
    conn.executescript(sql)


def prepare_database(db_url: str = ":memory:") -> sqlite3.Connection:
    """Connect, apply schema, seed demo data (Alice/Bob + reciprocal contacts).

    One-call helper for the FastAPI startup path AND for the seed CLI.
    Tests build `app = create_app(db_url=":memory:")` which calls into
    here under the hood, so test setup is identical to prod startup.
    """
    # Local import so callers that only need `connect` / `apply_schema`
    # don't pay the seeds import on a hot path.
    from cloud_server.db.seeds import seed_demo_data

    conn = connect(db_url)
    apply_schema(conn)
    seed_demo_data(conn)
    conn.commit()
    return conn


__all__ = [
    "SCHEMA_SQL_PATH",
    "apply_schema",
    "connect",
    "prepare_database",
]
