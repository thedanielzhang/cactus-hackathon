"""WS-13 merged-view endpoint — `GET /users/{user_id}/tools`.

Phase 1.2: real per-user merge.

  - Pulls registry rows from `cloud_server.tools.registry.TOOL_METADATA`
    (cloud tools, WS-11 + WS-12) plus the WS-10 local-tools mirror at
    `cloud_server.tools.local_registry.LOCAL_TOOL_METADATA` if present.
    The hardcoded six-tool default below is the fallback when neither
    registry has the canonical name, AND it pins the canonical six tool
    NAMES so a partial WS-10/11/12 landing can't drop a tool from the
    catalog.

  - When a per-app DB is wired (via `set_db_connection_factory`):
      * `GET /users/{user_id}/tools` 404s when `user_id` is not a row
        in `users` (test plan C5 / I4).
      * Reads `user_tool_configs WHERE user_id = ?` and overlays the
        `enabled` flag + `trigger_override` per `merge_tools` (U2, U3).

  - When no DB is wired (mocks-only fallback):
      * The endpoint serves the six-tool default with everything
        `enabled=true` and `description = default_description`.
      * No 404 path — every `user_id` sees the default list. This is
        what `cloud_server.catalog.register(app)` gives you out of the
        box; tests / `create_app` flip the DB factory on.

Response shape is pinned by workstreams.md §WS-13 and by
test-plan-design-ws-13.md §Mock contract:

    {
      "tools": [
        {
          "name": "check_local_inventory",
          "kind": "local" | "cloud",
          "description": str,
          "args_schema": {...JSON-Schema...},
          "enabled": bool
        },
        ...
      ]
    }

DEC-001 note:
  On the tool-catalog response, the local/cloud discriminator is
  `kind` (workstreams.md §WS-13). DEC-001 only renames the
  payload-level `tool_kind` on `ToolStagedPayload`; the catalog and
  registry stay on `kind`.
"""

from __future__ import annotations

import sqlite3
from typing import Any, Callable, Optional

from fastapi import APIRouter, FastAPI, HTTPException

from cloud_server.catalog.db import read_user_tool_configs, user_exists
from cloud_server.tools.catalog import merge_tools

# --------------------------------------------------------------------
# Hardcoded six-tool default set
#
# Pins the canonical name set + supplies default_description /
# args_schema for any tool the registries don't yet carry. Mirrors
# the Mock contract JSON in test-plan-design-ws-13.md so the wire
# response stays byte-aligned with the committed fixture.
# --------------------------------------------------------------------

_DEFAULT_TOOLS: list[dict[str, Any]] = [
    {
        "name": "check_local_inventory",
        "kind": "local",
        "default_description": (
            "Check on-device inventory JSON for the given item; return count."
        ),
        "args_schema": {
            "type": "object",
            "properties": {"item": {"type": "string"}},
            "required": ["item"],
        },
    },
    {
        "name": "update_local_todo",
        "kind": "local",
        "default_description": "Mark a local todo as done or pending.",
        "args_schema": {
            "type": "object",
            "properties": {
                "item": {"type": "string"},
                "status": {"type": "string", "enum": ["done", "pending"]},
            },
            "required": ["item", "status"],
        },
    },
    {
        "name": "log_purchase_to_sheet",
        "kind": "cloud",
        "default_description": (
            "Append a purchase row to the shared demo Google Sheet."
        ),
        "args_schema": {
            "type": "object",
            "properties": {
                "item": {"type": "string"},
                "qty": {"type": "number"},
                "unit_price": {"type": "number"},
            },
            "required": ["item", "qty", "unit_price"],
        },
    },
    {
        "name": "add_to_google_tasks",
        "kind": "cloud",
        "default_description": (
            "Create a Google Tasks entry on the user's default list."
        ),
        "args_schema": {
            "type": "object",
            "properties": {
                "title": {"type": "string"},
                "notes": {"type": "string"},
            },
            "required": ["title"],
        },
    },
    {
        "name": "create_google_calendar_event",
        "kind": "cloud",
        "default_description": (
            "Schedule a Google Calendar event on the user's primary calendar."
        ),
        "args_schema": {
            "type": "object",
            "properties": {
                "title": {"type": "string"},
                "start": {"type": "string", "format": "date-time"},
                "end": {"type": "string", "format": "date-time"},
                "attendees": {"type": "array", "items": {"type": "string"}},
            },
            "required": ["title", "start", "end"],
        },
    },
    {
        "name": "debug_oncall_issue",
        "kind": "cloud",
        "default_description": (
            "Run a multi-phase RCA draft via the cloud LLM-reasoning workflow."
        ),
        "args_schema": {
            "type": "object",
            "properties": {
                "error_text": {"type": "string"},
                "hypothesis": {"type": "string"},
            },
            "required": ["error_text"],
        },
    },
]


_PINNED_NAMES: tuple[str, ...] = tuple(t["name"] for t in _DEFAULT_TOOLS)


# --------------------------------------------------------------------
# Registry collection
#
# Best-effort overlay of WS-10/11/12 metadata on top of the pinned
# six. Any ImportError / AttributeError swallows silently — the
# hardcoded default for that tool stays. Rows whose name is outside
# the pinned six are ignored, so an experimental seventh tool from
# WS-11 / WS-12 doesn't leak into the response.
# --------------------------------------------------------------------


def _load_registry_rows() -> list[dict[str, Any]]:
    """Collect WS-10 / WS-11 / WS-12 registry rows. Best-effort.

    Returns the canonical six-tool default set as `registry_rows`,
    with `default_description` / `args_schema` / `kind` overlaid from
    on-disk registries when they're present. Order follows
    `_DEFAULT_TOOLS`.
    """
    overlay: dict[str, dict[str, Any]] = {}

    # WS-11 + WS-12 cloud registry.
    try:  # pragma: no cover - import guarded for partial-landing state
        from cloud_server.tools.registry import TOOL_METADATA as _cloud_meta

        for row in _cloud_meta:
            if isinstance(row, dict) and isinstance(row.get("name"), str):
                overlay[row["name"]] = row
    except (ImportError, AttributeError):
        pass

    # WS-10 local registry mirror (TS-canonical; Python mirror optional).
    try:  # pragma: no cover - import guarded for partial-landing state
        from cloud_server.tools.local_registry import (  # type: ignore[import-not-found]
            LOCAL_TOOL_METADATA as _local_meta,
        )

        for row in _local_meta:
            if isinstance(row, dict) and isinstance(row.get("name"), str):
                overlay[row["name"]] = row
    except (ImportError, AttributeError):
        pass

    rows: list[dict[str, Any]] = []
    for default in _DEFAULT_TOOLS:
        name = default["name"]
        ov = overlay.get(name, {})
        rows.append(
            {
                "name": name,
                "kind": ov.get("kind", default["kind"]),
                "default_description": ov.get(
                    "default_description", default["default_description"]
                ),
                "args_schema": ov.get("args_schema", default["args_schema"]),
            }
        )
    return rows


# --------------------------------------------------------------------
# Connection factory injection
#
# The router needs a sqlite3.Connection per request, but WS-13 doesn't
# own the connection-pool. Two paths:
#
#   1. `set_db_connection_factory(factory)` — call from `create_app`
#      with a callable returning an open Connection. The router uses
#      it for every request.
#   2. No factory set → mocks-only fallback: serve defaults, no 404.
#
# A factory (vs. a single shared connection) is the right shape so
# tests / production can decide per-request whether to spin up a new
# connection, share one across the request, or pool. WS-13 only cares
# that something hands it an open Connection.
# --------------------------------------------------------------------


_CONNECTION_FACTORY: Optional[Callable[[], sqlite3.Connection]] = None


def set_db_connection_factory(
    factory: Optional[Callable[[], sqlite3.Connection]],
) -> None:
    """Wire (or unwire) the per-request connection factory.

    Pass `None` to revert to mocks-only behaviour (default list, no
    404). `create_app` calls this with a factory wrapping the app's
    SQLite connection at startup.
    """
    global _CONNECTION_FACTORY
    _CONNECTION_FACTORY = factory


def _get_connection() -> Optional[sqlite3.Connection]:
    if _CONNECTION_FACTORY is None:
        return None
    return _CONNECTION_FACTORY()


# --------------------------------------------------------------------
# Router
# --------------------------------------------------------------------

router = APIRouter()


@router.get("/users/{user_id}/tools")
def get_user_tools(user_id: str) -> dict[str, list[dict[str, Any]]]:
    """Return the merged six-tool catalog for `user_id`.

    DB-backed path (when `set_db_connection_factory` has been called):
      - 404 if `user_id` is not in `users` (C5 / I4).
      - JOIN `user_tool_configs` and overlay `enabled` +
        `trigger_override` per `merge_tools`.

    Mocks-only fallback (no DB factory set):
      - Every `user_id` sees the default six-tool list, all enabled.
    """
    registry_rows = _load_registry_rows()

    conn = _get_connection()
    if conn is None:
        # Mocks-only path — preserves Phase 1.1 behaviour for
        # downstream consumers that mount the bare router without a DB.
        merged = merge_tools(registry_rows, [])
        return {"tools": merged}

    try:
        if not user_exists(conn, user_id):
            raise HTTPException(status_code=404, detail="user not found")
        config_rows = read_user_tool_configs(conn, user_id)
    finally:
        # The factory owns connection lifecycle. We don't `close()` here;
        # see `create_app` for the per-request connection pattern. If
        # the factory hands us a per-request connection, it MAY register
        # a teardown via FastAPI dependency-injection — out of scope for
        # this router.
        pass

    merged = merge_tools(registry_rows, config_rows)
    return {"tools": merged}


# --------------------------------------------------------------------
# Mount helper
# --------------------------------------------------------------------


def register(app: FastAPI) -> None:
    """Attach the WS-13 catalog router to `app`.

    Callers do `register(app)` rather than `app.include_router(router)`
    so future sibling routers can be added without breaking
    integration. `create_app` additionally calls
    `set_db_connection_factory(...)` to switch the router into the
    DB-backed path.
    """
    app.include_router(router)


__all__ = [
    "register",
    "router",
    "get_user_tools",
    "set_db_connection_factory",
    "_DEFAULT_TOOLS",
    "_load_registry_rows",
]
