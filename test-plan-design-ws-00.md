# Test plan — Workstream WS-00 Schema & contract backbone

## Workstream summary

WS-00 pins a single canonical set of typed payload schemas (R-27) shared between Python (`cloud_server/events/schemas.py` — Pydantic) and TypeScript (`packages/api-types/src/events.ts` — Zod), plus the `makeStagingId` helper, the REST request/response twins consumed by WS-04/11/13/15/16, and the day-0 workspace skeleton (pnpm workspace, version pins, fixture directory). It is the root of the DAG — no other workstream starts event-emitting or event-consuming work until WS-00 lands.

## Unit tests

All unit tests live in `packages/api-types/tests/unit/` (vitest, pure TS) and `cloud_server/tests/unit/` (pytest, pure Python). No I/O, no fixtures loaded from disk in these — inputs are inlined literals or objects built by small factories.

- **test_staging_id_is_deterministic** — `makeStagingId("call1","topic1","check_local_inventory",{item:"salmon"})` called twice returns identical 12-hex string. Assert `/^[0-9a-f]{12}$/` and `result1 === result2`. Input: literal args. No I/O.
- **test_staging_id_canonicalizes_args_key_order** — `makeStagingId(..., {a:1,b:2})` equals `makeStagingId(..., {b:2,a:1})`. Exercises canonical JSON serialization. No I/O.
- **test_staging_id_differs_on_topic_change** — Same call/tool/args across two topic_ids produce different staging_ids. Guards against the dashboard-correlation bug where a tool re-staged in a second topic would collide.
- **test_staging_id_python_ts_parity** — Hardcoded `(call_id, topic_id, tool, args)` 4-tuple exercised by `makeStagingId` in TS and `make_staging_id` in Python — both MUST return the same 12 hex chars. Implemented as two tests (one each side) that assert against the same literal constant (e.g. `"e3b0c44298fc"`); constant pinned in `packages/api-types/fixtures/staging_ids.json`. No I/O.
- **test_envelope_kind_is_literal_union** — Attempt to construct `EventEnvelope(kind="bogus", ...)` both in Python (Pydantic `ValidationError`) and in TS (`Zod.ZodError`). Assert the error surfaces the 8-kind union. No I/O.
- **test_envelope_subject_equals_kind_invariant** — Pure function `assert_subject_matches_kind(envelope)` rejects envelopes where `subject != kind`. Invariant from WS-00 schema definition.
- **test_utterance_payload_speaker_enum** — `speaker: "bystander"` rejected; `"self"` and `"peer"` accepted. No I/O.
- **test_utterance_payload_ts_ordering** — Helper `validate_utterance(payload)` asserts `ts_ended >= ts_started`. Literal inputs, no I/O.
- **test_tool_staged_kind_enum** — `kind: "network"` rejected; `"local"` and `"cloud"` accepted. No I/O.
- **test_tool_result_status_enum** — `status: "pending"` rejected; `"ok"` and `"error"` accepted. No I/O.
- **test_call_ended_reason_enum** — Only `"hangup"|"error"|"timeout"` accepted. No I/O.
- **test_rest_response_shape_userout** — Construct `UserOut(id="alice", display_name="Alice")` in Pydantic; same literal parses via Zod `UserOut`. Round-trip assertion on literal. No I/O.
- **test_payload_discriminator_picks_right_variant** — Given envelope with `kind: "tool_staged"` and a valid `ToolStagedPayload` payload, the discriminated-union resolves to `ToolStagedPayload`, not `UtterancePayload`. Guards against discriminator regression. No I/O.
- **test_no_extra_fields_allowed** — Each Pydantic model uses `model_config = ConfigDict(extra="forbid")`; each Zod schema uses `.strict()`. Pass an extra `"injected":"foo"` field; assert rejection. Guards against silent drift where a producer adds an undocumented field.

## Contract tests (this workstream's outputs)

WS-00 publishes five output groups. Each gets a producer-side test (does this file produce the spec shape?) AND a consumer-side test (does a consumer that imports this shape actually parse the spec fixture?). Schema sources cited exactly.

### 1. `EventEnvelope` with `kind` discriminator

**Producer-side (Python)** — `cloud_server/tests/contract/test_envelope_producer.py`
- Source: `cloud_server/events/schemas.py:EventEnvelope` (the Pydantic class).
- For each of the 8 `kind` values, construct a valid envelope + payload combination in-code; `model_dump_json()`; assert the resulting JSON validates against a pinned JSON schema dumped to `packages/api-types/fixtures/envelope.schema.json` (generated from Pydantic at build time).
- Assert required fields present: `event_id, call_id, kind, subject, ts, payload`. Assert optional-with-default: `seq=None`, `correlation_id=None`, `causation_id=None`.

**Producer-side (TS)** — `packages/api-types/tests/contract/envelope.producer.test.ts`
- Source: `packages/api-types/src/events.ts:EventEnvelope` (the Zod schema + `z.infer` type).
- Same 8-kind construct-then-serialize loop; assert output JSON matches the Python-produced fixture byte-for-byte after both are passed through a canonical JSON sort (deterministic key ordering + 2-space indent).

**Consumer-side (Python)** — `cloud_server/tests/contract/test_envelope_consumer.py`
- Load `packages/api-types/fixtures/events.json` (canonical fixture, one example per kind).
- For each fixture, `EventEnvelope.model_validate_json(fixture_bytes)` succeeds; `envelope.kind` is the expected literal; `envelope.payload` is the correct payload subclass.

**Consumer-side (TS)** — `packages/api-types/tests/contract/envelope.consumer.test.ts`
- Load same `fixtures/events.json`.
- `EventEnvelope.parse(fixtureObj)` succeeds; discriminated-union narrowing yields the correct payload type at type level (tsc test via `expectTypeOf`).

### 2. 8 payload schemas

For each of `UtterancePayload, TopicChangedPayload, ToolStagedPayload, ToolCommittedPayload, ToolDiscardedPayload, ToolResultPayload, CallStartedPayload, CallEndedPayload`:

**Producer-side** (both languages): construct a valid payload; serialize; assert shape matches `fixtures/events.json` entry.

**Consumer-side** (both languages): parse the fixture entry; assert enum-valued fields (e.g. `speaker`, `kind`, `status`, `reason`) narrow to the declared literal types; assert required fields are present and typed correctly.

Concrete file: `cloud_server/tests/contract/test_payloads_{utterance,topic_changed,tool_staged,tool_committed,tool_discarded,tool_result,call_started,call_ended}.py` (8 files, mirrored in TS under `packages/api-types/tests/contract/payloads/`).

Schema source paths:
- Python: `cloud_server/events/schemas.py` — one class per payload.
- TS: `packages/api-types/src/events.ts` — one `z.object(...)` per payload + `z.infer` export.

### 3. Cross-language round-trip

**`cloud_server/tests/contract/test_round_trip.py`** — for each fixture:
1. Load JSON bytes from `packages/api-types/fixtures/events.json`.
2. Parse in Python (`EventEnvelope.model_validate_json`).
3. Serialize (`model_dump_json`).
4. Run a subprocess: `pnpm --filter api-types exec tsx scripts/roundtrip.ts <json>` which parses with Zod and re-emits canonical JSON on stdout.
5. Parse stdout back into Python.
6. Assert the final Python object is `==` to the original and the final JSON (after canonical-key-sort) is byte-identical to the original.

Subprocess is deterministic (no LLM, no network). Runtime: ~300ms per fixture × 8 fixtures = <3s total.

### 4. `makeStagingId` helper

**Producer-side (TS)** — `packages/api-types/tests/contract/staging_id.producer.test.ts`
- Source: `packages/api-types/src/staging.ts:makeStagingId`.
- Hardcoded `(call_id, topic_id, tool, args)` fixtures in `packages/api-types/fixtures/staging_ids.json`; assert output matches pinned expected hex.

**Producer-side (Python)** — `cloud_server/tests/contract/test_staging_id_producer.py`
- Source: `cloud_server/events/staging.py:make_staging_id`.
- Same fixtures; same expected hex; same assertion.

**Consumer-side (cross-language parity)** — `cloud_server/tests/contract/test_staging_id_parity.py`
- Subprocess `pnpm --filter api-types exec tsx scripts/staging_id.ts <args>`; assert stdout equals Python `make_staging_id(...)` for each fixture tuple. Guards against a canonicalization bug creeping in on either side.

### 5. REST request/response twins (consumed by WS-04, 11, 13, 15, 16)

Shapes live in `packages/api-types/src/rest.ts` (Zod) and `cloud_server/api/models.py` (Pydantic). Minimum set pinned at WS-00:
- `UserOut`, `ContactOut`, `ContactIn`, `UserToolConfigOut`, `UserToolConfigIn`, `ToolCatalogEntry`, `CallSummary`, `CallDetail`, `EventAppendRequest`, `EventAppendResponse`, `SignalingMsg` union, `LlmCompleteRequest`, `LlmCompleteResponse`, `SttWsOpenMessage`, `SttPartial`.

**Producer-side (Python)** — `cloud_server/tests/contract/test_rest_models_producer.py`
- For each model, construct a valid instance; serialize; assert against `packages/api-types/fixtures/rest_<name>.json`.

**Producer-side (TS)** — `packages/api-types/tests/contract/rest.producer.test.ts`
- Construct via Zod schema; same fixture assertion.

**Consumer-side** (both languages) — parse the fixture; assert field types narrow correctly. One test per model.

## Mock contract (what this workstream PROVIDES to dependents)

WS-00 ships these fixture/stub files day 0, committed in the same PR as the schemas. Dependents consume them by relative import or fetch.

**Path: `packages/api-types/fixtures/events.json`**

Canonical corpus — ONE example per event kind (8 entries) plus 3 salmon-demo sequence entries. Content example:

```json
[
  {
    "event_id": "01H8KQWZXN2P3M4V5R6S7T8U9W",
    "call_id": "call_demo_salmon_001",
    "kind": "utterance",
    "subject": "utterance",
    "seq": 1,
    "ts": "2026-04-19T10:00:00.123Z",
    "correlation_id": null,
    "causation_id": null,
    "payload": {
      "speaker": "self",
      "text": "Hey, I need salmon for tomorrow.",
      "confirmed": true,
      "ts_started": "2026-04-19T10:00:00.000Z",
      "ts_ended": "2026-04-19T10:00:02.500Z"
    }
  },
  {
    "event_id": "01H8KQWZXN2P3M4V5R6S7T8U9X",
    "call_id": "call_demo_salmon_001",
    "kind": "tool_staged",
    "subject": "tool_staged",
    "seq": 2,
    "ts": "2026-04-19T10:00:03.000Z",
    "payload": {
      "staging_id": "a3f2b1c4d5e6",
      "tool": "check_local_inventory",
      "args": {"item": "salmon"},
      "rationale": "Buyer expressed need for salmon; check inventory before quoting.",
      "kind": "local"
    }
  }
  /* + 6 more: topic_changed, tool_committed, tool_discarded, tool_result, call_started, call_ended */
]
```

Dependents import this via:
- Python: `json.load(open("packages/api-types/fixtures/events.json"))` in `cloud_server/tests/conftest.py` → `pytest.fixture def canonical_events()`.
- TS: `import events from "@cactus/api-types/fixtures/events.json"` (workspace package export).

**Path: `packages/api-types/fixtures/staging_ids.json`**

```json
[
  {"call_id":"call_demo_salmon_001","topic_id":"topic_intro","tool":"check_local_inventory","args":{"item":"salmon"},"expected":"a3f2b1c4d5e6"},
  {"call_id":"call_demo_salmon_001","topic_id":"topic_close","tool":"update_local_todo","args":{"item":"buy salmon","status":"done"},"expected":"b9e4a2d1f7c3"}
]
```

Expected hex values pinned once the day-0 implementation runs — any change to the canonicalization logic will break every consumer's test in lockstep.

**Path: `packages/api-types/fixtures/rest_<model>.json`**

One file per REST model (14 files) with a hand-authored valid example. Consumed identically by Python + TS.

**Path: `packages/api-types/fixtures/salmon.events.jsonl`**

Newline-delimited envelope sequence for the salmon demo (~20 envelopes). Used by WS-05 (topic projection), WS-06 (staging heuristic), WS-09 (dispatcher replay), WS-14/15 (UI replay). Full envelopes, not bare payloads, so dependents exercise the parse path. This file is authored by WS-00 (format) and content-completed by WS-06 (salmon transcript text) on day 1 — WS-00 ships the skeleton day 0 with 3 seed entries so WS-09/14/15 can unblock.

**Path: `cloud_server/events/schemas.py`** and **`packages/api-types/src/events.ts`**

The schemas themselves. Dependents import the classes/schemas directly:
- Python: `from cloud_server.events.schemas import EventEnvelope, UtterancePayload, ...`
- TS: `import { EventEnvelope, UtterancePayload, makeStagingId } from "@cactus/api-types"`

**Path: `scripts/no-inline-events.sh`**

CI grep script that fails if any repo file outside the two schema files contains `kind: "utterance"` (or any of the other 7 kinds) as an inline object literal. Protects the "single source of truth" invariant from regressing.

## Integration tests

WS-00 has no runtime behavior of its own — integration tests here are schema-propagation tests (real WS-00 + stub consumer) to verify that when a dependent workstream uses WS-00 schemas end-to-end, nothing melts.

| # | What's real | What's mocked | Assertion | Runtime |
|---|---|---|---|---|
| I-1 | WS-00 schemas + `InMemoryEventLog` (WS-01 stub shipped day 0.5) | Clients | Append each of the 8 canonical fixture envelopes; `wait_for_events` replays them in seq order and each round-trips through `EventEnvelope.model_validate`. | <500ms |
| I-2 | WS-00 Zod schemas (TS) + WS-00 Pydantic schemas (Python) + a tiny FastAPI `TestClient` server mounting a single `POST /calls/:id/events` + `GET /calls/:id/events` handler backed by the `InMemoryEventLog` stub | No WebRTC, no real WS-01 SQLite | TS client (run via `tsx`) posts each of the 8 fixtures as JSON; server parses with Pydantic; GET returns the list; TS parses with Zod. Assert every fixture round-trips bidirectionally through HTTP. | <2s |
| I-3 | WS-00 + WS-09 dispatcher stub (`createMockDispatcher`) | No real dispatcher logic beyond `useSyncExternalStore` subscription | Feed `salmon.events.jsonl` through the mock dispatcher; assert the final `DispatcherState` matches a pinned expected-state fixture. Guards the WS-00→WS-09 seam. | <1s |
| I-4 | WS-00 schemas + the `no-inline-events.sh` CI grep | Whole repo checkout | After every implementer branch lands, the grep must pass — fails the test if any producer slipped an inline literal past review. | <1s |

I-1 and I-3 run at <2s so they go in the regression suite. I-2 uses a subprocess (tsx) so its startup overhead pushes it to the edge — budget it at 2s ceiling; if it exceeds, split the TS leg into its own test suite run by CI outside the main regression hook.

## Acceptance test

Single command an implementation agent runs to know WS-00 is done:

```bash
pnpm --filter api-types test && \
pytest cloud_server/tests/ -k "schemas or round_trip or staging_id or rest_models" && \
bash scripts/no-inline-events.sh
```

Passes iff: (a) all TS contract + unit tests green; (b) all Python schema/round-trip/staging_id/REST-model tests green; (c) no inline event kind literals exist outside `schemas.py` and `events.ts`.

This maps directly to the WS-00 acceptance signal in `workstreams.md` §WS-00: "pytest cloud_server/tests/test_schemas_round_trip.py and pnpm --filter api-types test both pass; a fixture envelope encodes in Python, parses in TS, re-encodes, parses back in Python — byte-identical. scripts/no-inline-events.sh CI grep fails on any kind: "utterance" outside the two schema files."

## Regression hooks

Global regression suite (runs on every PR from any workstream) includes:

- ALL unit tests (fast, deterministic, no I/O) — catches regressions when any workstream refactors a shared helper.
- ALL contract tests — this is the load-bearing suite: when WS-05 changes `TopicChangedPayload` or WS-09 changes `ToolStagedPayload`, contract tests break here in a single obvious file.
- Acceptance test (the single command above).
- Integration I-1 (<500ms), I-3 (<1s), I-4 (<1s).
- Integration I-2 is borderline at ~2s. Include it if `time pnpm test` shows I-2 < 2.0s on the CI machine; otherwise move to a "slow" tier that runs on main pushes only.

Explicitly NOT in regression: nothing — WS-00 has no slow tests.

The regression hook is what makes WS-00 do its job: when WS-06 decides the utterance shape should get a new `confidence` field, the producer-side Python test in `test_payloads_utterance.py` fails because the fixture doesn't contain it, forcing WS-06 to open a PR to WS-00 first, fixture-update second, consumer-update third. No silent drift.

## Autonomy notes

WS-00 is uniquely autonomy-friendly because it has zero runtime dependencies on LLMs, audio, WebRTC, or external APIs. Every test is deterministic-by-construction.

- **No LLM calls.** Nothing in WS-00 invokes Cactus, Claude, OpenAI, or any inference endpoint. The "staged call" fixtures in `events.json` are hand-authored JSON objects, not LLM outputs. No replay needed because there's nothing to replay.
- **No audio.** The `UtterancePayload` fixtures carry literal text strings; there is no WAV, no PCM, no microphone. When a downstream test (WS-06 dispatcher replay) needs a "transcript," it reads `salmon.events.jsonl` — a pre-authored, deterministic sequence of envelope objects, not audio.
- **No WebRTC.** `SignalingMsg` is typed but WS-00 never opens a peer connection. Tests construct `SignalingMsg` instances from object literals.
- **No external APIs.** No Google, no OAuth, no Sheets. WS-00 tests touch only local files (fixture JSON) and subprocess `tsx` (for the cross-language round-trip), both deterministic.
- **Cross-language round-trip subprocess.** `scripts/roundtrip.ts` is a 20-line script that reads JSON from argv/stdin, parses with Zod, re-emits canonical JSON. It's deterministic: same input → same output, no clock, no random, no I/O besides stdin/stdout. Agent runs `pnpm install` once before the test suite to ensure `tsx` is on PATH.
- **Time-dependent fields.** `ts`, `ts_started`, `ts_ended` in fixtures are pinned ISO 8601 strings (e.g. `"2026-04-19T10:00:00.123Z"`). Tests do NOT call `datetime.now()` or `Date.now()`; they pass fixture timestamps through unchanged. This eliminates flakiness on slow CI runners.
- **UUID-like fields.** `event_id` in fixtures is a pinned ULID-shaped string (e.g. `"01H8KQWZXN2P3M4V5R6S7T8U9W"`). Tests do NOT generate new IDs; they use the fixture values.
- **No human verification anywhere.** There are no "ear test" or "looks right" assertions. Every test is `assert lhs == rhs` against either a fixture, a pinned constant, or a byte-for-byte round-trip.
- **Subprocess determinism.** `pnpm --filter api-types test` and `pytest cloud_server/tests/` both run to completion without prompts, without network (offline CI friendly after `pnpm install` / `pip install -e .`), and with stable exit codes. An agent checks `$?` to decide pass/fail.
- **CI parity.** The single acceptance command is the same command the human demo-runner types locally. No agent-only path, no human-only path.
