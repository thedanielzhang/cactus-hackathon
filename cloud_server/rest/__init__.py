"""WS-04 dashboard REST backend.

Public entry point:

    from cloud_server.rest import register
    from cloud_server.app import create_app

    app = create_app(db_url="users.db")  # `register(app)` runs inside

`register(app)` (re-exported from `cloud_server.rest.routes`) attaches
the persistence-backed REST router. The `cloud_server.rest.stub` module
remains importable for the few tests/dev tools that historically read
from `SEED_USERS`/`SEED_CONTACTS` directly without spinning up SQLite,
but it is no longer the wiring `register` mounts.

Endpoint list (Phase 1.2 impl):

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

The `GET /users/:id/tools` merged-view endpoint (catalog + per-user
config) is owned by WS-13 and lives in `cloud_server.catalog`; it is
NOT mounted by this `register`.
"""

from __future__ import annotations

from cloud_server.rest.routes import register, router

__all__ = ["register", "router"]
