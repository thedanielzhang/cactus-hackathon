"""Real, persistence-backed FastAPI routes for the WS-04 dashboard REST.

Replaces `cloud_server.rest.stub` for the impl-and-verify phase.
Endpoints (matching workstreams.md §WS-04 + test-plan-design-ws-04.md):

  - GET    /users
  - GET    /users/{user_id}
  - GET    /users/{user_id}/contacts
  - POST   /users/{user_id}/contacts
  - PUT    /users/{user_id}/contacts/{contact_id}
  - DELETE /users/{user_id}/contacts/{contact_id}
  - GET    /users/{user_id}/tool-config
  - PUT    /users/{user_id}/tool-config
  - GET    /users/{user_id}/calls
  - GET    /calls/{call_id}        (CallOut summary; richer
                                    CallDetail follows once WS-01
                                    projections are wired in)
  - GET    /oauth/google/start     (302 to Google)
  - GET    /oauth/google/callback  (token exchange + DB write)

Connection management: every handler grabs the request-scoped
`sqlite3.Connection` via `_get_conn(request)`, which the
`create_app(...)` factory stashes on `app.state.db`. We use ONE
connection per app instance — see `cloud_server.app` for rationale.

Validation: request bodies are parsed via `cloud_server.db.schemas`
Pydantic DTOs; FastAPI automatically rejects malformed bodies with 422.
Output models are declared via `response_model=` so FastAPI runs the
serialiser end-to-end (the test-plan-design-ws-04.md C-1..C-12 checks
both layers).

Error shape: `HTTPException(status_code, detail=str)` everywhere — the
default `{"detail": "..."}` body is the contract documented in C-12.

WS-13 owns `GET /users/:id/tools` (the merged-view endpoint joining
catalog + per-user config). This module exposes the *raw config* CRUD
only.
"""

from __future__ import annotations

import sqlite3
from typing import Any

from fastapi import APIRouter, FastAPI, HTTPException, Request
from fastapi.responses import RedirectResponse

from cloud_server.auth.oauth import (
    OAuthCallbackOk,
    OAuthError,
    build_authorize_url,
    handle_callback,
)
from cloud_server.db import queries
from cloud_server.db.schemas import (
    CallOut,
    ContactCreate,
    ContactOut,
    UserOut,
    UserToolConfigOut,
    UserToolConfigUpdate,
)


# --------------------------------------------------------------------
# Connection plumbing — request-scope helper
# --------------------------------------------------------------------


def _get_conn(request: Request) -> sqlite3.Connection:
    """Pull the request's `sqlite3.Connection` off `app.state.db`.

    `cloud_server.app.create_app` injects the connection here; tests
    using `TestClient(create_app(db_url=":memory:"))` get a fresh one.
    """
    conn = getattr(request.app.state, "db", None)
    if conn is None:
        raise HTTPException(
            status_code=500,
            detail="database connection not initialised on app.state.db",
        )
    return conn


def _commit(conn: sqlite3.Connection) -> None:
    """Single-line commit helper. Sole reason this exists: a future
    transactional refactor only changes one place.
    """
    conn.commit()


# --------------------------------------------------------------------
# Row -> DTO mappers
# --------------------------------------------------------------------


def _user_row_to_dto(row: sqlite3.Row) -> UserOut:
    return UserOut.model_validate(
        {"id": row["id"], "display_name": row["display_name"]}
    )


def _contact_row_to_dto(row: sqlite3.Row) -> ContactOut:
    return ContactOut.model_validate(
        {
            "id": row["id"],
            "owner_id": row["owner_id"],
            "peer_id": row["peer_id"],
            "display_name": row["display_name"],
        }
    )


def _tool_config_row_to_dto(row: sqlite3.Row) -> UserToolConfigOut:
    return UserToolConfigOut.model_validate(
        {
            "user_id": row["user_id"],
            "tool_name": row["tool_name"],
            "enabled": bool(row["enabled"]),
            "trigger_override": row["trigger_override"],
        }
    )


def _call_row_to_dto(row: sqlite3.Row) -> CallOut:
    return CallOut.model_validate(
        {
            "id": row["id"],
            "caller_id": row["caller_id"],
            "callee_id": row["callee_id"],
            "started_at": row["started_at"],
            "ended_at": row["ended_at"],
            "status": row["status"],
        }
    )


# --------------------------------------------------------------------
# Router
# --------------------------------------------------------------------


router = APIRouter()


# ----- Users ----------------------------------------------------------


@router.get("/users", response_model=list[UserOut])
def list_users(request: Request) -> list[UserOut]:
    conn = _get_conn(request)
    rows = queries.select_users(conn)
    return [_user_row_to_dto(r) for r in rows]


@router.get("/users/{user_id}", response_model=UserOut)
def get_user(user_id: str, request: Request) -> UserOut:
    conn = _get_conn(request)
    row = queries.select_user(conn, user_id)
    if row is None:
        raise HTTPException(status_code=404, detail="user not found")
    return _user_row_to_dto(row)


# ----- Contacts -------------------------------------------------------


@router.get(
    "/users/{user_id}/contacts", response_model=list[ContactOut]
)
def list_contacts(user_id: str, request: Request) -> list[ContactOut]:
    conn = _get_conn(request)
    if not queries.user_exists(conn, user_id):
        raise HTTPException(status_code=404, detail="user not found")
    rows = queries.select_contacts_for_user(conn, user_id)
    return [_contact_row_to_dto(r) for r in rows]


@router.post(
    "/users/{user_id}/contacts",
    response_model=ContactOut,
    status_code=201,
)
def create_contact(
    user_id: str, body: ContactCreate, request: Request
) -> ContactOut:
    conn = _get_conn(request)
    if not queries.user_exists(conn, user_id):
        raise HTTPException(status_code=404, detail="user not found")
    if body.peer_id == user_id:
        raise HTTPException(
            status_code=400, detail="contact peer_id must differ from owner"
        )
    if not queries.user_exists(conn, body.peer_id):
        raise HTTPException(status_code=404, detail="peer not found")
    try:
        row = queries.insert_contact(
            conn,
            owner_id=user_id,
            peer_id=body.peer_id,
            display_name=body.display_name,
        )
    except sqlite3.IntegrityError as exc:
        # UNIQUE(owner_id, peer_id) -> 409.
        raise HTTPException(
            status_code=409, detail=f"contact already exists: {exc}"
        ) from exc
    _commit(conn)
    return _contact_row_to_dto(row)


@router.put(
    "/users/{user_id}/contacts/{contact_id}", response_model=ContactOut
)
def update_contact(
    user_id: str,
    contact_id: str,
    body: ContactCreate,
    request: Request,
) -> ContactOut:
    conn = _get_conn(request)
    existing = queries.select_contact(conn, contact_id)
    if existing is None or existing["owner_id"] != user_id:
        raise HTTPException(status_code=404, detail="contact not found")
    if body.peer_id != existing["peer_id"]:
        # Re-pointing the contact at a different peer would re-key the
        # UNIQUE(owner_id, peer_id) constraint; for the hackathon the
        # editable field is `display_name` only.
        raise HTTPException(
            status_code=400,
            detail="peer_id is immutable; delete + recreate the contact",
        )
    row = queries.update_contact(
        conn, contact_id=contact_id, display_name=body.display_name
    )
    if row is None:
        # Race with delete; resurface as 404.
        raise HTTPException(status_code=404, detail="contact not found")
    _commit(conn)
    return _contact_row_to_dto(row)


@router.delete(
    "/users/{user_id}/contacts/{contact_id}", status_code=204
)
def delete_contact(
    user_id: str, contact_id: str, request: Request
) -> None:
    conn = _get_conn(request)
    existing = queries.select_contact(conn, contact_id)
    if existing is None or existing["owner_id"] != user_id:
        raise HTTPException(status_code=404, detail="contact not found")
    affected = queries.delete_contact(conn, contact_id=contact_id)
    if affected == 0:
        raise HTTPException(status_code=404, detail="contact not found")
    _commit(conn)
    # 204 = no body.
    return None


# ----- Tool config (raw — merged view lives in WS-13) ----------------


@router.get(
    "/users/{user_id}/tool-config",
    response_model=list[UserToolConfigOut],
)
def list_tool_config(
    user_id: str, request: Request
) -> list[UserToolConfigOut]:
    conn = _get_conn(request)
    if not queries.user_exists(conn, user_id):
        raise HTTPException(status_code=404, detail="user not found")
    rows = queries.select_tool_config(conn, user_id)
    return [_tool_config_row_to_dto(r) for r in rows]


@router.put(
    "/users/{user_id}/tool-config", response_model=UserToolConfigOut
)
def upsert_tool_config(
    user_id: str,
    body: UserToolConfigUpdate,
    request: Request,
) -> UserToolConfigOut:
    conn = _get_conn(request)
    if not queries.user_exists(conn, user_id):
        raise HTTPException(status_code=404, detail="user not found")
    row = queries.upsert_tool_config(
        conn,
        user_id=user_id,
        tool_name=body.tool_name,
        enabled=body.enabled,
        trigger_override=body.trigger_override,
    )
    _commit(conn)
    return _tool_config_row_to_dto(row)


# ----- Calls ---------------------------------------------------------


@router.get(
    "/users/{user_id}/calls", response_model=list[CallOut]
)
def list_calls_for_user(
    user_id: str, request: Request
) -> list[CallOut]:
    conn = _get_conn(request)
    if not queries.user_exists(conn, user_id):
        raise HTTPException(status_code=404, detail="user not found")
    rows = queries.select_calls_for_user(conn, user_id)
    return [_call_row_to_dto(r) for r in rows]


@router.get("/calls/{call_id}", response_model=CallOut)
def get_call(call_id: str, request: Request) -> CallOut:
    """Return the `CallOut` summary for a call.

    The richer `CallDetail{summary, transcript, tool_timeline}` shape
    described in test-plan-design-ws-04.md C-10 layers WS-01 projections
    on top — that lands in a follow-up once WS-01 ships
    `build_call_summary` / `build_transcript` / `build_tool_timeline`.
    For now, the WS-04 endpoint returns the summary alone, which is
    forward-compatible (the future shape's `summary` sub-object is
    field-identical to what we return today).
    """
    conn = _get_conn(request)
    row = queries.select_call(conn, call_id)
    if row is None:
        raise HTTPException(status_code=404, detail="call not found")
    return _call_row_to_dto(row)


# ----- OAuth ---------------------------------------------------------


@router.get("/oauth/google/start")
def oauth_google_start(user_id: str, request: Request) -> RedirectResponse:
    """Redirect to Google's authorize page for `user_id`.

    Reads `GOOGLE_OAUTH_CLIENT_ID` (and optional `GOOGLE_OAUTH_REDIRECT_URI`)
    off `app.state` — `create_app` sources them from constructor args
    or env vars at boot.
    """
    conn = _get_conn(request)
    if not queries.user_exists(conn, user_id):
        raise HTTPException(status_code=404, detail="user not found")
    client_id = getattr(request.app.state, "google_client_id", None)
    if not client_id:
        raise HTTPException(
            status_code=500,
            detail="server is missing GOOGLE_OAUTH_CLIENT_ID; cannot start oauth",
        )
    redirect_uri = getattr(
        request.app.state,
        "google_redirect_uri",
        "http://localhost:8000/oauth/google/callback",
    )
    url = build_authorize_url(
        user_id=user_id, client_id=client_id, redirect_uri=redirect_uri
    )
    # 302 + Location; `RedirectResponse` defaults to 307 which would
    # break the C-11 contract test.
    return RedirectResponse(url=url, status_code=302)


@router.get("/oauth/google/callback", response_model=OAuthCallbackOk)
def oauth_google_callback(
    state: str, code: str, request: Request
) -> OAuthCallbackOk:
    """Exchange `code` for tokens and persist the refresh_token.

    On success: 200 + `{"ok": true, "user_id": "<id>"}`. On state or
    token-exchange failure: 400 / 502 with a `detail` string from
    `OAuthError`.
    """
    conn = _get_conn(request)
    client_id = getattr(request.app.state, "google_client_id", None)
    client_secret = getattr(request.app.state, "google_client_secret", None)
    if not client_id or not client_secret:
        raise HTTPException(
            status_code=500,
            detail="server is missing google oauth credentials",
        )
    redirect_uri = getattr(
        request.app.state,
        "google_redirect_uri",
        "http://localhost:8000/oauth/google/callback",
    )
    try:
        record, token = handle_callback(
            state=state,
            code=code,
            client_id=client_id,
            client_secret=client_secret,
            redirect_uri=redirect_uri,
        )
    except OAuthError as exc:
        if exc.code in {"invalid_format", "invalid_signature", "expired_state"}:
            raise HTTPException(status_code=400, detail=exc.message) from exc
        if exc.code == "no_refresh_token":
            raise HTTPException(status_code=400, detail=exc.message) from exc
        raise HTTPException(status_code=502, detail=exc.message) from exc
    if not queries.user_exists(conn, record.user_id):
        # Defence in depth — the state was signed for a user that was
        # subsequently deleted.
        raise HTTPException(status_code=404, detail="user not found")
    queries.upsert_google_token(
        conn,
        user_id=record.user_id,
        refresh_token=str(token["refresh_token"]),
        access_token=token.get("access_token"),
        expires_at=_extract_expires_at(token),
        scopes=str(token.get("scope", "")),
    )
    _commit(conn)
    return OAuthCallbackOk(ok=True, user_id=record.user_id)


def _extract_expires_at(token: dict[str, Any]) -> str | None:
    """Convert Google's `expires_in` (seconds-from-now) to an absolute
    ISO-8601 string for the `expires_at` column. Returns `None` if the
    field is absent or unparseable — we intentionally don't fail the
    callback over a missing TTL."""
    expires_in = token.get("expires_in")
    if not expires_in:
        return None
    try:
        seconds = int(expires_in)
    except (TypeError, ValueError):
        return None
    import time
    from datetime import datetime, timezone

    when = datetime.fromtimestamp(time.time() + seconds, tz=timezone.utc)
    return when.strftime("%Y-%m-%dT%H:%M:%SZ")


# --------------------------------------------------------------------
# Mount helper
# --------------------------------------------------------------------


def register(app: FastAPI) -> None:
    """Attach the WS-04 router to `app`. Idempotent on the same router
    object — FastAPI's `include_router` happily takes the same router
    twice and just registers each endpoint twice; callers are expected
    to call this once per app instance."""
    app.include_router(router)


__all__ = ["register", "router"]
