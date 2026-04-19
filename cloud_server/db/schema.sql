-- WS-04 canonical SQLite schema for the dashboard REST backend.
--
-- Single source of truth. `cloud_server/db/queries.py` (future WS-04
-- module) and every downstream workstream that reads these tables
-- (WS-11 `user_google_tokens`, WS-13 `user_tool_configs`, WS-16
-- `calls`, plus the shared `users`/`contacts`) must import this file
-- verbatim — no inline `CREATE TABLE` literals elsewhere in the repo.
--
-- Scope (mocks-only phase, WS-04):
--   - DDL only. No rows. No triggers. No views.
--   - Not applied at runtime yet. `cloud_server.app.create_app` will
--     wire `sqlite3.connect(...).executescript(open(schema.sql).read())`
--     in a follow-up PR alongside the FastAPI router.
--   - `PRAGMA foreign_keys = ON` is caller-asserted, not encoded here
--     (SQLite quirk: the pragma is per-connection).
--
-- Versioning: if a column rename or type change lands, bump the
-- `schema_version` comment marker below AND update the sha256 snapshot
-- at `cloud_server/tests/snapshots/schema.sha256` (see test-plan-
-- design-ws-04.md §RH-2). Downstream contract tests hash this file.
--
-- schema_version: 1

-- --------------------------------------------------------------------
-- users
-- Two seeded rows (Alice, Bob) ship via cloud_server/db/seeds.py.
-- --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
    id             TEXT PRIMARY KEY NOT NULL,
    display_name   TEXT NOT NULL,
    created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- --------------------------------------------------------------------
-- contacts
-- One row per directed (owner -> peer) edge. Alice->Bob and Bob->Alice
-- are two distinct rows; seeds.py creates both so the CP1 demo is
-- symmetric.
-- --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS contacts (
    id             TEXT PRIMARY KEY NOT NULL,
    owner_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    peer_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    display_name   TEXT NOT NULL,
    created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (owner_id, peer_id),
    CHECK (owner_id <> peer_id)
);

CREATE INDEX IF NOT EXISTS ix_contacts_owner ON contacts(owner_id);

-- --------------------------------------------------------------------
-- user_tool_configs
-- Per-user override of the tool registry's default trigger + enabled
-- flag. Merged view (WS-13) joins this with the static registry.
-- --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS user_tool_configs (
    user_id            TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    tool_name          TEXT NOT NULL,
    enabled            INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    trigger_override   TEXT,
    updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    PRIMARY KEY (user_id, tool_name)
);

-- --------------------------------------------------------------------
-- calls
-- Summary row per call. The authoritative event history lives in the
-- WS-01 event log; this table carries only list-view columns.
-- --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS calls (
    id             TEXT PRIMARY KEY NOT NULL,
    caller_id      TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    callee_id      TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    started_at     TEXT NOT NULL,
    ended_at       TEXT,
    status         TEXT NOT NULL
                    CHECK (status IN ('ringing', 'connected', 'ended', 'failed'))
);

CREATE INDEX IF NOT EXISTS ix_calls_caller ON calls(caller_id, started_at DESC);
CREATE INDEX IF NOT EXISTS ix_calls_callee ON calls(callee_id, started_at DESC);

-- --------------------------------------------------------------------
-- user_google_tokens (shared dependency for WS-11)
-- Written by `/oauth/google/callback`; read by WS-11 direct-API tool
-- handlers (`cloud_server.tools.direct.oauth.get_credentials_for`).
--
-- `scopes` is a space-separated string mirroring Google's own
-- serialization (`https://www.googleapis.com/auth/tasks
-- https://www.googleapis.com/auth/calendar.events`).
-- --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS user_google_tokens (
    user_id         TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    refresh_token   TEXT NOT NULL,
    access_token    TEXT,
    expires_at      TEXT,
    scopes          TEXT NOT NULL DEFAULT '',
    updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
