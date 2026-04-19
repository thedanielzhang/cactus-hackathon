"""WS-11 direct-API tool: `add_to_google_tasks`.

Args + pure mapper + async handler. Uses the per-user refresh token
stored in `user_google_tokens` via `oauth.mint_google_access_token`.

Endpoint:
  POST https://tasks.googleapis.com/tasks/v1/lists/@default/tasks
  Body: {"title": str, "notes"?: str}

Response (Tasks `tasks.insert`, per
`https://developers.google.com/tasks/reference/rest/v1/tasks/insert#response-body`):
    {
      "kind": "tasks#task",
      "id": "...",
      "title": "...",
      "selfLink": "...",
      "updated": "RFC3339",
      "status": "needsAction",
      ...
    }
"""

from __future__ import annotations

import logging
from typing import Any

import requests
from pydantic import BaseModel, ConfigDict, Field

from cloud_server.events.schemas import ToolResultPayload
from cloud_server.tools import registry

from . import oauth

logger = logging.getLogger(__name__)


_TASKS_URL = "https://tasks.googleapis.com/tasks/v1/lists/@default/tasks"
_REQUEST_TIMEOUT_SECONDS = 10.0


class AddToGoogleTasksArgs(BaseModel):
    """Args for `add_to_google_tasks`."""

    model_config = ConfigDict(extra="forbid")

    title: str = Field(min_length=1)
    notes: str | None = None


def map_tasks_insert(
    resp: dict[str, Any],
    args: AddToGoogleTasksArgs,
    *,
    staging_id: str,
) -> ToolResultPayload:
    """Map a `tasks.insert` response → `ToolResultPayload`. Pure."""
    task_id = resp.get("id")
    title = resp.get("title", args.title)
    if not task_id:
        return ToolResultPayload(
            staging_id=staging_id,
            status="error",
            result={"raw": resp},
            summary="tasks insert returned no task id",
        )
    return ToolResultPayload(
        staging_id=staging_id,
        status="ok",
        result={
            "task_id": task_id,
            "title": title,
            "self_link": resp.get("selfLink"),
            "updated": resp.get("updated"),
        },
        summary=f"Added task {title!r} to Google Tasks",
    )


# ---------------------------------------------------------------------
# HTTP (injectable)
# ---------------------------------------------------------------------

_HTTP: requests.Session = requests.Session()


def get_http() -> requests.Session:
    return _HTTP


def set_http(session: requests.Session) -> None:
    """Test hook."""
    global _HTTP
    _HTTP = session


def _insert_task(
    title: str,
    notes: str | None,
    access_token: str,
    *,
    http: requests.Session | None = None,
) -> dict[str, Any]:
    http = http or get_http()
    body: dict[str, Any] = {"title": title}
    if notes:
        body["notes"] = notes
    resp = http.post(
        _TASKS_URL,
        json=body,
        headers={"Authorization": f"Bearer {access_token}"},
        timeout=_REQUEST_TIMEOUT_SECONDS,
    )
    resp.raise_for_status()
    return resp.json()


# ---------------------------------------------------------------------
# Handler
# ---------------------------------------------------------------------


async def handle(
    *,
    tool_name: str,
    call_id: str,
    user_id: str,
    args: dict[str, Any],
    conversation_context: dict[str, Any] | None,
) -> ToolResultPayload:
    staging_id = _staging_id_from_args(call_id, user_id, args)
    try:
        parsed = AddToGoogleTasksArgs.model_validate(args)
    except Exception as exc:
        return ToolResultPayload(
            staging_id=staging_id,
            status="error",
            result={"validation_error": str(exc)},
            summary=f"invalid args for {tool_name}",
        )
    try:
        token = oauth.mint_google_access_token(user_id)
    except oauth.ReauthRequired as exc:
        return ToolResultPayload(
            staging_id=staging_id,
            status="error",
            result={"reauth": True, "user_id": user_id, "detail": exc.detail},
            summary=f"google consent required for user {user_id}",
        )
    except oauth.OAuthExchangeError as exc:
        return ToolResultPayload(
            staging_id=staging_id,
            status="error",
            result={"detail": str(exc)[:200]},
            summary="google auth failed (refresh)",
        )
    try:
        resp = _insert_task(parsed.title, parsed.notes, token)
    except requests.HTTPError as exc:
        status = exc.response.status_code if exc.response is not None else "?"
        return ToolResultPayload(
            staging_id=staging_id,
            status="error",
            result={"http_status": status, "detail": str(exc)[:200]},
            summary=f"tasks insert failed (HTTP {status})",
        )
    except requests.RequestException as exc:
        return ToolResultPayload(
            staging_id=staging_id,
            status="error",
            result={"detail": str(exc)[:200]},
            summary="tasks insert failed (network)",
        )
    return map_tasks_insert(resp, parsed, staging_id=staging_id)


def _staging_id_from_args(
    call_id: str, user_id: str, args: dict[str, Any]
) -> str:
    import hashlib
    import json as _json

    blob = _json.dumps(
        {"c": call_id, "u": user_id, "a": args},
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    ).encode("utf-8")
    return hashlib.sha256(blob).hexdigest()[:12]


def register() -> None:
    if registry.get_handler("add_to_google_tasks") is not None:
        return
    registry.register_handler("add_to_google_tasks", handle)


__all__ = [
    "AddToGoogleTasksArgs",
    "get_http",
    "handle",
    "map_tasks_insert",
    "register",
    "set_http",
]
