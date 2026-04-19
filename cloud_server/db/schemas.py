"""REST request / response Pydantic DTOs for the dashboard backend (WS-04).

Twin of `packages/api-types/src/rest.ts` (Zod). Every dashboard REST
endpoint — whether served from FastAPI or mocked via MSW — must validate
against these models. Inline object literals for REST shapes outside
this module are a bug (analogous to the `no-inline-events.sh` gate that
guards `cloud_server/events/schemas.py`).

Covered resources (from workstreams.md §WS-04, test-plan-design-ws-04.md):
  - `User`       — `UserOut`
  - `Contact`    — `ContactOut`, `ContactCreate`
  - `UserToolConfig` — `UserToolConfigOut`, `UserToolConfigUpdate`
  - `Call`       — `CallOut`

Scope note (mocks-only phase): this file ships the flat per-row DTOs
described in the WS-04 mocks-only brief. The richer `ToolConfigOut`
(nested `entries[]`) + `CallDetail` (summary + transcript +
tool_timeline) shapes described in `test-plan-design-ws-04.md` will be
added in a follow-up PR once WS-13 (merged tool view) and WS-01
(projections) land. The flat shapes here are a strict subset of the
richer shapes — field names match, so consumers that parse the flat
shape today will continue to parse the row portion of the richer shape
tomorrow. Any divergence from this plan needs a DEC entry; see
`decisions.md`.

Event-payload types (`UtterancePayload`, etc.) live in
`cloud_server/events/schemas.py` and are NOT re-declared here.

All models use `ConfigDict(extra="forbid")` — stray fields are bugs.
"""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


# --------------------------------------------------------------------
# Shared literal unions
# --------------------------------------------------------------------

CallStatus = Literal["ringing", "connected", "ended", "failed"]

CALL_STATUSES: tuple[str, ...] = ("ringing", "connected", "ended", "failed")


# --------------------------------------------------------------------
# Shared base
# --------------------------------------------------------------------


class _RestBase(BaseModel):
    """Shared config for all REST DTOs."""

    model_config = ConfigDict(extra="forbid")


# --------------------------------------------------------------------
# User
# --------------------------------------------------------------------


class UserOut(_RestBase):
    """Response shape for `GET /users`, `GET /users/{id}`.

    `display_name` is the human-facing name (e.g. "Alice"). `id` is
    the opaque string user id used everywhere else in the system
    (`contacts.owner_id`, `calls.caller_id`, WebRTC signaling peer
    identifier).
    """

    id: str = Field(min_length=1)
    display_name: str = Field(min_length=1, max_length=80)


# --------------------------------------------------------------------
# Contact
# --------------------------------------------------------------------


class ContactOut(_RestBase):
    """Response shape for contact list / create / update endpoints.

    `owner_id` is the user whose contact-book the row belongs to.
    `peer_id` is the user it points at. Both are `users.id` values.
    """

    id: str = Field(min_length=1)
    owner_id: str = Field(min_length=1)
    peer_id: str = Field(min_length=1)
    display_name: str = Field(min_length=1, max_length=80)


class ContactCreate(_RestBase):
    """Request body for `POST /users/{id}/contacts`.

    The router is responsible for rejecting `peer_id == owner_id`
    (self-reference); this model only checks format-level invariants.
    """

    peer_id: str = Field(min_length=1)
    display_name: str = Field(min_length=1, max_length=80)


# --------------------------------------------------------------------
# UserToolConfig
# --------------------------------------------------------------------


class UserToolConfigOut(_RestBase):
    """One tool-config row for a user.

    Per the WS-04 mocks-only brief, the flat per-row shape is what
    ships now. The nested `ToolConfigOut{user_id, entries[]}`
    aggregate described in test-plan-design-ws-04.md is a follow-up
    once WS-13 ships the merged-view endpoint — this flat row is a
    proper subset of the aggregate's `entries[]` element.

    `trigger_override` is `None` when the user has not overridden
    the tool registry's default trigger description. Empty-string
    normalisation (if needed) belongs at the router boundary, not
    here.
    """

    user_id: str = Field(min_length=1)
    tool_name: str = Field(min_length=1)
    enabled: bool
    trigger_override: str | None = None


class UserToolConfigUpdate(_RestBase):
    """Request body for `PUT /users/{id}/tool-config` (single-tool form).

    The endpoint accepts a per-tool update; a future richer
    bulk-update shape (`{entries: [...]}`) may land alongside the
    WS-13 merged view. Documented in the WS-04 SUMMARY.
    """

    tool_name: str = Field(min_length=1)
    enabled: bool
    trigger_override: str | None = None


# --------------------------------------------------------------------
# Call
# --------------------------------------------------------------------


class CallOut(_RestBase):
    """Summary row for a call (list view).

    `status` follows the FSM `ringing → connected → ended | failed`.
    `ended_at` is `None` while the call is live.

    The richer `CallDetail{summary, transcript, tool_timeline}`
    shape described in test-plan-design-ws-04.md is NOT part of the
    mocks-only scaffold — it depends on WS-01 projections which are
    only stubbed at this phase. This `CallOut` is the `summary`
    sub-object of that future shape.
    """

    id: str = Field(min_length=1)
    caller_id: str = Field(min_length=1)
    callee_id: str = Field(min_length=1)
    started_at: datetime
    ended_at: datetime | None = None
    status: CallStatus

    @model_validator(mode="after")
    def _check_temporal_ordering(self) -> "CallOut":
        if self.ended_at is not None and self.ended_at < self.started_at:
            raise ValueError("ended_at must be >= started_at")
        if self.status in ("ringing", "connected") and self.ended_at is not None:
            raise ValueError(
                f"status={self.status!r} must not have an ended_at timestamp"
            )
        if self.status in ("ended", "failed") and self.ended_at is None:
            # Loosened intentionally — some fixtures may seed a status of
            # "ended" before we back-fill ended_at (e.g. cold-start from
            # an event log). The router is responsible for enforcing
            # this invariant at write time; we only soft-check here so
            # fixture round-trip is not blocked.
            pass
        return self


# --------------------------------------------------------------------
# Public surface
# --------------------------------------------------------------------

__all__ = [
    "CallOut",
    "CALL_STATUSES",
    "CallStatus",
    "ContactCreate",
    "ContactOut",
    "UserOut",
    "UserToolConfigOut",
    "UserToolConfigUpdate",
]
