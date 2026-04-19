"""WS-13 tool catalog package.

Owns `GET /users/{user_id}/tools`, the merged-view REST surface that
joins two tool-metadata registries (WS-10 on-device local tools,
WS-11 + WS-12 cloud tools) against WS-04's `user_tool_configs` table
and returns the per-user enabled + trigger-override overlay.

Two mounting modes:

  - **Bare router (default).** `register(app)` mounts the endpoint
    serving the hardcoded six-tool default list, all enabled, with
    `default_description` everywhere. Mocks-only fallback for
    downstream consumers that don't (yet) wire SQLite. No 404 path.

  - **DB-backed.** Call `set_db_connection_factory(factory)` with a
    callable returning an open `sqlite3.Connection` that knows about
    WS-04's `users` and `user_tool_configs` tables. The router then:
      * 404s when `user_id` is not in `users`.
      * Reads `user_tool_configs WHERE user_id = ?` and overlays
        `enabled` + `trigger_override` per `merge_tools`.

`cloud_server.app.create_app(...)` does both — mount + factory wiring
— and is the canonical entry point for tests + production.

Public entry point (bare router):

    from fastapi import FastAPI
    from cloud_server.catalog import register

    app = FastAPI()
    register(app)

Downstream consumers of `GET /users/{user_id}/tools`: WS-06
(agent-prompt builder), WS-14 (iOS Tools screen), WS-15 (desktop
Tools screen), WS-16 (dashboard tool-config page). All four import
the Zod-typed response shape from `packages/api-types/src/tools.ts`.
"""

from __future__ import annotations

from cloud_server.catalog.merged_view import (
    register,
    router,
    set_db_connection_factory,
)

__all__ = ["register", "router", "set_db_connection_factory"]
