"""FastAPI stub router for the WS-04 dashboard REST endpoints.

Mocks-only phase (per the WS-04 brief): every endpoint returns
hardcoded Alice/Bob fixture data sourced from
`cloud_server.db.seeds.SEED_USERS` / `SEED_CONTACTS`. No SQLite
persistence, no seed script invocation, no OAuth routes, no
write-path (POST/PUT/DELETE) persistence — those all land in
Phase 1.2.

Why this exists (vs. consumers using MSW only):
  - Some downstream workstreams want a real HTTP URL to hit during
    dev (curl, Postman, or a local dashboard process). MSW is a
    browser / node test-seam; it doesn't help when the desktop
    dev-server needs to proxy to a running backend.
  - The `register(app)` seam means WS-14/15/16 can already write
    integration code against `http://localhost:8000/users`, and
    Phase 1.2 just swaps the router body without touching the
    caller.

Response shapes come from `cloud_server.db.schemas` (Pydantic DTOs;
twin of `packages/api-types/src/rest.ts` Zod schemas). Inline dict
literals for REST shapes outside this stub are a bug — the Phase 1.2
implementation must keep the same property.

Endpoint list (mocks-only phase):
  - GET  /users                      → list[UserOut]  (Alice + Bob)
  - GET  /users/{user_id}            → UserOut        (404 when unknown)
  - GET  /users/{user_id}/contacts   → list[ContactOut]

Deferred to Phase 1.2:
  - POST /users/{user_id}/contacts
  - PUT  /users/{user_id}/contacts/{contact_id}
  - DELETE /users/{user_id}/contacts/{contact_id}
  - GET  /users/{user_id}/tool-config
  - PUT  /users/{user_id}/tool-config
  - GET  /users/{user_id}/calls
  - GET  /calls/{call_id}
  - GET  /oauth/google/start
  - GET  /oauth/google/callback
"""

from __future__ import annotations

from fastapi import APIRouter, FastAPI, HTTPException

from cloud_server.db.schemas import ContactOut, UserOut
from cloud_server.db.seeds import SEED_CONTACTS, SEED_USERS

# --------------------------------------------------------------------
# Fixture materialisation
#
# Build the response-shape-validated fixture once at import time so
# every request path reuses the same validated instances. Deliberately
# goes through `UserOut.model_validate` / `ContactOut.model_validate`
# so any drift between `SEED_*` constants and the DTO shapes fails
# loudly at import, not at first request.
# --------------------------------------------------------------------

_FIXTURE_USERS: list[UserOut] = [
    UserOut.model_validate({"id": uid, "display_name": display_name})
    for uid, display_name in SEED_USERS
]

_FIXTURE_USERS_BY_ID: dict[str, UserOut] = {u.id: u for u in _FIXTURE_USERS}

_FIXTURE_CONTACTS: list[ContactOut] = [
    ContactOut.model_validate(
        {
            "id": cid,
            "owner_id": owner_id,
            "peer_id": peer_id,
            "display_name": display_name,
        }
    )
    for cid, owner_id, peer_id, display_name in SEED_CONTACTS
]

_FIXTURE_CONTACTS_BY_OWNER: dict[str, list[ContactOut]] = {}
for _c in _FIXTURE_CONTACTS:
    _FIXTURE_CONTACTS_BY_OWNER.setdefault(_c.owner_id, []).append(_c)


# --------------------------------------------------------------------
# Router
# --------------------------------------------------------------------

router = APIRouter()


@router.get("/users", response_model=list[UserOut])
def list_users() -> list[UserOut]:
    """Return the hardcoded Alice + Bob seed.

    Phase 1.2 replaces this with a `SELECT id, display_name FROM users
    ORDER BY id` against the live SQLite database.
    """
    return _FIXTURE_USERS


@router.get("/users/{user_id}", response_model=UserOut)
def get_user(user_id: str) -> UserOut:
    """Return one user by id, or 404 when not seeded.

    Matches the contract test C-2: unknown user → 404 with body
    `{"detail": "user not found"}`.
    """
    user = _FIXTURE_USERS_BY_ID.get(user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="user not found")
    return user


@router.get("/users/{user_id}/contacts", response_model=list[ContactOut])
def list_contacts(user_id: str) -> list[ContactOut]:
    """Return a user's contacts (empty list if user has none).

    404 is raised only when the `user_id` itself is unknown — matching
    the MSW handler behaviour. A known user with no contacts returns
    `200 []`.
    """
    if user_id not in _FIXTURE_USERS_BY_ID:
        raise HTTPException(status_code=404, detail="user not found")
    return _FIXTURE_CONTACTS_BY_OWNER.get(user_id, [])


# --------------------------------------------------------------------
# Mount helper
# --------------------------------------------------------------------


def register(app: FastAPI) -> None:
    """Attach the WS-04 stub router to `app`.

    Kept as a standalone helper (rather than having callers do
    `app.include_router(router)` themselves) so Phase 1.2 can grow
    additional sub-routers (OAuth, calls, tool-config) without
    breaking existing caller code.
    """
    app.include_router(router)


__all__ = ["register", "router"]
