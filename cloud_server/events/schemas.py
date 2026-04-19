"""Event envelope + 8 payload schemas v1 (R-27).

Canonical Pydantic schemas shared with the TypeScript side at
`packages/api-types/src/events.ts`. Every event-emitting or
event-consuming surface (iOS emitter, desktop emitter, cloud topic
projection, dispatcher, cloud tool handlers, dashboard renderer) must
import from this module — no inline object literals. The CI grep
`scripts/no-inline-events.sh` enforces that rule.

Envelope shape derives from MAD's `multi-agent-demo/src/mafia/messages.py`
`EventEnvelope` (lines 571–578) with these changes (per R-27 / R-23):
  - `call_id: str` added as required
  - `kind: EventKind` added as required (was implicit in `subject`)
  - `subject: str` retained; invariant `subject == kind` enforced on
    construction (the projection code keys off `subject`, the dispatch
    code keys off `kind`; same string either way)
  - `seq: int | None` added; DB-assigned by R-23 `PersistentEventLog`
    on append — nullable on the input side so producers can build an
    envelope before it hits the log
  - `payload: EventPayload` is a discriminated union on `kind`, not
    an opaque dict — this is the point of WS-00: typed payloads end-to-end
  - `schema_version: str = "1"` retained; `timestamp` renamed to `ts`
    for parity with iOS/desktop JS code that uses `ts_started`/`ts_ended`
    inside payloads

All Pydantic models use `ConfigDict(extra="forbid")` — a stray field is
a bug, not a tolerable drift.
"""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any, Final, Literal, Union
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, model_validator


# --------------------------------------------------------------------
# Event kinds (the 8-entry literal union; guards discriminated union)
# --------------------------------------------------------------------

EventKind = Literal[
    "utterance",
    "topic_changed",
    "tool_staged",
    "tool_committed",
    "tool_discarded",
    "tool_result",
    "call_started",
    "call_ended",
]

EVENT_KINDS: tuple[str, ...] = (
    "utterance",
    "topic_changed",
    "tool_staged",
    "tool_committed",
    "tool_discarded",
    "tool_result",
    "call_started",
    "call_ended",
)


# --------------------------------------------------------------------
# Named event-kind constants (DEC-022 remediation).
#
# `EventKind` above is a `Literal` type alias — useful as an annotation,
# but not a runtime namespace like an `Enum`. These `Final[EventKind]`
# constants give production code a single-source-of-truth *name* to
# import instead of inlining the string literal, which would trip the
# `scripts/no-inline-events.sh` R-27 CI grep.
#
# Usage pattern in production emitters:
#   from cloud_server.events.schemas import UTTERANCE
#   envelope = EventEnvelope(kind=UTTERANCE, ...)
# --------------------------------------------------------------------

UTTERANCE: Final[EventKind] = "utterance"
TOPIC_CHANGED: Final[EventKind] = "topic_changed"
TOOL_STAGED: Final[EventKind] = "tool_staged"
TOOL_COMMITTED: Final[EventKind] = "tool_committed"
TOOL_DISCARDED: Final[EventKind] = "tool_discarded"
TOOL_RESULT: Final[EventKind] = "tool_result"
CALL_STARTED: Final[EventKind] = "call_started"
CALL_ENDED: Final[EventKind] = "call_ended"


# --------------------------------------------------------------------
# Payload base
# --------------------------------------------------------------------


class _PayloadBase(BaseModel):
    """Shared config for all payload types."""

    model_config = ConfigDict(extra="forbid")


# --------------------------------------------------------------------
# Payload schemas
# --------------------------------------------------------------------


class UtterancePayload(_PayloadBase):
    """A single speaker-labeled transcript segment.

    `speaker`: `"self"` (this client's user) or `"peer"` (the remote user
    as rendered on this client). Because R-24 has each side transcribe
    itself, the same logical utterance shows up with `speaker="self"` on
    one client and `speaker="peer"` on the other after the event-bus
    fan-out.
    """

    kind: Literal["utterance"] = "utterance"
    speaker: Literal["self", "peer"]
    text: str
    confirmed: bool
    ts_started: datetime
    ts_ended: datetime

    @model_validator(mode="after")
    def _check_ts_ordering(self) -> "UtterancePayload":
        if self.ts_ended < self.ts_started:
            raise ValueError("ts_ended must be >= ts_started")
        return self


class TopicChangedPayload(_PayloadBase):
    """Topic boundary event emitted by the cloud topic projection (R-07).

    `prev_topic_id` is `None` on the first topic of a call.
    `confidence` is the projection's self-reported confidence; the
    commit-review loop (R-08) may discard staged calls from a topic that
    was closed with low confidence.
    """

    kind: Literal["topic_changed"] = "topic_changed"
    topic_id: str
    label: str
    prev_topic_id: str | None = None
    confidence: float


class ToolStagedPayload(_PayloadBase):
    """A tool call the agent has staged for the current topic.

    `staging_id` is `make_staging_id(call_id, topic_id, tool, args)` — the
    dashboard (R-21) and commit-review loop (R-08) both key off this id
    to correlate staged → committed/discarded/result.

    Design note (WS-00 in-scope decision): the PRD spec text for this
    payload reads `{staging_id, tool, args, rationale, kind: "local"|"cloud"}`.
    But the envelope also carries a `kind` field used as the payload
    discriminator (`kind: "tool_staged"`). To keep the discriminated
    union unambiguous, we rename the tool-locality field to `tool_kind`
    on the wire. The semantic set is unchanged (`"local"` vs `"cloud"`).
    This is the single field-name delta from the PRD §5 R-27 bullet;
    it is recorded in `worklog/WS-00/SUMMARY.md` under "decisions".
    """

    kind: Literal["tool_staged"] = "tool_staged"
    staging_id: str
    tool: str
    args: dict[str, Any]
    rationale: str
    tool_kind: Literal["local", "cloud"]


class ToolCommittedPayload(_PayloadBase):
    """Commit decision from the commit-review loop (R-08).

    Fired when the second on-device Gemma decides the staged call is
    still relevant at topic close. Same `staging_id` as the original
    `tool_staged`.
    """

    kind: Literal["tool_committed"] = "tool_committed"
    staging_id: str
    tool: str
    args: dict[str, Any]


class ToolDiscardedPayload(_PayloadBase):
    """Discard decision from the commit-review loop (R-08).

    Fired when the second on-device Gemma decides the staged call is
    stale (e.g., the user switched from salmon to tuna). Same
    `staging_id` as the original `tool_staged`.
    """

    kind: Literal["tool_discarded"] = "tool_discarded"
    staging_id: str
    reason: str


class ToolResultPayload(_PayloadBase):
    """Tool execution result, returned after `tool_committed`.

    `status`: `"ok"` or `"error"`. `result` is a free-form JSON-serializable
    object (tool-specific shape). `summary` is a one-line
    human-readable string the dashboard renders.
    """

    kind: Literal["tool_result"] = "tool_result"
    staging_id: str
    status: Literal["ok", "error"]
    result: Any
    summary: str


class CallStartedPayload(_PayloadBase):
    """Emitted once per call when both peers have joined signaling (R-02)."""

    kind: Literal["call_started"] = "call_started"
    caller_id: str
    callee_id: str


class CallEndedPayload(_PayloadBase):
    """Emitted once per call when either peer disconnects or errors."""

    kind: Literal["call_ended"] = "call_ended"
    reason: Literal["hangup", "error", "timeout"]


# --------------------------------------------------------------------
# Discriminated union
# --------------------------------------------------------------------

EventPayload = Annotated[
    Union[
        UtterancePayload,
        TopicChangedPayload,
        ToolStagedPayload,
        ToolCommittedPayload,
        ToolDiscardedPayload,
        ToolResultPayload,
        CallStartedPayload,
        CallEndedPayload,
    ],
    Field(discriminator="kind"),
]


# --------------------------------------------------------------------
# Envelope
# --------------------------------------------------------------------


class EventEnvelope(BaseModel):
    """Canonical event envelope.

    `seq` is DB-assigned monotonically per-call by R-23's SQLite writer
    and is therefore nullable on producer-side construction. Once the
    event is in the log, `seq` is always non-null.
    """

    model_config = ConfigDict(extra="forbid")

    event_id: str = Field(default_factory=lambda: str(uuid4()))
    call_id: str
    kind: EventKind
    subject: str
    schema_version: str = "1"
    seq: int | None = None
    ts: datetime
    correlation_id: str | None = None
    causation_id: str | None = None
    payload: EventPayload

    @model_validator(mode="after")
    def _check_subject_matches_kind(self) -> "EventEnvelope":
        if self.subject != self.kind:
            raise ValueError(
                f"envelope.subject ({self.subject!r}) must equal "
                f"envelope.kind ({self.kind!r})"
            )
        if self.payload.kind != self.kind:
            raise ValueError(
                f"payload.kind ({self.payload.kind!r}) must equal "
                f"envelope.kind ({self.kind!r})"
            )
        return self
