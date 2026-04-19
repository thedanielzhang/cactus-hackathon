"""Google OAuth core for WS-11 direct-API tools.

Owns:
  - HMAC-signed `state` token used in the OAuth dance
    (`make_state(user_id)` / `verify_state(state) -> user_id`).
  - `make_consent_url(user_id)` returning the Google authorize URL.
  - `handle_oauth_callback(code, state, db, http=...)` exchanging the
    code at `https://oauth2.googleapis.com/token` and persisting the
    refresh token to the `user_google_tokens` table via the
    `UserGoogleTokensRepo` protocol.
  - `mint_google_access_token(user_id, db, http=...)` swapping the
    stored refresh token for a fresh access token.
  - Domain exceptions `OAuthExchangeError`, `ReauthRequired`.
  - FastAPI router exposing `GET /oauth/google/start` and
    `GET /oauth/google/callback`.

Notes:
  - All HTTP egress goes through a `requests.Session`-shaped object
    passed in as `http=`. Tests inject a session that's pre-wired with
    the `responses` library so no real network egress happens. Production
    callers pass in a real `requests.Session()` once.
  - We deliberately use plain `requests` rather than the
    `google-auth-oauthlib` flow helpers. The flow is small (one POST per
    direction, plus building a URL) and rolling it ourselves keeps the
    dep surface flat. `pyproject.toml` documents the call.
  - Refresh-token rotation: `_persist_token` is upsert-style. Re-consent
    overwrites the row in place. An `invalid_grant` response on refresh
    surfaces as `ReauthRequired` and is **not** silently auto-deleted —
    ops re-runs the consent flow per the day-1 ritual in
    `test-plan-design-ws-11.md §Autonomy notes`.
"""

from __future__ import annotations

import hashlib
import hmac
import logging
import os
import secrets
import time
from dataclasses import dataclass
from typing import Mapping, Protocol
from urllib.parse import urlencode

import requests
from fastapi import APIRouter, FastAPI, HTTPException, Query, Request
from fastapi.responses import RedirectResponse

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------

GOOGLE_AUTH_BASE = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
DEFAULT_SCOPES = (
    "https://www.googleapis.com/auth/tasks",
    "https://www.googleapis.com/auth/calendar.events",
)
DEFAULT_REDIRECT_URI = "http://localhost:8000/oauth/google/callback"
DEFAULT_DASHBOARD_URI = "/dashboard"
STATE_TTL_SECONDS = 600  # 10 min
REQUEST_TIMEOUT_SECONDS = 10.0


# ---------------------------------------------------------------------
# Settings (env-driven; tests override via dependency injection)
# ---------------------------------------------------------------------


@dataclass(frozen=True)
class OAuthSettings:
    """Resolved at module-init time from env vars; tests can override."""

    client_id: str
    client_secret: str
    redirect_uri: str
    scopes: tuple[str, ...]
    state_secret: bytes
    dashboard_uri: str

    @classmethod
    def from_env(cls) -> "OAuthSettings":
        # Defaults are non-empty sentinels so tests boot without the
        # operator setting any env. Production deploys MUST override.
        client_id = os.getenv("GOOGLE_OAUTH_CLIENT_ID", "DEMO_CLIENT_ID")
        client_secret = os.getenv("GOOGLE_OAUTH_CLIENT_SECRET", "DEMO_CLIENT_SECRET")
        redirect_uri = os.getenv("GOOGLE_OAUTH_REDIRECT_URI", DEFAULT_REDIRECT_URI)
        secret_str = os.getenv(
            "GOOGLE_OAUTH_STATE_SECRET", "demo-state-secret-not-for-prod"
        )
        dashboard_uri = os.getenv("GOOGLE_OAUTH_DASHBOARD_URI", DEFAULT_DASHBOARD_URI)
        return cls(
            client_id=client_id,
            client_secret=client_secret,
            redirect_uri=redirect_uri,
            scopes=DEFAULT_SCOPES,
            state_secret=secret_str.encode("utf-8"),
            dashboard_uri=dashboard_uri,
        )


# Singleton; reassigned in tests via `set_settings()`.
_SETTINGS: OAuthSettings = OAuthSettings.from_env()


def get_settings() -> OAuthSettings:
    return _SETTINGS


def set_settings(s: OAuthSettings) -> None:
    """Test hook: swap the module-level settings."""
    global _SETTINGS
    _SETTINGS = s


# ---------------------------------------------------------------------
# Repo protocol — WS-04 owns the schema; WS-11 reads/writes via this
# ---------------------------------------------------------------------


@dataclass(frozen=True)
class StoredToken:
    user_id: str
    refresh_token: str
    scopes: tuple[str, ...]
    updated_at: str


class UserGoogleTokensRepo(Protocol):
    """Protocol for the `user_google_tokens` table.

    The SQLite-backed implementation lives in `sqlite_repo.py`; tests
    use `InMemoryUserGoogleTokensRepo`. Both implement this exact
    surface so router code never imports sqlite directly.
    """

    def upsert(
        self, user_id: str, refresh_token: str, scopes: tuple[str, ...]
    ) -> None: ...

    def get(self, user_id: str) -> StoredToken | None: ...

    def known_user(self, user_id: str) -> bool: ...


class InMemoryUserGoogleTokensRepo:
    """In-memory repo used by unit tests and the OAuth flow tests.

    Production code uses the SQLite-backed repo (see
    `sqlite_repo.SqliteUserGoogleTokensRepo`).
    """

    def __init__(self, known_users: tuple[str, ...] = ()) -> None:
        self._tokens: dict[str, StoredToken] = {}
        self._known_users = set(known_users)

    def upsert(
        self, user_id: str, refresh_token: str, scopes: tuple[str, ...]
    ) -> None:
        if not self.known_user(user_id):
            raise UnknownUserError(user_id)
        self._tokens[user_id] = StoredToken(
            user_id=user_id,
            refresh_token=refresh_token,
            scopes=tuple(sorted(set(scopes))),
            updated_at=_now_iso(),
        )

    def get(self, user_id: str) -> StoredToken | None:
        return self._tokens.get(user_id)

    def known_user(self, user_id: str) -> bool:
        return user_id in self._known_users

    # Test helpers
    def add_known_user(self, user_id: str) -> None:
        self._known_users.add(user_id)

    def all(self) -> Mapping[str, StoredToken]:
        return dict(self._tokens)


# Module-level repo singleton. `app.create_app` (Phase 1.2) swaps in the
# SQLite-backed repo at boot. Default is in-memory with Alice + Bob
# pre-seeded so tests and the dev server boot to a sensible state.
_REPO: UserGoogleTokensRepo = InMemoryUserGoogleTokensRepo(
    known_users=("alice", "bob")
)


def get_repo() -> UserGoogleTokensRepo:
    return _REPO


def set_repo(repo: UserGoogleTokensRepo) -> None:
    """Test hook: swap the module-level repo."""
    global _REPO
    _REPO = repo


# ---------------------------------------------------------------------
# HTTP session (injectable for tests)
# ---------------------------------------------------------------------


_HTTP: requests.Session = requests.Session()


def get_http() -> requests.Session:
    return _HTTP


def set_http(session: requests.Session) -> None:
    """Test hook: swap the module-level requests session."""
    global _HTTP
    _HTTP = session


# ---------------------------------------------------------------------
# Domain exceptions
# ---------------------------------------------------------------------


class OAuthError(Exception):
    """Base for OAuth-flow domain errors."""


class OAuthExchangeError(OAuthError):
    """Raised when Google's `/token` endpoint refuses a code exchange."""


class ReauthRequired(OAuthError):
    """Raised when refresh-token mint is rejected (Testing-mode 7-day expiry).

    Surfaced upstream as `ToolResultPayload(status="error", summary=...)`
    by tool handlers so the dispatcher's parse never fails.
    """

    def __init__(self, user_id: str, detail: str = "invalid_grant") -> None:
        super().__init__(f"re-consent required for {user_id}: {detail}")
        self.user_id = user_id
        self.detail = detail


class UnknownUserError(OAuthError):
    """Raised when an OAuth callback names a user_id not in `users`."""


class InvalidStateError(OAuthError):
    """Raised when the `state` param is missing or HMAC-tampered."""


# ---------------------------------------------------------------------
# State token (HMAC-signed `user_id|nonce|ts`)
# ---------------------------------------------------------------------


def _state_payload(user_id: str, nonce: str, ts: int) -> bytes:
    return f"{user_id}|{nonce}|{ts}".encode("utf-8")


def make_state(user_id: str, *, nonce: str | None = None, ts: int | None = None) -> str:
    """Build an HMAC-signed state token carrying `user_id`.

    Format: `<user_id>|<nonce>|<ts>|<hex-hmac>`
    The `nonce` is 16 random bytes (hex); `ts` is unix seconds. Tests
    pin `nonce`/`ts` to make the redirect URL deterministic.
    """
    nonce = nonce or secrets.token_hex(16)
    ts = ts if ts is not None else int(time.time())
    payload = _state_payload(user_id, nonce, ts)
    sig = hmac.new(_SETTINGS.state_secret, payload, hashlib.sha256).hexdigest()
    return f"{user_id}|{nonce}|{ts}|{sig}"


def verify_state(state: str | None) -> str:
    """Verify the state token and return the embedded user_id.

    Raises `InvalidStateError` on missing / malformed / tampered /
    expired state.
    """
    if not state:
        raise InvalidStateError("state is missing")
    parts = state.split("|")
    if len(parts) != 4:
        raise InvalidStateError("state malformed")
    user_id, nonce, ts_str, sig = parts
    try:
        ts = int(ts_str)
    except ValueError as exc:
        raise InvalidStateError("state ts not int") from exc
    expected = hmac.new(
        _SETTINGS.state_secret,
        _state_payload(user_id, nonce, ts),
        hashlib.sha256,
    ).hexdigest()
    if not hmac.compare_digest(expected, sig):
        raise InvalidStateError("state hmac mismatch")
    if abs(int(time.time()) - ts) > STATE_TTL_SECONDS:
        raise InvalidStateError("state expired")
    return user_id


# ---------------------------------------------------------------------
# Consent URL
# ---------------------------------------------------------------------


def make_consent_url(user_id: str, *, state: str | None = None) -> str:
    """Build Google's consent URL with `state` carrying `user_id`."""
    s = state or make_state(user_id)
    params = {
        "client_id": _SETTINGS.client_id,
        "redirect_uri": _SETTINGS.redirect_uri,
        "response_type": "code",
        "scope": " ".join(_SETTINGS.scopes),
        "access_type": "offline",
        "prompt": "consent",
        "state": s,
    }
    return f"{GOOGLE_AUTH_BASE}?{urlencode(params)}"


# ---------------------------------------------------------------------
# Code exchange (callback)
# ---------------------------------------------------------------------


def handle_oauth_callback(
    code: str,
    state: str,
    *,
    repo: UserGoogleTokensRepo | None = None,
    http: requests.Session | None = None,
) -> StoredToken:
    """Exchange `code` for a refresh token and persist it.

    Raises:
      InvalidStateError — bad state.
      OAuthExchangeError — Google refused the exchange.
      UnknownUserError — `state` carried a user_id not in `users` table.
    """
    user_id = verify_state(state)
    repo = repo or get_repo()
    if not repo.known_user(user_id):
        raise UnknownUserError(user_id)
    http = http or get_http()
    body = {
        "code": code,
        "client_id": _SETTINGS.client_id,
        "client_secret": _SETTINGS.client_secret,
        "redirect_uri": _SETTINGS.redirect_uri,
        "grant_type": "authorization_code",
    }
    try:
        resp = http.post(
            GOOGLE_TOKEN_URL, data=body, timeout=REQUEST_TIMEOUT_SECONDS
        )
    except requests.RequestException as exc:
        raise OAuthExchangeError(f"network error during code exchange: {exc}") from exc
    if resp.status_code >= 500:
        raise OAuthExchangeError(
            f"google /token returned {resp.status_code}: {resp.text[:200]}"
        )
    if resp.status_code >= 400:
        raise OAuthExchangeError(
            f"google /token rejected exchange ({resp.status_code}): {resp.text[:200]}"
        )
    try:
        body_json = resp.json()
    except ValueError as exc:
        raise OAuthExchangeError(f"google /token returned non-JSON: {exc}") from exc
    refresh_token = body_json.get("refresh_token")
    if not refresh_token:
        raise OAuthExchangeError(
            "google /token response missing refresh_token "
            "(consent may have been previously granted; "
            "re-run with prompt=consent)"
        )
    scope_str: str = body_json.get("scope", "")
    scopes = tuple(sorted({s for s in scope_str.split(" ") if s}))
    repo.upsert(user_id=user_id, refresh_token=refresh_token, scopes=scopes)
    stored = repo.get(user_id)
    assert stored is not None  # just upserted
    return stored


# ---------------------------------------------------------------------
# Refresh-token mint
# ---------------------------------------------------------------------


def mint_google_access_token(
    user_id: str,
    *,
    repo: UserGoogleTokensRepo | None = None,
    http: requests.Session | None = None,
) -> str:
    """Swap the stored refresh token for a fresh access token.

    Raises:
      ReauthRequired — no row for `user_id`, or Google returned
        `invalid_grant` (Testing-mode 7-day expiry).
      OAuthExchangeError — non-`invalid_grant` Google failure.
    """
    repo = repo or get_repo()
    stored = repo.get(user_id)
    if stored is None:
        raise ReauthRequired(user_id, "no refresh token on file")
    http = http or get_http()
    body = {
        "client_id": _SETTINGS.client_id,
        "client_secret": _SETTINGS.client_secret,
        "refresh_token": stored.refresh_token,
        "grant_type": "refresh_token",
    }
    try:
        resp = http.post(
            GOOGLE_TOKEN_URL, data=body, timeout=REQUEST_TIMEOUT_SECONDS
        )
    except requests.RequestException as exc:
        raise OAuthExchangeError(f"network error during refresh: {exc}") from exc
    if resp.status_code >= 500:
        raise OAuthExchangeError(
            f"google /token returned {resp.status_code} on refresh"
        )
    try:
        body_json = resp.json()
    except ValueError as exc:
        raise OAuthExchangeError(
            f"google /token returned non-JSON on refresh: {exc}"
        ) from exc
    if resp.status_code >= 400:
        err = body_json.get("error", "")
        if err == "invalid_grant":
            raise ReauthRequired(user_id, "invalid_grant")
        raise OAuthExchangeError(
            f"google /token rejected refresh ({resp.status_code}): {body_json}"
        )
    access_token = body_json.get("access_token")
    if not access_token:
        raise OAuthExchangeError("google /token refresh missing access_token")
    return access_token


# ---------------------------------------------------------------------
# FastAPI router
# ---------------------------------------------------------------------

router = APIRouter()


@router.get("/oauth/google/start")
async def oauth_start(
    user_id: str = Query(..., min_length=1, description="user_id to consent"),
) -> RedirectResponse:
    """Build a Google consent URL and 302 the browser to it."""
    repo = get_repo()
    if not repo.known_user(user_id):
        raise HTTPException(status_code=404, detail=f"unknown user_id: {user_id!r}")
    url = make_consent_url(user_id)
    return RedirectResponse(url=url, status_code=302)


@router.get("/oauth/google/callback")
async def oauth_callback(
    request: Request,
    code: str | None = Query(default=None),
    state: str | None = Query(default=None),
    error: str | None = Query(default=None),
) -> RedirectResponse:
    """Exchange `code` and persist refresh token; 302 to dashboard."""
    if error:
        raise HTTPException(status_code=400, detail=f"google_error: {error}")
    if not code:
        raise HTTPException(status_code=400, detail="missing code")
    try:
        handle_oauth_callback(code=code, state=state or "")
    except InvalidStateError as exc:
        raise HTTPException(status_code=400, detail=f"invalid_state: {exc}") from exc
    except UnknownUserError as exc:
        raise HTTPException(status_code=404, detail=f"unknown_user: {exc}") from exc
    except OAuthExchangeError as exc:
        raise HTTPException(
            status_code=400, detail=f"oauth_exchange_failed: {exc}"
        ) from exc
    return RedirectResponse(url=_SETTINGS.dashboard_uri, status_code=302)


def register(app: FastAPI) -> None:
    """Mount OAuth routes on `app`. Replaces `oauth_stub.register`."""
    app.include_router(router)


# ---------------------------------------------------------------------
# Misc helpers
# ---------------------------------------------------------------------


def _now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


__all__ = [
    "DEFAULT_SCOPES",
    "GOOGLE_AUTH_BASE",
    "GOOGLE_TOKEN_URL",
    "InMemoryUserGoogleTokensRepo",
    "InvalidStateError",
    "OAuthError",
    "OAuthExchangeError",
    "OAuthSettings",
    "ReauthRequired",
    "StoredToken",
    "UnknownUserError",
    "UserGoogleTokensRepo",
    "get_http",
    "get_repo",
    "get_settings",
    "handle_oauth_callback",
    "make_consent_url",
    "make_state",
    "mint_google_access_token",
    "register",
    "router",
    "set_http",
    "set_repo",
    "set_settings",
    "verify_state",
]


