"""Google OAuth handshake helpers (WS-04 owns; WS-11 reads the tokens).

Two endpoints in `cloud_server.rest.routes` call into this module:

  - `GET /oauth/google/start?user_id=<id>` — builds the Google
    authorize URL (`build_authorize_url`) and emits a 302 redirect.
  - `GET /oauth/google/callback?state=<...>&code=<...>` — exchanges the
    code for a refresh token (`handle_callback`) and writes
    `user_google_tokens` via `cloud_server.db.queries.upsert_google_token`.

The state parameter is a CSRF-style token that round-trips the
`user_id`. Production OAuth would store the state server-side too;
for the hackathon the state itself is signed (HMAC-SHA256) over a
fixed secret + a timestamp + the user_id, which lets the callback
verify the state in one round-trip without needing a `state_records`
table. 10-minute expiry is hardcoded — Google's authorize page
typically completes in under a minute.

Why `httpx` for the token POST and `responses` (or `respx`) for tests:
the entire test surface mocks `https://oauth2.googleapis.com/token` —
no live network in CI. See `cloud_server/tests/test_rest.py` for the
end-to-end mock-and-replay path.

`OAuthError` is a thin domain exception so the router can map it to
specific HTTP statuses (`expired_state` → 400, `invalid_signature` →
400, `token_exchange_failed` → 502).
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import time
import urllib.parse
from dataclasses import dataclass
from typing import Iterable

import httpx
from pydantic import BaseModel, ConfigDict


# --------------------------------------------------------------------
# Constants
# --------------------------------------------------------------------

AUTHORIZE_BASE_URL: str = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL: str = "https://oauth2.googleapis.com/token"

DEFAULT_SCOPES: tuple[str, ...] = (
    "https://www.googleapis.com/auth/tasks",
    "https://www.googleapis.com/auth/calendar.events",
)

# State token lifetime — refusing tokens older than this on callback.
_STATE_TTL_SECONDS: int = 600

# Default redirect URI (matches the dev server). Real deployments
# override via env / FastAPI constructor args.
_DEFAULT_REDIRECT_URI: str = "http://localhost:8000/oauth/google/callback"


# --------------------------------------------------------------------
# State signing (CSRF + user_id round-trip)
# --------------------------------------------------------------------


@dataclass(frozen=True)
class StateRecord:
    """Decoded contents of a callback `state` parameter."""

    user_id: str
    issued_at: int  # unix seconds


class OAuthError(Exception):
    """Raised by the callback path on any handshake failure."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def _state_secret() -> bytes:
    """The HMAC key for state signing.

    Sourced from `OAUTH_STATE_SECRET` env var; falls back to a fixed
    dev string so tests are deterministic. Production deployments must
    override.
    """
    secret = os.environ.get("OAUTH_STATE_SECRET", "ws04-dev-state-secret")
    return secret.encode("utf-8")


def make_state(
    user_id: str,
    *,
    now: int | None = None,
    nonce: str | None = None,
) -> str:
    """Build a base64url-encoded HMAC-signed state token.

    Format: `b64url(json({user_id, iat, nonce})) + "." + b64url(hmac)`.
    The whole thing is opaque to callers; only `parse_state` interprets it.
    """
    payload = {
        "user_id": user_id,
        "iat": int(now if now is not None else time.time()),
        "nonce": nonce if nonce is not None else secrets.token_urlsafe(8),
    }
    body_bytes = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    body_b64 = base64.urlsafe_b64encode(body_bytes).rstrip(b"=").decode("ascii")
    sig = hmac.new(_state_secret(), body_b64.encode("ascii"), hashlib.sha256).digest()
    sig_b64 = base64.urlsafe_b64encode(sig).rstrip(b"=").decode("ascii")
    return f"{body_b64}.{sig_b64}"


def parse_state(state: str, *, now: int | None = None) -> StateRecord:
    """Verify signature + freshness, return the decoded `StateRecord`.

    Raises `OAuthError` with codes `invalid_format`, `invalid_signature`,
    or `expired_state`.
    """
    if not state or "." not in state:
        raise OAuthError("invalid_format", "state must be 'body.sig'")
    body_b64, sig_b64 = state.split(".", 1)
    expected = hmac.new(_state_secret(), body_b64.encode("ascii"), hashlib.sha256).digest()
    expected_b64 = base64.urlsafe_b64encode(expected).rstrip(b"=").decode("ascii")
    if not hmac.compare_digest(expected_b64, sig_b64):
        raise OAuthError("invalid_signature", "state signature does not verify")
    try:
        body_bytes = base64.urlsafe_b64decode(body_b64 + "==")
        payload = json.loads(body_bytes)
    except (ValueError, json.JSONDecodeError) as exc:
        raise OAuthError("invalid_format", f"state payload undecodable: {exc}") from exc
    if not isinstance(payload, dict) or "user_id" not in payload or "iat" not in payload:
        raise OAuthError("invalid_format", "state payload missing fields")
    issued_at = int(payload["iat"])
    current = int(now if now is not None else time.time())
    if current - issued_at > _STATE_TTL_SECONDS:
        raise OAuthError("expired_state", f"state issued {current - issued_at}s ago")
    return StateRecord(user_id=str(payload["user_id"]), issued_at=issued_at)


# --------------------------------------------------------------------
# Authorize-URL builder (302 source)
# --------------------------------------------------------------------


def build_authorize_url(
    *,
    user_id: str,
    client_id: str,
    redirect_uri: str = _DEFAULT_REDIRECT_URI,
    scopes: Iterable[str] = DEFAULT_SCOPES,
    state: str | None = None,
) -> str:
    """Compose the Google authorize URL. `state` defaults to a fresh
    `make_state(user_id)` so the caller doesn't have to remember.
    """
    if state is None:
        state = make_state(user_id)
    params = {
        "client_id": client_id,
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": " ".join(scopes),
        # offline + consent forces Google to issue a refresh_token even
        # if the user has previously consented — non-negotiable for the
        # 7-day-token plan.md ritual.
        "access_type": "offline",
        "prompt": "consent",
        "state": state,
    }
    query = urllib.parse.urlencode(params, quote_via=urllib.parse.quote)
    return f"{AUTHORIZE_BASE_URL}?{query}"


# --------------------------------------------------------------------
# Callback handler (token exchange + DB write)
# --------------------------------------------------------------------


class OAuthCallbackOk(BaseModel):
    """Success response shape for `GET /oauth/google/callback`."""

    model_config = ConfigDict(extra="forbid")

    ok: bool = True
    user_id: str


def handle_callback(
    *,
    state: str,
    code: str,
    client_id: str,
    client_secret: str,
    redirect_uri: str = _DEFAULT_REDIRECT_URI,
    http_client: httpx.Client | None = None,
    now: int | None = None,
) -> tuple[StateRecord, dict]:
    """Verify state, exchange code for tokens, return (state, token_response).

    The router takes the returned tuple and writes the token row via
    `cloud_server.db.queries.upsert_google_token`. Splitting "exchange"
    from "persist" keeps the OAuth module DB-free.

    `http_client` is injected so tests can pass a mocked transport. The
    `responses` library auto-patches the global `httpx` module by default
    so most tests don't need to pass anything.
    """
    record = parse_state(state, now=now)
    payload = {
        "code": code,
        "client_id": client_id,
        "client_secret": client_secret,
        "redirect_uri": redirect_uri,
        "grant_type": "authorization_code",
    }
    client = http_client or httpx.Client(timeout=10.0)
    try:
        resp = client.post(GOOGLE_TOKEN_URL, data=payload)
    except httpx.HTTPError as exc:
        raise OAuthError(
            "token_exchange_failed", f"transport error: {exc}"
        ) from exc
    finally:
        # Only close clients we owned.
        if http_client is None:
            client.close()
    if resp.status_code != 200:
        raise OAuthError(
            "token_exchange_failed",
            f"google returned {resp.status_code}: {resp.text[:200]}",
        )
    try:
        token = resp.json()
    except json.JSONDecodeError as exc:
        raise OAuthError(
            "token_exchange_failed", f"non-json response: {exc}"
        ) from exc
    if "refresh_token" not in token:
        raise OAuthError(
            "no_refresh_token",
            "Google returned no refresh_token; ensure prompt=consent and "
            "access_type=offline are set, and that the user re-consented",
        )
    return record, token


__all__ = [
    "AUTHORIZE_BASE_URL",
    "DEFAULT_SCOPES",
    "GOOGLE_TOKEN_URL",
    "OAuthCallbackOk",
    "OAuthError",
    "StateRecord",
    "build_authorize_url",
    "handle_callback",
    "make_state",
    "parse_state",
]
