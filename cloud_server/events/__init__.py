"""Cloud server events package.

Canonical event envelope and payload schemas (R-27) shared with the
TypeScript side at `packages/api-types/src/events.ts`. Also re-exports
the WS-01 mocks-only `EventLogProtocol` + `InMemoryEventLog` (day-0.5)
so dependents (WS-02, WS-05, WS-06, WS-07, WS-11, WS-12) can import
straight from `cloud_server.events`.
"""

from cloud_server.events.bus import SubjectBus
from cloud_server.events.persistence import (
    ConcurrentAppendError,
    PersistentEventLog,
)
from cloud_server.events.projections import (
    CallSummary,
    ToolTimelineEntry,
    TranscriptEntry,
    build_call_summary,
    build_tool_timeline,
    build_transcript,
)
from cloud_server.events.schemas import (
    CALL_ENDED,
    CALL_STARTED,
    CallEndedPayload,
    CallStartedPayload,
    EVENT_KINDS,
    EventEnvelope,
    EventKind,
    EventPayload,
    TOPIC_CHANGED,
    TOOL_COMMITTED,
    TOOL_DISCARDED,
    TOOL_RESULT,
    TOOL_STAGED,
    TopicChangedPayload,
    ToolCommittedPayload,
    ToolDiscardedPayload,
    ToolResultPayload,
    ToolStagedPayload,
    UTTERANCE,
    UtterancePayload,
)
from cloud_server.events.staging import canonical_args_json, make_staging_id
from cloud_server.events.stub import EventLogProtocol, InMemoryEventLog

__all__ = [
    "CALL_ENDED",
    "CALL_STARTED",
    "CallEndedPayload",
    "CallStartedPayload",
    "CallSummary",
    "ConcurrentAppendError",
    "EVENT_KINDS",
    "EventEnvelope",
    "EventKind",
    "EventLogProtocol",
    "EventPayload",
    "InMemoryEventLog",
    "PersistentEventLog",
    "SubjectBus",
    "TOPIC_CHANGED",
    "TOOL_COMMITTED",
    "TOOL_DISCARDED",
    "TOOL_RESULT",
    "TOOL_STAGED",
    "TopicChangedPayload",
    "ToolCommittedPayload",
    "ToolDiscardedPayload",
    "ToolResultPayload",
    "ToolStagedPayload",
    "ToolTimelineEntry",
    "TranscriptEntry",
    "UTTERANCE",
    "UtterancePayload",
    "build_call_summary",
    "build_tool_timeline",
    "build_transcript",
    "canonical_args_json",
    "make_staging_id",
]
