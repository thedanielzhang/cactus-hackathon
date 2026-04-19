"""WS-11 direct-API tool: `create_google_calendar_event`.

Args + pure mapper + async handler. Uses the per-user refresh token
stored in `user_google_tokens` via `oauth.mint_google_access_token`.

Endpoint:
  POST https://www.googleapis.com/calendar/v3/calendars/primary/events
  Body:
    {
      "summary": title,
      "start": {"dateTime": <RFC3339>, "timeZone": "..."},
      "end":   {"dateTime": <RFC3339>, "timeZone": "..."},
      "attendees"?: [{"email": ...}, ...]
    }

Response (Calendar `events.insert`, per
`https://developers.google.com/workspace/calendar/api/v3/reference/events/insert#response`):
    {
      "id": "...",
      "htmlLink": "https://calendar.google.com/event?eid=...",
      "summary": "...",
      "start": {...},
      "end": {...},
      "attendees": [...],
      ...
    }
"""

from __future__ import annotations

import logging
import os
import re
from datetime import datetime
from typing import Any

import requests
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from cloud_server.events.schemas import ToolResultPayload
from cloud_server.tools import registry

from . import oauth

logger = logging.getLogger(__name__)


_CAL_URL = "https://www.googleapis.com/calendar/v3/calendars/primary/events"
_DEFAULT_TIMEZONE = os.getenv("GOOGLE_CALENDAR_TIMEZONE", "America/Los_Angeles")
_REQUEST_TIMEOUT_SECONDS = 10.0

# Loose RFC-3339 — datetime.fromisoformat handles the strict cases; we
# just need to reject obviously-bad strings ahead of Google's own
# 400 response. Allows trailing `Z` per RFC; Python <3.11 needed `+00:00`.
_RFC3339_RE = re.compile(
    r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$"
)
# Email regex matches Pydantic's EmailStr semantics minus the dnspython
# dep. Sufficient for `attendees: list[str]` validation.
_EMAIL_RE = re.compile(r"^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$")


class CreateGoogleCalendarEventArgs(BaseModel):
    """Args for `create_google_calendar_event`."""

    model_config = ConfigDict(extra="forbid")

    title: str = Field(min_length=1)
    start: str  # RFC3339 (validated below)
    end: str  # RFC3339 (validated below)
    attendees: list[str] | None = None

    @field_validator("start", "end")
    @classmethod
    def _check_rfc3339(cls, v: str) -> str:
        if not _RFC3339_RE.match(v):
            raise ValueError(
                "must be RFC-3339 (e.g. 2026-04-19T10:30:00-07:00)"
            )
        # Sanity-parse with stdlib; fromisoformat in 3.11+ understands `Z`.
        try:
            datetime.fromisoformat(v.replace("Z", "+00:00"))
        except ValueError as exc:
            raise ValueError(f"unparseable RFC-3339: {exc}") from exc
        return v

    @field_validator("attendees")
    @classmethod
    def _check_emails(cls, v: list[str] | None) -> list[str] | None:
        if v is None:
            return v
        for email in v:
            if not _EMAIL_RE.match(email):
                raise ValueError(f"invalid email: {email!r}")
        return v

    @model_validator(mode="after")
    def _check_end_after_start(self) -> "CreateGoogleCalendarEventArgs":
        s = datetime.fromisoformat(self.start.replace("Z", "+00:00"))
        e = datetime.fromisoformat(self.end.replace("Z", "+00:00"))
        if e <= s:
            raise ValueError("end must be strictly after start")
        return self


def map_calendar_insert(
    resp: dict[str, Any],
    args: CreateGoogleCalendarEventArgs,
    *,
    staging_id: str,
) -> ToolResultPayload:
    """Map `events.insert` response → `ToolResultPayload`. Pure."""
    event_id = resp.get("id")
    if not event_id:
        return ToolResultPayload(
            staging_id=staging_id,
            status="error",
            result={"raw": resp},
            summary="calendar insert returned no event id",
        )
    html_link = resp.get("htmlLink")
    attendees = args.attendees or []
    if attendees:
        summary = (
            f"Created calendar event {args.title!r} with "
            f"{len(attendees)} attendee(s): {', '.join(attendees)}"
        )
    else:
        summary = f"Created calendar event {args.title!r}"
    return ToolResultPayload(
        staging_id=staging_id,
        status="ok",
        result={
            "event_id": event_id,
            "html_link": html_link,
            "summary": resp.get("summary"),
            "start": resp.get("start"),
            "end": resp.get("end"),
        },
        summary=summary,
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


def _insert_event(
    title: str,
    start: str,
    end: str,
    attendees: list[str] | None,
    access_token: str,
    *,
    http: requests.Session | None = None,
) -> dict[str, Any]:
    http = http or get_http()
    body: dict[str, Any] = {
        "summary": title,
        "start": {"dateTime": start, "timeZone": _DEFAULT_TIMEZONE},
        "end": {"dateTime": end, "timeZone": _DEFAULT_TIMEZONE},
    }
    if attendees:
        body["attendees"] = [{"email": e} for e in attendees]
    resp = http.post(
        _CAL_URL,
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
        parsed = CreateGoogleCalendarEventArgs.model_validate(args)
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
        resp = _insert_event(
            parsed.title, parsed.start, parsed.end, parsed.attendees, token
        )
    except requests.HTTPError as exc:
        status = exc.response.status_code if exc.response is not None else "?"
        return ToolResultPayload(
            staging_id=staging_id,
            status="error",
            result={"http_status": status, "detail": str(exc)[:200]},
            summary=f"calendar insert failed (HTTP {status})",
        )
    except requests.RequestException as exc:
        return ToolResultPayload(
            staging_id=staging_id,
            status="error",
            result={"detail": str(exc)[:200]},
            summary="calendar insert failed (network)",
        )
    return map_calendar_insert(resp, parsed, staging_id=staging_id)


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
    if registry.get_handler("create_google_calendar_event") is not None:
        return
    registry.register_handler("create_google_calendar_event", handle)


__all__ = [
    "CreateGoogleCalendarEventArgs",
    "get_http",
    "handle",
    "map_calendar_insert",
    "register",
    "set_http",
]
