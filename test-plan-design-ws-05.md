# Test plan — Workstream WS-05 Topic projection + presenter override

## Workstream summary

WS-05 owns R-07: a `TopicProjectionWorker` that subscribes to a call's `utterance` events from WS-01, debounces them ~1–2s, pushes the rolling window through a lifted-from-MAD analyzer (`AnalyzerInputSnapshot` / `AnalyzerReply` / `TopicSummary` / `TopicShift` / `reconcile_topics` / `PromptPolicy.analyzer_prompt` — from `multi-agent-demo/src/mafia/{policies.py,workers.py}`), and emits `TopicChangedPayload` envelopes to the event log whenever `TopicShift.shifted == True`. The lift is re-keyed from `agent_id` to `call_id`; per-agent `AgentConfig` scaffolding is dropped. Sensitivity is exposed via **one** percentile-threshold knob (web-topic §A1 / §Notes).

WS-05 also owns the presenter-override endpoint `POST /calls/{id}/topic/manual-advance` body `{label: str}` — a demo-backstop that synchronously emits a `topic_changed` envelope (plan.md risk 7). This endpoint is the injection seam that lets WS-06 / WS-08 / WS-09 produce controlled topic events inside their own tests without running WS-05's analyzer.

**Upstream deps (tested as contract):** WS-00 `UtterancePayload` + `TopicChangedPayload` (frozen day 0); WS-01 `EventLogProtocol.append` + `wait_for_events(call_id, kind="utterance")` (stub at day 0.5 is fine).

**Downstream consumers (tested as regression):** WS-06 agent tick (reads `topic_changed` to drive next tick), WS-08 commit-loop (fires on every `topic_changed` — the load-bearing one), WS-09 dispatcher (re-renders per topic), WS-14/WS-15 topic label, WS-16 call-history timeline divider.

**Autonomy constraint for this plan:** the analyzer LLM is the one place non-determinism can creep in. Every layer below pins the LLM output either via replay (unit/contract), recorded fixture (mock contract), or temp=0 + seed + tolerant assertion on topic label from a fixed set (integration). No test in this plan waits for a human or a microphone.

---

## Unit tests

Pure-Python, no network, no LLM, no event bus. All fixtures are synthesized `AnalyzerReply` objects (or raw dicts that parse into them) so that `reconcile_topics` and the shift-detection gate are exercised without calling the analyzer.

**Location:** `cloud_server/tests/unit/test_topic_projection.py`.

### U-1 `reconcile_topics` idempotent on identical reply

Feed the worker a `previous = None` state and a single `AnalyzerReply` with one `TopicSummary(topic_id="topic-need", label="introducing need")`. Assert `reconcile_topics` returns a stable topic list with that id + label, no-op `message_topics`, and `memory_summary == {}`. Repeat the call with the same reply and `previous = first_snapshot.topics` — assert no new topic ids are generated (stable reuse).

### U-2 Shift detection: previous vs current dominant

Hand-construct two `AgentTopicSnapshot`-shaped fixtures with `dominant_topic_id="topic-need"` then `dominant_topic_id="topic-qty"`. Feed through the lifted `TopicShift` construction (same line as `workers.py:417`). Assert `TopicShift.shifted == True` and `previous_topic_id == "topic-need"` and `current_topic_id == "topic-qty"`. Repeat with both dominants equal → `shifted == False`.

### U-3 Debounce window suppresses sub-1s repeats

Instantiate the worker with a 1.5s debounce. Push five synthesized `UtterancePayload` events at `ts_ended = T+0, T+0.2, T+0.4, T+0.6, T+0.8`. Assert the analyzer is called at most once inside the first 1.5s window (spy on the `analyzer_input` builder via monkeypatch). Push one more at `T+1.6` → assert a second analyzer call.

### U-4 Percentile-threshold gate (sensitivity knob)

Seed the worker with a fixed 30-score rolling window of similarity scores drawn from `random.Random(42)`. Expose the percentile knob at COARSE (p=5) and FINE (p=25). For an incoming score at exactly p=10, COARSE must NOT flag a candidate shift; FINE must. Assert via a boolean return on the internal gate function. This confirms the single user-facing knob threads through correctly (web-topic §Sensitivity knob).

### U-5 Short-utterance filter

Push three `UtterancePayload` events: one with text `"yeah"` (1 word), one `"mhm right"` (2 words), one `"I need 15 pounds of salmon"` (6 words). Assert only the third lands in the segmentation buffer (the others stay in the transcript projection but not in the analyzer snapshot input). This pins web-topic §Gotchas "short-utterance noise" behavior.

### U-6 Minimum dwell rail

Set `minimum_dwell_seconds = 4`. Fire one synthetic shift at `T+0`, then present a second analyzer reply at `T+2` whose `dominant_topic_id` differs from the previous snapshot. Assert NO second `topic_changed` event is emitted. Advance to `T+4.1` and re-present → assert the event is emitted. Dwell is the safety rail (web-topic §Sensitivity knob — dwell is server-side, not exposed).

### U-7 Presenter-override shape

Unit test on the handler (using FastAPI `TestClient` but no analyzer). `POST /calls/test-call/topic/manual-advance` with `{"label": "closing"}` returns 200 synchronously. The handler invokes `EventLogProtocol.append` once with an envelope whose `kind == "topic_changed"`, `payload.label == "closing"`, and `payload.topic_id` deterministically derived from the label (e.g. `f"topic-{slug(label)}"`). Use an `InMemoryEventLog` from WS-01's stub — no analyzer, no debounce, purely synchronous.

**LLM dependency:** none. The analyzer is either monkeypatched or not reached.

---

## Contract tests

These pin the shapes crossing the WS-00 boundary and the WS-01 event-log boundary. Producer + consumer sides both exercised.

**Location:** `cloud_server/tests/contract/test_topic_projection_contract.py` (producer), `packages/dispatcher/tests/contract/topic.test.ts` (TS consumer surface used by WS-08/WS-09).

### C-1 Producer: `TopicChangedPayload` validates against `schemas.py`

Replay a recorded `AnalyzerReply` (see Autonomy notes) through the worker against an `InMemoryEventLog` with a validation subscriber that Pydantic-parses every appended envelope against `EventEnvelope` from WS-00. Assert:
- Every emitted envelope has `kind == "topic_changed"`.
- `payload` parses as `TopicChangedPayload` with `topic_id`, `label`, `prev_topic_id` (None on first shift), `confidence: float in [0,1]`.
- `call_id` is preserved end-to-end.
- No inline dict literals slip through (matches plan.md CP2 dry-run step 9: "assertion in the event-bus subscriber that Pydantic-parses each envelope and crashes loudly").

### C-2 Producer: presenter override emits an envelope matching WS-00

`POST /calls/{id}/topic/manual-advance` body `{"label": "negotiating quantity"}` → assert the appended envelope validates as `TopicChangedPayload`; `prev_topic_id` equals the last emitted `topic_id` for that call (or None if first).

### C-3 Consumer (WS-08 commit-loop mock): topic event triggers commit walk

Using a `@cactus/dispatcher/test-utils:createMockDispatcher` seeded with 2 staged calls and a `runCommitLoop` wired to a fake `reviewStagedCall`, publish a canned `topic_changed` envelope (loaded from `packages/api-types/fixtures/topic_changed_fixtures.json` — see Mock contract). Assert:
- The loop iterates exactly the staged calls whose `topic_id` matches the `prev_topic_id` on the event.
- Each staged call produces one `tool_committed` or `tool_discarded` envelope whose `staging_id` matches the original staged entry.
- If the fixture's `kind` is changed to anything other than `"topic_changed"`, the test crashes with a Zod parse error. (This is what makes "WS-05 changes the topic event shape → WS-08 fails loudly" concrete.)

### C-4 Consumer (WS-09 dispatcher): topic event updates `DispatcherState.topic`

Feed the same fixture file through `Dispatcher.ingest(envelope)` and assert `DispatcherState.topic` transitions to the new payload. A second load of the fixture that omits `confidence` (Zod strict mode) must fail the test.

### C-5 REST endpoint OpenAPI shape

Contract-snapshot the FastAPI OpenAPI for `POST /calls/{call_id}/topic/manual-advance`. Regenerate the snapshot whenever the route changes; CI diff is the review gate.

**LLM dependency:** C-1 replays a recorded `AnalyzerReply`; no live model call.

---

## Mock contract

### Fixture file: `packages/api-types/fixtures/topic_changed_fixtures.json`

Ship day 2 with 5 canonical entries corresponding to the salmon script boundaries. Each entry is a complete `EventEnvelope` JSON that both Python (`TopicChangedPayload`) and TS (`z.infer<typeof TopicChangedPayload>`) parse identically. Sample entries:
- `topic-introducing-need` (first shift; `prev_topic_id = null`, `confidence = 0.81`)
- `topic-negotiating-quantity` (second shift; `prev_topic_id = "topic-introducing-need"`)
- `topic-closing` (third shift)
- Plus one adversarial entry with an extra unknown field (Zod strict must reject — pins schema tightness).
- Plus one entry with `confidence = 0.0` to exercise low-confidence downstream rendering.

The WS-00 schema is the source of truth; this fixture is a **convenience** for WS-06/WS-08/WS-09 so they don't each hand-roll event literals.

### Injection path for downstream workstreams

Downstream tests inject `topic_changed` events two ways, both stable:

1. **REST path (preferred for WS-06, WS-08, WS-09, WS-14, WS-15):** call the WS-05 `POST /calls/{id}/topic/manual-advance` endpoint. This is the presenter-override, but it doubles as the canonical test injection: it is synchronous, requires no analyzer, and produces an envelope that is byte-for-byte identical to what the real analyzer would emit. WS-08 commit-loop tests use this to drive commit walks. WS-09 dispatcher integration tests use this to test topic-driven state transitions. The endpoint is mount-optional behind a `TESTING=1` env flag only if the team wants to restrict it in prod, but for the hackathon it is always on.

2. **Fixture-load path (for purely local TS tests with no server):** `import fixtures from '@cactus/api-types/fixtures/topic_changed_fixtures.json'` and pass one entry to the SUT. Used by WS-09 unit tests and WS-14/WS-15 Storybook-fed UI tests.

Because the `topic_changed` envelope shape is pinned in WS-00, WS-05 does not need to publish its own schema — but shipping the fixture still reduces coupling: downstream tests never have to know how to *generate* a valid envelope, only how to load one.

### Mocking the WS-01 event log for WS-05's tests

Use `cloud_server/events/stub.py:InMemoryEventLog` from WS-01's day-0.5 deliverable. All WS-05 unit and contract tests run against this stub — the `PersistentEventLog` SQLite path is exercised by WS-01's own tests, not here. WS-05 only assumes `EventLogProtocol`.

---

## Integration tests

**Location:** `cloud_server/tests/integration/test_topic_projection_salmon.py`.

WS-05 + WS-01 real, analyzer real (temp=0, see Autonomy notes), fed from `server/tests/fixtures/salmon.jsonl` — the WS-06 deliverable that lands day 1 (plan Phase 0.6). No WS-03/WS-06/WS-07 needed; the fixture replaces the STT front-end.

### I-1 Salmon fixture drives ≥3 topic_changed events

1. Spin up a FastAPI TestClient with WS-01's `PersistentEventLog` (temp SQLite file) and WS-05's `TopicProjectionWorker` started for `call_id = "salmon-test"`.
2. Replay `salmon.jsonl` utterance-by-utterance via `POST /calls/salmon-test/events` (WS-01's client-append endpoint). Simulate wall-clock with `asyncio.sleep(0.05)` between events so debounce windows actually fire.
3. Drain the event log (`GET /calls/salmon-test/events`) once the fixture is exhausted + a 3s settle window.
4. Assert `len(topic_events) >= 3`.
5. Assert the ordered labels (lowercased + fuzzy-matched against a whitelist) include at least one of each category: {introduce/need/want}, {negotiat/quantity/price/amount}, {close/thanks/done/confirm}. Tolerant assertion — the label can be any reasonable phrasing.
6. Assert each `topic_changed` lands within the expected positional band in the transcript (e.g. the "need→quantity" shift arrives after the "15 pounds" utterance ± 2 utterances of slack).

### I-2 Manual-advance interleaves cleanly with the analyzer

Replay the first N utterances of `salmon.jsonl` so the analyzer has emitted topic A. Fire `POST /calls/salmon-test/topic/manual-advance` with `label="manual-label"`. Assert the next envelope in the log is `topic_changed{label: "manual-label", prev_topic_id: <topic A>}`. Resume replay — assert the analyzer picks up with `prev_topic_id = "topic-manual-label"` on its next emission. This confirms manual-advance doesn't corrupt analyzer state.

### I-3 Sensitivity knob at COARSE vs FINE

Run I-1 twice, once with the percentile knob at COARSE (p=5) and once at FINE (p=25). Assert:
- COARSE emits ≥3 but ≤5 topic changes.
- FINE emits strictly more topic changes than COARSE.
- The COARSE set is a positional subset of FINE (every COARSE boundary appears in FINE within ±1 utterance).

### I-4 WS-01 durability round-trip

Start the test in I-1, kill the TestClient mid-replay, restart against the same SQLite file, resume replay. Assert no duplicate `topic_changed` seqs appear and the final count is unchanged. This is a WS-01 property but WS-05 depends on it — we catch regressions here.

**LLM dependency:** real, replayed — see Autonomy notes for the cassette policy.

---

## Acceptance test

Matches the workstreams.md acceptance signal verbatim:

> *Feed the `server/tests/fixtures/salmon.jsonl` utterance fixture (WS-06 deliverable) into an isolated worker — expect ≥3 `topic_changed` events at roughly the expected script positions. Manual-advance endpoint emits synchronously.*

**Command:** `pytest cloud_server/tests/acceptance/test_ws05_acceptance.py -q`.

**Location:** `cloud_server/tests/acceptance/test_ws05_acceptance.py`.

### A-1 Salmon ≥3 events

Identical to I-1 but tagged `@pytest.mark.acceptance` and run in CI as a blocking gate. Uses the recorded-LLM cassette path (see Autonomy notes) so it is hermetic.

### A-2 Manual-advance synchronous

Single API call, single assertion: `POST /calls/ws05-acc/topic/manual-advance` body `{"label":"demo-override"}` returns within 200ms and the event is present in `GET /calls/ws05-acc/events` immediately on the next call (no polling, no wait).

**Single-command runner:**

```
pytest cloud_server/tests/acceptance/test_ws05_acceptance.py -q
```

Exits 0 iff both A-1 and A-2 pass. No human, no mic, no network (cassette-backed LLM).

---

## Regression hooks

Two directions, both phrased so the test FAILS LOUDLY rather than silently.

### R-1 Upstream: WS-00 changes `TopicChangedPayload` → WS-05 fails loudly

- **Hook:** `cloud_server/tests/contract/test_topic_projection_contract.py::test_payload_schema_ids` imports `TopicChangedPayload` from `cloud_server.events.schemas` and asserts `set(TopicChangedPayload.model_fields.keys()) == {"topic_id","label","prev_topic_id","confidence"}`. If WS-00 adds, removes, or renames a field without coordinating, this test fails.
- **Hook:** I-1 / A-1 Pydantic-validate every appended envelope against `EventEnvelope`. A shape change that preserves keys but alters types (e.g. `confidence: str`) trips validation.
- **Hook:** `packages/api-types/fixtures/topic_changed_fixtures.json` is round-tripped through both Pydantic and Zod in `test_schemas_round_trip.py` (WS-00's test). If WS-00 diverges, that test fails and blocks merge — catching it *before* WS-05's suite runs.
- **Hook:** CI grep `scripts/no-inline-events.sh` (WS-00 deliverable) fails if any file under `cloud_server/projections/topic/` hand-rolls `{"kind": "topic_changed", ...}` outside of `schemas.py` — prevents WS-05 from forking the shape accidentally.

### R-2 Downstream: WS-05 changes the emitted topic event shape → WS-08 and WS-09 tests fail loudly

- **Hook:** `packages/dispatcher/tests/contract/topic.test.ts` (C-4) parses each `topic_changed` fixture with Zod-strict. If WS-05 starts emitting a field that's not in the WS-00 schema, the `topic_changed_fixtures.json` regenerator (`scripts/regen-topic-fixtures.ts` — generates fixtures by running WS-05 once and snapshotting) produces a file that fails Zod parse. CI diff on this file is the signal.
- **Hook:** `apps/mobile/src/agent/__tests__/commit_loop.spec.ts` (WS-08's suite) imports the same fixture file. A mismatched field trips its test runner, not just the WS-05 producer test — so even if WS-05's own tests were bypassed, the commit-loop regression catches it.
- **Hook:** `packages/dispatcher/src/__tests__/topic-dispatch.spec.ts` (WS-09's suite) asserts `DispatcherState.topic` has exactly the fields `TopicChangedPayload` declares. A superset or subset trips the assertion.
- **Hook:** `server/tests/integration/test_cp2_wire_integrity.py` (a WS-00-owned CI job) subscribes to the event bus during any CP2-level integration run and Pydantic-parses every envelope. A renegade shape from WS-05 crashes the CP2 green-light.

### R-3 Presenter-override REST contract

- **Hook:** `cloud_server/tests/contract/test_topic_projection_contract.py::test_openapi_snapshot` snapshots the OpenAPI for `POST /calls/{id}/topic/manual-advance`. If WS-05 changes the body, the snapshot diff surfaces in the PR.
- Downstream WS-08 / WS-09 tests that hit this endpoint (via injection path §Mock contract) fail loudly if the route, method, body schema, or response shape changes.

---

## Autonomy notes

The single source of non-determinism in WS-05 is the analyzer LLM call inside `AgentTopicAnalyzerWorker.run_step` (lifted from `multi-agent-demo/src/mafia/workers.py:381`). Every test layer pins this explicitly.

### Unit + Contract: replay recorded `AnalyzerReply` JSON

Don't call the LLM at all. The worker's analyzer invocation point is monkeypatched to return a pre-built `AnalyzerReply` loaded from `cloud_server/tests/fixtures/analyzer_replies/*.json`. The replies are hand-crafted during test authoring (one per topic boundary in the salmon script) and reviewed in code review — same pattern as `multi-agent-demo/src/mafia/runtimes/scripted.py` (which MAD itself uses for deterministic tests, per `workers.py:381` / `scripted.py:45` in the repo). This guarantees byte-for-byte deterministic `topic_changed` events from the unit + contract layers with zero network.

### Integration: temp=0 + fixed seed + tolerant label assertion

Integration uses a real analyzer call — but pinned for reproducibility:

- **Model call config:** `temperature=0, top_p=1, seed=42, max_tokens` bounded. The lifted `AgentTopicAnalyzerWorker` routes through `self.actors.analyzer`; we wire the integration test to a `ClaudeBackend` (or Haiku) with the config above. No randomness in sampling; no tool-use interleave.
- **Assertion tolerance:** the assertion is "topic label matches a fixed set" (I-1 step 5) — a fuzzy keyword whitelist, not an exact-string match. A seed-pinned temp=0 call still drifts across model minor versions; the whitelist absorbs that.
- **Confidence threshold:** `confidence >= 0.5` asserted on each emitted topic, not an exact value.
- **Cassette fallback:** the integration test has two modes: `INTEGRATION_LIVE=1` hits the real Anthropic endpoint; default reads from `cloud_server/tests/cassettes/salmon_analyzer.vcr.yaml` — a VCR-style recording captured once during test authoring. The cassette is the CI default; live mode runs only nightly. This avoids CI network flakiness (PRD §8 risk 5-adjacent) while keeping the option to refresh the recording when the underlying model/prompt changes.
- **Cassette refresh ritual:** `pytest -m ws05_integration --record-cassettes` re-records against live. Diff is reviewed in the same PR as any prompt / model change in WS-05.

### Acceptance: cassette-only, hermetic

A-1 / A-2 are marked `@pytest.mark.acceptance` and **never** call the live LLM. They replay the cassette. This makes the single-command acceptance run hermetic (no network, no API key, no rate limits) so it can run in every PR CI check, not just nightly.

### Dual-Gemma note for day 1

WS-05's tests do not exercise on-device Gemma — that is WS-06/WS-08's concern. WS-05 analyzer may be cloud Claude Haiku (simplest), or may be FunctionGemma via `/infer/llm` if we want on-device parity. This test plan assumes the former; switching to FunctionGemma only changes the cassette recording target, not the test structure.

### No-mic, no-human checklist

- All fixtures (`salmon.jsonl`, `analyzer_replies/*.json`, `topic_changed_fixtures.json`, `cassettes/*.yaml`) are file-on-disk, committed to git.
- No test in any layer requires a microphone, a browser tab, a phone, or a live WebRTC session.
- No test asks a human to press a key, say a word, or click presenter-override; presenter-override is tested via `httpx.AsyncClient.post()` only.
- The acceptance test is a single `pytest` invocation with no env-var prerequisites (the cassette file is the source of LLM truth).
