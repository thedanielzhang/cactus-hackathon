# `fixtures/events/` — pre-recorded utterance sequences (WS-06)

One `EventEnvelope{kind:"utterance"}` per line. Every line is emitted
by `scripts/gen_fixtures_ws06.py` via `model_dump_json()` on a validated
Pydantic `EventEnvelope`, so every row is guaranteed to parse back
cleanly in both Python (Pydantic — `cloud_server.events.schemas`) and
TypeScript (Zod — `@cactus/api-types`).

## Files

- `salmon.jsonl` — PRD §2 Demo A (buyer/seller salmon script). 8 turns.
  `call_id = "call_salmon_demo"`.
- `oncall.jsonl` — PRD §2 Demo B (on-call engineers). 9 turns.
  `call_id = "call_oncall_demo"`.

## `speaker` convention

WS-00's emit-path contract (see `workstreams.md §WS-00`) says each
client emits only its own `speaker:"self"` utterances; the peer side
receives the other client's envelope via event-bus fan-out but the
on-the-wire `speaker` value is whatever the originating client chose.

For a **single-client-view replay fixture** we must pick one side. Both
JSONL files here are rendered from **Alice's client's POV**:

| role (conversation) | `speaker` (wire) | why                                             |
|---------------------|------------------|-------------------------------------------------|
| Alice               | `"self"`         | Alice's mic produced it on Alice's client       |
| Bob                 | `"peer"`         | Bob's `self` envelope, rendered on Alice's side |

Consumers that need the mirror view (Bob's POV) should swap the labels
on read. No fixture regeneration is needed — the wire envelope is
identical either way; only the rendering choice differs.

## Regeneration

    PYTHONPATH=. python3 scripts/gen_fixtures_ws06.py

The generator calls `EventEnvelope.model_validate` on every emitted line
before writing, so a silent drift between the schemas and the fixture
is impossible — either the generator crashes or the fixture is valid.

## Who consumes these

- **WS-05 topic projection** (`test_topic_projection.py`) — feeds
  `salmon.jsonl` into a worker and asserts ≥3 `topic_changed` emissions
  at the expected script positions.
- **WS-09 dispatcher** (`packages/dispatcher/__tests__/dispatcher.test.ts`)
  — replays event-by-event into `Dispatcher`, asserts `DispatcherState`.
- **WS-14 iOS render** — Storybook loads the JSONL and renders the
  transcript pane.
- Any workstream blocked on WS-06 while Cactus / STT work is in flight
  (that's the whole point of Phase 0.6 in `plan.md`).

## Schema drift policy

If WS-00 renames or retypes `UtterancePayload` fields, regenerate
these fixtures from the new schema — do **not** hand-edit. The
generator is the authority; the JSONL is derived.
