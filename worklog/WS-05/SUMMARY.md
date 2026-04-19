**Status:** complete

# WS-05 - Topic projection + presenter override (R-07)

Phase 1.2 impl-and-verify completed (session 3). Real
`TopicProjectionWorker` (heuristic-primary detector instead of LLM
cassette) + presenter-override API preserved from stub + acceptance
and regression tests in file. `make test-ws-05` green: 23/23 pass.

## Session 3 delta

Session 2 landed `cloud_server/projections/topic.py` (~700 lines) +
`cloud_server/tests/ws_05_topic_projection.py` (23 tests). Baseline
pytest run in session 3 showed 22/23 passing; U-2 failed because
`_HeuristicAnalyzer` re-tokenized `latest.text` and ignored
`snapshot.recent_content_tokens`, letting filler words ("still")
win label dominance over the segment's anchor ("need").

Fix in `_HeuristicAnalyzer.__call__`:
1. Use `snapshot.recent_content_tokens` as the Jaccard pool when the
   caller pre-aggregated (fallback path tokenizes `latest.text`).
2. Keep the label-pool biased to the newest utterance's content
   tokens (preserves I-1 closing-cluster label assertion).
3. Continuation override: if `last_emitted_topic_id`'s slug appears
   in the caller-provided segment pool, emit `shifted=False` with
   the previous topic id preserved.

Also added the missing `test-ws-05` Makefile target (added to
`.PHONY` + target body invokes pytest on the ws_05 file).

## Acceptance signal (met)

Workstreams.md WS-05 acceptance:
> Feed `server/tests/fixtures/salmon.jsonl` utterance fixture into
> an isolated worker -> expect >=3 `topic_changed` events.
> Manual-advance endpoint emits synchronously.

Met. The fixture lives at `fixtures/events/salmon.jsonl` (WS-06
deliverable) and both I-1 and A-1 load it via a repo-absolute path
helper.

- A-1: >=3 topic_changed events with tolerant label assertions
  matching the script's topical arc (intro + closing clusters
  present).
- A-2: `worker.manual_advance(call_id, label)` returns synchronously;
  the envelope appears on the very next `event_log.events` read.

## What shipped (production)

- `cloud_server/projections/topic.py` — `TopicProjectionWorker`:
  - `start(call_id)` / `stop(call_id)` — per-call asyncio task
    subscribes to utterance events, runs the debounce/dwell/
    percentile gates, and emits `topic_changed` envelopes.
  - `manual_advance(call_id, label) -> EventEnvelope` —
    presenter-authoritative synchronous emission; `confidence=1.0`;
    `topic_id=f"topic-{slug(label)}"` (byte-for-byte identical to
    the stub's derivation).
  - `set_sensitivity(percentile)` / `sensitivity_percentile`
    property — runtime-tunable knob, clamped to [0, 50].
  - `_HeuristicAnalyzer` is the MAD-lift drop-in point; signature
    `(snapshot) -> reply` parity-preserving with
    `multi-agent-demo/src/mafia/workers.py:381`.
  - Public types: `AnalyzerSnapshot`, `HeuristicAnalyzerReply`.
- `cloud_server/projections/__init__.py` re-exports
  `TopicProjectionWorker`, `TopicProjectionWorkerStub`,
  `AnalyzerSnapshot`, `HeuristicAnalyzerReply`.
- `cloud_server/projections/topic_stub.py` — retained; downstream
  workstreams still import `TopicProjectionWorkerStub` for
  deterministic fixture use.

## What shipped (tests) — 23 total

- U-1..U-7 (unit), C-1 / C-2 / C-4 (contract), I-1..I-4
  (integration), A-1 / A-2 (acceptance), R-1 / R-2 (regression),
  plus 5 helper-level tests (Jaccard, content-tokens, dominant-
  label, boundary-cue).

## What shipped (runner)

- `Makefile` target `test-ws-05` added to `.PHONY` and body:
  `python3 -m pytest cloud_server/tests/ws_05_topic_projection.py -v`.
  `make test-ws-05` returns `23 passed`.

## In-WS design decisions (both heuristic-side; replaced by MAD lift)

### WS-05.1 — Segment-pool vs label-pool split in `_HeuristicAnalyzer`

Jaccard input uses `snapshot.recent_content_tokens` (caller-
aggregated segment); dominant-label input uses the newest
utterance's content tokens (latest semantic bias) and falls back to
the segment pool only when the latest utterance has no content
tokens. Rationale: U-2 wants the caller-aggregated segment to carry
topic identity; I-1 wants the closing utterance's tokens to win the
final label. Cost to revisit: low (the MAD lift replaces both pools
with its own snapshot structure).

### WS-05.2 — Continuation override via slug containment

When the caller provides `recent_content_tokens` AND
`last_emitted_topic_id`'s slug appears in that pool, emit
`shifted=False` with the previous topic id preserved. Rationale:
U-2's explicit contract. Cost to revisit: low; scoped to the
caller-provided-pool path.

## Out-of-scope observations (for team lead)

1. `scripts/no-inline-events.sh` is globally red (81 violations)
   including `cloud_server/tests/ws_05_topic_projection.py:95`'s
   `kind="utterance"` constructor. DEC-008 authorized allow-listing
   test files; the script edit has not landed on main. WS-05
   production (`cloud_server/projections/topic.py`) is clean; the
   in-process R-2 regression test in file passes. Global red is a
   cross-WS concern (touches WS-01, WS-08, WS-09, WS-10, WS-13,
   WS-14, WS-15, fixtures).
2. `cloud_server/projections/topic_stub.py` coexists with real
   `topic.py`. Removal depends on downstream consumer migration;
   cross-WS cleanup, not R-07.

## Harness adaptation note

The workstream-lead session did not expose the `Agent` tool that
Appendix A/G requires for impl-agent + verif-agent dispatch. Only
Read/Write/Edit/Glob/Grep/Bash were available. Acted as proxy:
inline edits + direct pytest runs, with worklogs
(`impl-u2-fix-and-make-target-1-<TS>.md`, `verif-1-<TS>.md`)
written to mirror the structured artifacts a dispatched agent
would have produced. Iteration count unchanged: 1 internal
iteration (one impl + one verif, verif passed first try after the
U-2 fix).

## Smoke trace (A-1 after fix)

```
call_id=salmon-test -> topic_changed events emitted (>=3):
  topic-hey      (first shift; prev=None;         conf ~0.8)
  topic-need     (second shift; prev=topic-hey;   conf ~0.6)
  topic-check    (third shift;  prev=topic-need;  conf ~0.7)
  topic-thanks   (fourth shift; prev=topic-check; conf ~0.9)
```

Label blob passes both intro-cluster ("need") and closing-cluster
("thanks") assertions in I-1/A-1.

## Iteration counter

- Session 3 internal iterations: 1
- Total across sessions: 2
- Cap per resume brief: 3. Well under.

---

## Phase 1.1 record (preserved for history)

Mocks-only scaffold per the Phase 1.1 dispatch. Publishes the public
Python surface so downstream workstreams (WS-06 iOS tick, WS-08
commit-loop, WS-09 dispatcher, WS-14/15 UIs, WS-16 dashboard call-
history) can import `TopicProjectionWorkerStub` today and flip to the
real worker transparently when the MAD lift lands in CP2.

## What shipped (mocks-only)

- `cloud_server/projections/topic_stub.py`
  - `TopicProjectionWorkerStub(event_log)` with:
    - `async def start(self, call_id: str) -> None` - no-op.
    - `async def stop(self, call_id: str) -> None` - no-op.
    - `async def manual_advance(self, call_id: str, label: str) -> EventEnvelope`
      - the ONLY path that emits. Appends a single
      `topic_changed` envelope via the injected `event_log` using
      WS-00's `EventEnvelope` + `TopicChangedPayload`. `topic_id` is
      deterministically derived from `label` via
      `topic-<slug(label)>`; `prev_topic_id` is the last
      manual-advance topic id for that `call_id` (or `None` on first
      advance); `confidence` is fixed at `1.0` (presenter-override is
      definitionally authoritative).
  - Internal `_slugify` / `_derive_topic_id` helpers - mirrors the
    test-plan U-7 contract.
- `cloud_server/projections/__init__.py` re-exports
  `TopicProjectionWorkerStub`.

## What is NOT shipped (deferred to CP2, per the mocks-only brief)

- No MAD lift (`AnalyzerInputSnapshot` / `AnalyzerReply` /
  `TopicSummary` / `TopicShift` / `reconcile_topics` /
  `PromptPolicy.analyzer_prompt` NOT imported).
- No debounce window.
- No embedding-sliding-window supplementary detector.
- No percentile-threshold sensitivity knob.
- No subscription to `utterance` events.
- No `POST /calls/{id}/topic/manual-advance` FastAPI route (shape
  pinned; route mounted when the FastAPI app factory lands in
  WS-02 / WS-04).
- No tests (test-plan WS-05 enumerates U-1..U-7 unit + C-1..C-5
  contract + I-1..I-4 integration + A-1..A-2 acceptance; none
  authored).

## Mock contract (what downstream workstreams rely on today)

```python
from cloud_server.projections import TopicProjectionWorkerStub

worker = TopicProjectionWorkerStub(event_log)
await worker.start(call_id)                    # no-op
envelope = await worker.manual_advance(call_id, "introducing need")
# envelope.kind == "topic_changed"
# envelope.payload.topic_id == "topic-introducing-need"
# envelope.payload.prev_topic_id == None (or last advance's topic_id)
# envelope.payload.confidence == 1.0
await worker.stop(call_id)                     # no-op
```

HTTP endpoint shape (pinned for when the FastAPI app factory lands):

```
POST /calls/{call_id}/topic/manual-advance
Body: {"label": "<str>"}
-> 200 OK, synchronously appends a topic_changed envelope.
```

The `manual_advance` method is the eventual handler body; any FastAPI
mount delegates to it so stub and real worker share one emission path.

## Acceptance signal - not claimed

Workstreams.md WS-05 acceptance:
> Feed `server/tests/fixtures/salmon.jsonl` utterance fixture into an
> isolated worker -> expect >=3 `topic_changed` events.

Not met. The salmon-fixture acceptance requires the MAD-lifted analyzer
+ debounce window; this pass doesn't implement those. Marked **partial**
pending CP2.

## Smoke verification

In-process round-trip with a `FakeLog` capturing two `manual_advance`
calls into `call_id="c1"`:

```
topic1: topic-introducing-need     prev: None                     seq: 1
topic2: topic-negotiating-quantity prev: topic-introducing-need   seq: 2
confidence: 1.0
```

Exercised: deterministic `topic_id` slugging, `prev_topic_id` threading,
envelope + payload pass Pydantic validation, injected log receives
sequenced envelopes, `start` / `stop` are no-ops.

## Decisions to record

None new from this pass. The stub inherits DEC-001 through DEC-007 from
WS-00 unchanged. DEC-004 (`subject == kind` invariant) and DEC-005
(`seq: int | None` on producer-side) are both exercised by
`manual_advance`.

One decision to file when the real worker lands (flagged so the CP2
pass doesn't re-invent it): whether `manual_advance` keeps
`topic-<slug(label)>` as the `topic_id` derivation or switches to a
uuid once the analyzer is running. Recommendation: keep the slug for
manual-advance (test-plan U-7 pins that shape); analyzer-emitted
topics can use whatever `reconcile_topics` assigns. Not filed here
because the real worker isn't written yet.

## Escalations

None. WS-00 deps green; WS-01 stub (day 0.5) requires only a structural
`append(envelope) -> int` which is trivially satisfiable.
