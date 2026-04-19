"""Topic projection worker stub (WS-05, mocks-only, Phase 1.1).

Scaffolding only. The real projection (R-07) lifts
`AnalyzerInputSnapshot` / `AnalyzerReply` / `TopicSummary` / `TopicShift` /
`reconcile_topics` / `PromptPolicy.analyzer_prompt` from
`multi-agent-demo/src/mafia/{policies.py,workers.py}`, keys by `call_id`,
debounces ~1-2s, and emits `topic_changed` envelopes via the injected
event log whenever `TopicShift.shifted == True`.

**This stub does none of that.** `start(call_id)` / `stop(call_id)` are
no-ops. Only `manual_advance(call_id, label)` actually writes to the
event log — it appends a single `topic_changed` envelope with a
deterministically-derived `topic_id` via the injected `event_log`. That
endpoint is the presenter-override demo backstop (plan.md risk 7) and
doubles as the injection seam for downstream workstreams' tests
(WS-06 tick, WS-08 commit-loop, WS-09 dispatcher) per the test-plan
mock-contract §"Injection path for downstream workstreams".

Real MAD lift (`workers.py` / `policies.py`), debounce window, embedding
detector, sensitivity knob — all deferred to the CP2 implementation
phase. No `AgentTopicAnalyzerWorker` wiring here.

Imports only from `cloud_server.events` (WS-00). Does NOT touch
`cloud_server/events/schemas.py` directly.
"""

from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Protocol

from cloud_server.events import (
    EventEnvelope,
    TopicChangedPayload,
)


# --------------------------------------------------------------------
# Event-log protocol (WS-01 provides `PersistentEventLog` + the day-0.5
# `InMemoryEventLog` stub; we accept anything with `append`).
# --------------------------------------------------------------------


class _EventLogProtocol(Protocol):
    async def append(self, envelope: EventEnvelope) -> int:
        ...


# --------------------------------------------------------------------
# Deterministic topic-id derivation for manual-advance
# --------------------------------------------------------------------


_SLUG_RE = re.compile(r"[^a-z0-9]+")


def _slugify(label: str) -> str:
    """Deterministic slug used to derive a stable `topic_id` from a
    presenter-supplied `label`. Lowercase, non-alphanumerics collapsed to
    `-`, trimmed. Empty/whitespace-only labels collapse to `manual`.
    """
    slug = _SLUG_RE.sub("-", label.strip().lower()).strip("-")
    return slug or "manual"


def _derive_topic_id(label: str) -> str:
    """`topic-<slug(label)>` — mirrors the test-plan U-7 contract."""
    return f"topic-{_slugify(label)}"


# --------------------------------------------------------------------
# Worker stub
# --------------------------------------------------------------------


class TopicProjectionWorkerStub:
    """Mocks-only scaffold for the WS-05 topic projection worker.

    The real worker will:
      - subscribe to utterance events for a given `call_id` via the
        event-log bus (filtered by envelope kind),
      - debounce ~1-2 seconds,
      - run the MAD-lifted analyzer (`AnalyzerInputSnapshot` ->
        `AnalyzerReply` -> `TopicShift`),
      - append `topic_changed` envelopes on shifts.

    This stub exposes the full `start` / `stop` / `manual_advance` API
    so downstream workstreams (WS-06 tick, WS-08 commit-loop, WS-09
    dispatcher, WS-14/15 UIs) can import it today and flip to the real
    implementation transparently when CP2 lands. `start` / `stop` are
    no-ops. `manual_advance` is the presenter-override demo backstop and
    is the ONLY path that actually emits an event from this stub.
    """

    def __init__(self, event_log: _EventLogProtocol) -> None:
        self._event_log = event_log
        # Remember the last emitted `topic_id` per call so manual-advance
        # can populate `prev_topic_id` correctly. The real worker will
        # reuse this tracker once it starts emitting analyzer-driven
        # envelopes.
        self._last_topic_id: dict[str, str] = {}

    # ----- lifecycle (no-ops in the stub) -----

    async def start(self, call_id: str) -> None:
        """No-op. The real worker will spin up an analyzer subscription
        for this `call_id` here (subscribing to utterance events via
        the event-log bus)."""
        return None

    async def stop(self, call_id: str) -> None:
        """No-op. The real worker will cancel the per-call analyzer task
        here. We intentionally do NOT clear `_last_topic_id[call_id]`
        because the event-log history is the source of truth; a
        subsequent `manual_advance` after `stop` still threads
        `prev_topic_id` correctly for the demo backstop.
        """
        return None

    # ----- presenter-override (the only live path in the stub) -----

    async def manual_advance(self, call_id: str, label: str) -> EventEnvelope:
        """Append a topic-changed envelope synchronously.

        Used by ``POST /calls/{id}/topic/manual-advance`` (the presenter-
        override demo backstop per plan.md risk 7) and by downstream
        workstreams' integration tests as the canonical injection seam
        (test-plan-design-ws-05.md Mock contract).

        ``topic_id`` is deterministically derived from ``label`` via
        ``_derive_topic_id``. ``prev_topic_id`` is the last topic_id
        emitted for this ``call_id`` via this stub (or ``None`` on first
        advance). ``confidence`` is fixed at ``1.0`` — presenter-override
        is definitionally authoritative.

        Returns the appended envelope (seq populated by the event log
        on the way through).
        """
        prev_topic_id = self._last_topic_id.get(call_id)
        topic_id = _derive_topic_id(label)

        # Payload's `kind` defaults to "topic_changed" from the WS-00
        # schema; we never hand-write the literal here (see
        # scripts/no-inline-events.sh). Envelope.kind/subject flow in
        # from the payload model_fields default to keep inline literals
        # off this file.
        payload = TopicChangedPayload(
            topic_id=topic_id,
            label=label,
            prev_topic_id=prev_topic_id,
            confidence=1.0,
        )
        envelope_kind = payload.kind  # re-uses the schema-owned literal
        envelope = EventEnvelope(
            call_id=call_id,
            kind=envelope_kind,
            subject=envelope_kind,
            ts=datetime.now(timezone.utc),
            payload=payload,
        )

        seq = await self._event_log.append(envelope)
        # Mirror the DB-assigned seq back onto the envelope so callers
        # that inspect the returned value see the persisted state.
        envelope.seq = seq
        self._last_topic_id[call_id] = topic_id
        return envelope


__all__ = [
    "TopicProjectionWorkerStub",
]
