"""Stubbed Google OAuth endpoints (WS-11 mocks-only).

Real behavior (deferred to Phase 1.2):
  - `GET /oauth/google/start?user_id=X` -> 302 redirect to
    `https://accounts.google.com/o/oauth2/v2/auth?...` with
    `access_type=offline`, `prompt=consent`, HMAC-signed `state`.
  - `GET /oauth/google/callback?code=...&state=...` -> exchanges the
    code at `https://oauth2.googleapis.com/token`, writes a row into
    `user_google_tokens(user_id, refresh_token, scopes)` (schema
    already present in `cloud_server/db/schema.sql` courtesy of
    WS-04), and 302s to `/dashboard`.

Mocks-only behavior (this pass):
  - Both endpoints return HTTP 501 with a JSON body explaining the
    deferral. This lets the FastAPI app boot with the router mounted
    and lets integration tests assert the routes exist without having
    to spin up a real Google exchange.

When the Phase 1.2 impl pass lands the real handlers, this module is
replaced in-place by `oauth.py`; the same `register(app)` entrypoint
is re-used so the mount site in `app.create_app` does not change.
"""

from __future__ import annotations

from fastapi import APIRouter, FastAPI, Query
from fastapi.responses import JSONResponse

router = APIRouter()


_DEFERRED_DETAIL = {
    "error": "not_implemented",
    "detail": (
        "Google OAuth flow is stubbed in the mocks-only phase. "
        "Real code exchange + refresh-token persistence lands in "
        "Phase 1.2 (see worklog/WS-11/SUMMARY.md#deferred-to-phase-1.2)."
    ),
}


@router.get("/oauth/google/start")
async def oauth_start(
    user_id: str = Query(..., min_length=1, description="User id to consent"),
) -> JSONResponse:
    """Stub for the consent-flow entrypoint.

    In the real flow this returns a 302 to Google's consent URL with
    an HMAC-signed state carrying `user_id`. In the stub we simply
    echo the `user_id` so the caller can confirm query-binding works.
    """
    body = {
        **_DEFERRED_DETAIL,
        "would_redirect_for_user_id": user_id,
    }
    return JSONResponse(status_code=501, content=body)


@router.get("/oauth/google/callback")
async def oauth_callback(
    code: str | None = Query(default=None),
    state: str | None = Query(default=None),
) -> JSONResponse:
    """Stub for the callback endpoint.

    In the real flow this exchanges `code` at Google's token endpoint
    and persists `{user_id, refresh_token, scopes}` into the
    `user_google_tokens` table. The stub returns 501 regardless of
    the query parameters.
    """
    body = {
        **_DEFERRED_DETAIL,
        "received_code": bool(code),
        "received_state": bool(state),
    }
    return JSONResponse(status_code=501, content=body)


def register(app: FastAPI) -> None:
    """Mount the OAuth stub router on `app`.

    Separate `register` from `stub.py`'s router so `create_app` can
    opt-out of mounting OAuth (e.g., a CI job that only exercises the
    tool-invoke surface doesn't need the OAuth routes present).
    """
    app.include_router(router)
