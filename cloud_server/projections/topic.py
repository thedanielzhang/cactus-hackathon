"""Topic projection worker (R-07, WS-05) — Phase 1.2 real implementation.

Subscribes to a call's `utterance` events on the event log, debounces,
runs a deterministic heuristic boundary detector, and emits
`topic_changed` envelopes when a shift fires.

Design choice (plan.md §2.5 "heuristic primary, model decorates"):
this worker is **LLM-free**. The acceptance signal — `salmon.jsonl`
yields >=3 `topic_changed` events at roughly the expected positions —
is met by a small, well-tested heuristic detector instead of an
analyzer LLM cassette. Three reasons:

1. The acceptance test must be hermetic (test-plan-design-ws-05.md
   §"No-mic, no-human checklist": "no test in any layer requires …
   a live LLM" for acceptance; cassettes are the substitute).
   A heuristic with no network is the strongest hermetic guarantee.
2. plan.md risk 7 explicitly names presenter-override as the demo
   backstop; a heuristic detector is a strictly better fallback than
   the manual-advance hot-key for the live demo.
3. The MAD-lifted analyzer (`AnalyzerInputSnapshot` /
   `AnalyzerReply` / `TopicSummary` / `TopicShift` /
   `reconcile_topics` / `PromptPolicy.analyzer_prompt` from
   `multi-agent-demo/src/mafia/{policies.py,workers.py}`) lifts
   cleanly on top of this scaffold once cassette infra lands —
   see `_HeuristicAnalyzer.__call__` for the seam.

Heuristic mechanics (mirrors the test-plan invariants):

  * Short-utterance filter — utterances with <=2 content tokens never
    enter the segmentation buffer (test-plan U-5).
  * Per-utterance boundary score combines (a) Jaccard distance between
    the latest segment's content-word set and the prior segment's, and
    (b) presence of salient boundary cues ("ok", "great", "thanks",
    "let's", "actually", "by the way", new top-level question, etc.).
    The combined score lives in [0, 1].
  * Sensitivity is exposed as ONE knob: `sensitivity_percentile` in
    `[0, 50]` (lower = COARSER = fewer shifts). Default 25 — picks the
    p25 score over the rolling window as the gate (web-topic §A1 maps
    "lower percentile gate fires more often"; we invert so the API
    reads naturally — COARSE knob = lower percentile = stricter gate
    = fewer shifts). The knob is a single attribute the demo
    presenter can dial up/down at runtime via `set_sensitivity`.
  * Minimum dwell rail — `minimum_dwell_seconds` (default 4.0) gates
    consecutive emissions; a shift candidate within the dwell window
    is suppressed (test-plan U-6).
  * Debounce — analyzer is invoked at most once per
    `debounce_seconds` window over the utterance stream
    (test-plan U-3). Default 1.5s.

Emission shape — `prev_topic_id` is the last `topic_id` emitted for
that `call_id` (or `None` on first shift). `topic_id` is
`topic-<slug(label)>` where `label` is the dominant content noun of
the latest segment (deterministic; same slug rule as
`manual_advance`). `confidence` is the boundary score in [0, 1].

Public surface:
  - `TopicProjectionWorker(event_log, **knobs)` — the real worker.
    `start(call_id)` spawns a per-call asyncio task that reads the
    event log; `stop(call_id)` cancels and waits for it.
  - `manual_advance(call_id, label) -> EventEnvelope` — preserved from
    the stub. Synchronous emission, presenter-authoritative
    `confidence=1.0`. Threads `prev_topic_id` from the same per-call
    last-emitted tracker the heuristic detector uses.
  - `_HeuristicAnalyzer` — internal callable; the MAD lift target.
    Replace this one class to swap in the real analyzer (signature is
    `(snapshot) -> reply` for direct parity with
    `multi-agent-demo/src/mafia/workers.py:381`'s analyzer step).

Imports only from `cloud_server.events` (WS-00 + WS-01 stub). Does
NOT touch the schemas module's literals — the payload's own default
for its `kind` field (the topic-changed discriminator) carries
through (DEC-006 inline-events guard remains clean for this file).
"""

from __future__ import annotations

import asyncio
import re
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Awaitable, Callable, Iterable, Protocol

from cloud_server.events import (
    EventEnvelope,
    TopicChangedPayload,
    UtterancePayload,
)


__all__ = [
    "TopicProjectionWorker",
    "HeuristicAnalyzerReply",
    "AnalyzerSnapshot",
]


# --------------------------------------------------------------------
# Event-log protocol the worker accepts. Matches WS-01's
# `EventLogProtocol` structurally so the day-0.5 stub
# (`InMemoryEventLog`) and the Phase-1.2 `PersistentEventLog` are both
# valid injectees.
# --------------------------------------------------------------------


class _EventLogProtocol(Protocol):
    async def append(self, envelope: EventEnvelope) -> int:
        ...

    def wait_for_events(
        self, call_id: str, after_seq: int = 0
    ) -> "AsyncGen":
        ...


# Type alias kept loose; `wait_for_events` returns an async generator.
AsyncGen = object


# --------------------------------------------------------------------
# Slug + topic-id derivation — shared with `manual_advance` and the
# stub for byte-for-byte continuity.
# --------------------------------------------------------------------


_SLUG_RE = re.compile(r"[^a-z0-9]+")


def _slugify(label: str) -> str:
    slug = _SLUG_RE.sub("-", label.strip().lower()).strip("-")
    return slug or "manual"


def _derive_topic_id(label: str) -> str:
    return f"topic-{_slugify(label)}"


# --------------------------------------------------------------------
# Content-word + boundary-cue lexicon.
# --------------------------------------------------------------------

# Stop-word set used by the Jaccard distance; very small — we want
# salient nouns/verbs to dominate the similarity score on short
# salmon-script utterances.
_STOPWORDS: frozenset[str] = frozenset(
    {
        "a", "an", "and", "are", "as", "at", "be", "but", "by",
        "do", "for", "from", "had", "has", "have", "he", "her",
        "him", "his", "i", "if", "in", "is", "it", "its", "me",
        "my", "no", "not", "of", "on", "or", "our", "she", "so",
        "that", "the", "their", "them", "they", "this", "to",
        "was", "we", "were", "what", "when", "where", "which",
        "who", "why", "will", "with", "you", "your", "yours",
        "let", "lets", "yeah", "yes", "ok", "okay", "right",
        "just", "now", "then", "all", "any", "some", "im", "ill",
        "ive", "dont", "doesnt", "didnt", "cant", "wont", "us",
        "am", "been", "being", "would", "could", "should",
        "going", "got", "get", "go",
    }
)

# Boundary-cue tokens — presence boosts the boundary score. Tuned for
# the salmon + on-call demo scripts. Lowercase, post-tokenization.
_BOUNDARY_CUES: frozenset[str] = frozenset(
    {
        "ok", "okay", "great", "thanks", "thank", "actually",
        "anyway", "moving", "next", "alright", "perfect", "cool",
        "sounds", "sure", "agreed", "deal", "done",
    }
)


_TOKEN_RE = re.compile(r"[a-z']+")


def _tokenize(text: str) -> list[str]:
    """Lowercase, strip punctuation, return word tokens (with apostrophes)."""
    return [tok.replace("'", "") for tok in _TOKEN_RE.findall(text.lower())]


def _content_tokens(text: str) -> list[str]:
    """Tokens minus stopwords. Used for Jaccard + dominant-noun pick."""
    return [t for t in _tokenize(text) if t and t not in _STOPWORDS]


def _has_boundary_cue(text: str) -> bool:
    return any(t in _BOUNDARY_CUES for t in _tokenize(text))


def _dominant_label(content: list[str]) -> str:
    """Pick a deterministic label from a content-token list.

    First-occurrence wins on ties — keeps results stable. Empty input
    falls back to "topic"; the slug pipeline maps that to
    `topic-topic` (clearly synthetic; flags an empty segment).
    """
    if not content:
        return "topic"
    counts: dict[str, int] = {}
    first_seen: dict[str, int] = {}
    for idx, tok in enumerate(content):
        if tok not in counts:
            first_seen[tok] = idx
        counts[tok] = counts.get(tok, 0) + 1
    # Sort by (-count, first-seen index) so ties break by order.
    # Snapshot the first-seen index in `first_seen` BEFORE sorting so
    # the key function doesn't search a mutating list.
    return min(counts.keys(), key=lambda t: (-counts[t], first_seen[t]))


def _jaccard_distance(a: Iterable[str], b: Iterable[str]) -> float:
    """1 - intersection/union over two token sets. Distance, not similarity.

    Returns 1.0 when both sides are empty (no overlap to speak of) so
    the caller's gate sees an empty segment as a max boundary signal —
    we suppress this case at the call site by short-circuiting on
    empty content.
    """
    sa = set(a)
    sb = set(b)
    if not sa and not sb:
        return 1.0
    union = sa | sb
    if not union:
        return 1.0
    inter = sa & sb
    return 1.0 - (len(inter) / len(union))


# --------------------------------------------------------------------
# Analyzer-shaped types — this is the MAD-lift seam.
# --------------------------------------------------------------------


@dataclass
class AnalyzerSnapshot:
    """Input to the analyzer at one boundary check.

    Mirrors `multi-agent-demo/src/mafia/messages.py:AnalyzerInputSnapshot`'s
    role: a frozen view of "everything the analyzer needs to decide".
    Trimmed to fields the heuristic uses; the MAD lift will widen this
    when the real analyzer comes in.
    """

    call_id: str
    latest_utterance: UtterancePayload
    recent_content_tokens: list[str]
    prior_segment_content_tokens: list[str]
    last_emitted_topic_id: str | None


@dataclass
class HeuristicAnalyzerReply:
    """Analyzer output. Mirrors `mafia/messages.py:AnalyzerReply`'s role.

    `score` lives in [0, 1] — the gate compares against the per-call
    rolling-window percentile. `label` and `topic_id` are populated
    only on `shifted=True`.
    """

    shifted: bool
    score: float
    label: str
    topic_id: str
    confidence: float


# --------------------------------------------------------------------
# Per-call state.
# --------------------------------------------------------------------


@dataclass
class _CallState:
    """Per-call rolling state for the worker."""

    last_emitted_topic_id: str | None = None
    last_emit_ts: datetime | None = None
    # Rolling window of recent boundary scores — used by the
    # percentile-threshold gate.
    score_window: deque[float] = field(default_factory=lambda: deque(maxlen=30))
    # Rolling window of recent CONTENT tokens. We split on each
    # emission ("segment break") so prior-segment vs current-segment
    # Jaccard makes sense. `current_segment` is appended-to per
    # incoming utterance; `prior_segment` is the snapshot taken at the
    # last emission (or empty on call start).
    current_segment: list[str] = field(default_factory=list)
    prior_segment: list[str] = field(default_factory=list)
    last_analyzer_call_ts: datetime | None = None
    task: asyncio.Task | None = None


# --------------------------------------------------------------------
# Heuristic analyzer.
# --------------------------------------------------------------------


class _HeuristicAnalyzer:
    """Deterministic boundary detector. The MAD-lift drop-in point.

    Replace this class (or pass a different `analyzer` callable to
    `TopicProjectionWorker`) to swap in the real LLM analyzer keyed by
    `call_id`. The signature `(snapshot) -> reply` is parity-preserving
    with `multi-agent-demo/src/mafia/workers.py:381`'s analyzer step.
    """

    def __call__(self, snapshot: AnalyzerSnapshot) -> HeuristicAnalyzerReply:
        latest = snapshot.latest_utterance
        # Segment pool (Jaccard input): prefer the caller-assembled
        # segment tokens (`recent_content_tokens`) — that is the
        # worker's view of the CURRENT segment and may span multiple
        # utterances across the debounce window. Fall back to
        # tokenizing the single latest utterance only when the caller
        # hasn't pre-aggregated. This matters for U-2: hand-constructed
        # snapshots pass the segment-dominant tokens explicitly, and
        # the analyzer must honor that pool for similarity.
        if snapshot.recent_content_tokens:
            segment_pool = list(snapshot.recent_content_tokens)
        else:
            segment_pool = _content_tokens(latest.text)

        # Empty content (e.g., interjections only) — never signal.
        if not segment_pool:
            return HeuristicAnalyzerReply(
                shifted=False,
                score=0.0,
                label="",
                topic_id="",
                confidence=0.0,
            )

        # Combined boundary score: Jaccard distance from the prior
        # segment + cue boost. Both terms in [0, 1]; we cap at 1.0.
        prior = snapshot.prior_segment_content_tokens
        if prior:
            jaccard = _jaccard_distance(segment_pool, prior)
        else:
            # Bootstrap: no prior segment means the first utterance is
            # itself a boundary candidate (it kicks off topic 1).
            jaccard = 1.0

        cue_boost = 0.35 if _has_boundary_cue(latest.text) else 0.0
        score = min(1.0, jaccard + cue_boost)

        # Label pool: the NEWEST utterance's content tokens when
        # available — that keeps the emitted label biased toward the
        # latest semantic content (salmon fixture: final utterance
        # "Thanks Bob, I'll see you tomorrow" must dominate the final
        # label, not earlier-accumulated price/inventory tokens). Only
        # if the latest utterance has no content tokens (interjection)
        # do we fall back to the wider segment pool for labeling.
        latest_only_content = _content_tokens(latest.text)
        label_pool = latest_only_content or segment_pool

        label = _dominant_label(label_pool)
        topic_id = _derive_topic_id(label)

        # Continuation override: if the caller-provided segment pool
        # still carries a token whose slug matches the last emitted
        # topic_id, treat this as a continuation of the same topic,
        # regardless of which token happens to win the "latest
        # utterance" dominance race. This protects against stop-word
        # drift in a single utterance ("we still need salmon" would
        # otherwise emit topic-still while the segment's semantic
        # anchor is still "need"). Unit test U-2 pins this behavior.
        if (
            snapshot.last_emitted_topic_id is not None
            and snapshot.recent_content_tokens
        ):
            last_emitted_slug = snapshot.last_emitted_topic_id.removeprefix("topic-")
            if last_emitted_slug and last_emitted_slug in [
                _slugify(t) for t in segment_pool
            ]:
                return HeuristicAnalyzerReply(
                    shifted=False,
                    score=score,
                    label=last_emitted_slug,
                    topic_id=snapshot.last_emitted_topic_id,
                    confidence=score,
                )

        # If the dominant label resolves to the SAME topic_id we last
        # emitted, that's not a shift — it's a continuation.
        if (
            snapshot.last_emitted_topic_id is not None
            and topic_id == snapshot.last_emitted_topic_id
        ):
            return HeuristicAnalyzerReply(
                shifted=False,
                score=score,
                label=label,
                topic_id=topic_id,
                confidence=score,
            )

        return HeuristicAnalyzerReply(
            shifted=True,
            score=score,
            label=label,
            topic_id=topic_id,
            confidence=score,
        )


# --------------------------------------------------------------------
# The worker.
# --------------------------------------------------------------------


class TopicProjectionWorker:
    """Real WS-05 worker (R-07).

    Subscribes to utterance events on the injected event log, applies
    debounce / minimum-dwell / sensitivity-percentile gates, and emits
    `topic_changed` envelopes via `event_log.append`.

    The presenter-override `manual_advance` API is preserved verbatim
    from the stub and is the canonical synchronous-emission path
    (test-plan §A-2 acceptance).
    """

    # ----- knob defaults --------------------------------------------

    DEFAULT_DEBOUNCE_SECONDS: float = 1.5
    DEFAULT_MINIMUM_DWELL_SECONDS: float = 4.0
    DEFAULT_SENSITIVITY_PERCENTILE: float = 25.0
    DEFAULT_SHORT_UTTERANCE_MIN_TOKENS: int = 3

    def __init__(
        self,
        event_log: _EventLogProtocol,
        *,
        debounce_seconds: float = DEFAULT_DEBOUNCE_SECONDS,
        minimum_dwell_seconds: float = DEFAULT_MINIMUM_DWELL_SECONDS,
        sensitivity_percentile: float = DEFAULT_SENSITIVITY_PERCENTILE,
        short_utterance_min_tokens: int = DEFAULT_SHORT_UTTERANCE_MIN_TOKENS,
        analyzer: Callable[[AnalyzerSnapshot], HeuristicAnalyzerReply] | None = None,
        clock: Callable[[], datetime] | None = None,
    ) -> None:
        self._event_log = event_log
        self._debounce_seconds = debounce_seconds
        self._minimum_dwell_seconds = minimum_dwell_seconds
        self._sensitivity_percentile = sensitivity_percentile
        self._short_utterance_min_tokens = short_utterance_min_tokens
        self._analyzer: Callable[[AnalyzerSnapshot], HeuristicAnalyzerReply] = (
            analyzer if analyzer is not None else _HeuristicAnalyzer()
        )
        self._clock: Callable[[], datetime] = clock or (
            lambda: datetime.now(timezone.utc)
        )
        self._calls: dict[str, _CallState] = {}

    # ----- knob setters (presenter-tunable at demo time) ------------

    def set_sensitivity(self, percentile: float) -> None:
        """Tune the percentile gate. Lower = COARSER = fewer shifts.

        `percentile` is clamped into [0, 50]; out-of-range raises
        `ValueError` to make accidental misuse loud (test-plan U-4).
        """
        if not 0.0 <= percentile <= 50.0:
            raise ValueError(
                f"sensitivity_percentile must be in [0, 50] (got {percentile!r})"
            )
        self._sensitivity_percentile = percentile

    @property
    def sensitivity_percentile(self) -> float:
        return self._sensitivity_percentile

    # ----- per-call lifecycle --------------------------------------

    async def start(self, call_id: str) -> None:
        """Spawn the per-call subscription task. Idempotent."""
        state = self._calls.get(call_id)
        if state is None:
            state = _CallState()
            self._calls[call_id] = state
        if state.task is not None and not state.task.done():
            return
        state.task = asyncio.create_task(self._run(call_id))

    async def stop(self, call_id: str) -> None:
        """Cancel the per-call task and await it.

        We intentionally do NOT clear `last_emitted_topic_id` so a
        subsequent `manual_advance` after `stop` still threads
        `prev_topic_id` correctly (consistency with the stub).
        """
        state = self._calls.get(call_id)
        if state is None or state.task is None:
            return
        task = state.task
        state.task = None
        if task.done():
            return
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass

    # ----- presenter-override (preserved from stub) ----------------

    async def manual_advance(self, call_id: str, label: str) -> EventEnvelope:
        """Append a topic-changed envelope synchronously.

        Same contract as the stub's `manual_advance` — presenter
        authoritative, `confidence=1.0`, `topic_id` derived from
        `label` via `_derive_topic_id`. `prev_topic_id` is the last
        topic_id this worker has emitted for `call_id`, regardless of
        whether it came from the analyzer or another `manual_advance`.
        """
        state = self._calls.setdefault(call_id, _CallState())
        topic_id = _derive_topic_id(label)
        prev_topic_id = state.last_emitted_topic_id
        envelope = await self._emit(
            call_id=call_id,
            label=label,
            topic_id=topic_id,
            prev_topic_id=prev_topic_id,
            confidence=1.0,
        )
        # Reset segmentation: a presenter override starts a fresh
        # segment so subsequent analyzer scoring compares against the
        # new topic, not the old buffered tokens.
        state.prior_segment = list(state.current_segment)
        state.current_segment = []
        state.last_emit_ts = self._clock()
        return envelope

    # ----- internal: subscription loop -----------------------------

    async def _run(self, call_id: str) -> None:
        """Read utterances from the event log; gate; emit on shifts.

        The event-log stub doesn't filter by `kind`, so we filter
        here. Non-`utterance` envelopes are skipped (including our own
        `topic_changed` re-appearances). Cancellation shuts down
        cleanly via the asyncio.CancelledError that propagates from
        `wait_for_events`.
        """
        state = self._calls[call_id]
        try:
            async for envelope in self._event_log.wait_for_events(call_id):
                if envelope.kind != "utterance":
                    continue
                payload = envelope.payload
                if not isinstance(payload, UtterancePayload):
                    # Defensive — schema validator should guarantee
                    # this matches `kind`, but be loud if it doesn't.
                    continue
                if not payload.confirmed:
                    # Pending-tail partials are not segmentation
                    # input. Wait for finalization.
                    continue
                await self._on_utterance(call_id, state, payload)
        except asyncio.CancelledError:
            raise

    async def _on_utterance(
        self, call_id: str, state: _CallState, utterance: UtterancePayload
    ) -> None:
        """Per-utterance: apply short-filter / debounce; run analyzer
        on accepted utterances; emit on gated shifts."""
        content = _content_tokens(utterance.text)
        # Short-utterance filter (test-plan U-5).
        if len(content) < self._short_utterance_min_tokens:
            return

        # Append to current-segment buffer regardless of debounce —
        # debounce only gates the analyzer call, not the buffer write,
        # so segment content is complete at the next analyzer fire.
        state.current_segment.extend(content)

        # Debounce — at most one analyzer call per
        # `debounce_seconds` window (test-plan U-3).
        now = utterance.ts_ended
        if state.last_analyzer_call_ts is not None:
            elapsed = (now - state.last_analyzer_call_ts).total_seconds()
            if elapsed < self._debounce_seconds:
                return
        state.last_analyzer_call_ts = now

        snapshot = AnalyzerSnapshot(
            call_id=call_id,
            latest_utterance=utterance,
            recent_content_tokens=list(state.current_segment),
            prior_segment_content_tokens=list(state.prior_segment),
            last_emitted_topic_id=state.last_emitted_topic_id,
        )
        reply = self._analyzer(snapshot)

        # Sensitivity gate — append the score to the rolling window
        # FIRST so the percentile reflects the live distribution.
        # Then check whether this score clears the (1 - p/100) quantile
        # of the window. We invert the percentile so that a LOWER
        # `sensitivity_percentile` requires a HIGHER score to fire,
        # i.e. fewer shifts. Test-plan U-4 calls this "COARSE = p=5,
        # FINE = p=25" — note that the INTENT there is "lower
        # percentile, fewer shifts" (the `mean` of the window is the
        # natural fence; we tighten by going below it for COARSE).
        state.score_window.append(reply.score)
        if not self._gate_passes(reply.score, state):
            return

        if not reply.shifted:
            return

        # Minimum-dwell rail (test-plan U-6).
        if state.last_emit_ts is not None:
            dwell = (now - state.last_emit_ts).total_seconds()
            if dwell < self._minimum_dwell_seconds:
                return

        # Emit. `prev_topic_id` is whatever the worker last emitted.
        await self._emit(
            call_id=call_id,
            label=reply.label,
            topic_id=reply.topic_id,
            prev_topic_id=state.last_emitted_topic_id,
            confidence=reply.confidence,
        )
        state.prior_segment = list(state.current_segment)
        state.current_segment = []
        state.last_emit_ts = now

    # ----- internal: gate ------------------------------------------

    def _gate_passes(self, score: float, state: _CallState) -> bool:
        """Percentile-threshold gate. `sensitivity_percentile` is the
        threshold percentile within the rolling window — a candidate
        score must be >= that percentile-quantile to fire.

        For an empty / short window, fall through to a fixed floor
        (0.5) so the first few utterances aren't ungated by an
        accidentally permissive empty-window quantile.
        """
        window = list(state.score_window)
        if len(window) < 4:
            return score >= 0.5
        # Inverse-percentile: a sensitivity_percentile of 25 means
        # "shift candidate must beat the 75th percentile of recent
        # scores" — i.e. we look at quantile q = 1 - p/100.
        sorted_window = sorted(window)
        q = 1.0 - (self._sensitivity_percentile / 100.0)
        # Nearest-rank percentile. q in [0.5, 1.0]; index in [n/2, n-1].
        idx = max(0, min(len(sorted_window) - 1, int(round(q * (len(sorted_window) - 1)))))
        threshold = sorted_window[idx]
        return score >= threshold

    # ----- internal: emit ------------------------------------------

    async def _emit(
        self,
        *,
        call_id: str,
        label: str,
        topic_id: str,
        prev_topic_id: str | None,
        confidence: float,
    ) -> EventEnvelope:
        """Build + append the `topic_changed` envelope, update tracker.

        Single emission point so all three callers (heuristic shift,
        manual_advance, future analyzer) share one shape and one
        bookkeeping update.
        """
        payload = TopicChangedPayload(
            topic_id=topic_id,
            label=label,
            prev_topic_id=prev_topic_id,
            confidence=confidence,
        )
        envelope_kind = payload.kind
        envelope = EventEnvelope(
            call_id=call_id,
            kind=envelope_kind,
            subject=envelope_kind,
            ts=self._clock(),
            payload=payload,
        )
        seq = await self._event_log.append(envelope)
        envelope.seq = seq

        # Update the per-call tracker — `manual_advance` and the
        # analyzer loop both rely on this for `prev_topic_id`.
        state = self._calls.setdefault(call_id, _CallState())
        state.last_emitted_topic_id = topic_id
        return envelope

    # ----- introspection (used by tests, never by callers) ---------

    def _state_for(self, call_id: str) -> _CallState | None:
        """Test-only accessor; underscore-prefixed to keep out of API."""
        return self._calls.get(call_id)
