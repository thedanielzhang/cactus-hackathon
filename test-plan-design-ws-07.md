# Test plan — Workstream WS-07 Inference proxy + desktop STT server

## Workstream summary

WS-07 wraps the Cactus Python runtime in FastAPI so the desktop client has observable parity with iOS on-device inference. It owns three endpoints:

- `POST /infer/llm` — one-shot LLM completion. Accepts the exact `{messages, options, tools}` shape that `sample/sample-app/src/lib/localAnalysis.ts:buildLocalAnalysisRequest` posts through `CactusLM.complete()` on iOS. Returns the exact `CactusLMCompleteResult` shape (`response, functionCalls?, thinking?, timeToFirstTokenMs, totalTimeMs, confidence?, cloud_handoff?`) so the desktop client can reuse iOS's `extractLocalAnalysis` pipeline unchanged. Warmed FunctionGemma-270M-IT at lifespan; global `asyncio.Lock`; fallback to `sample-server/sample_server/backends.py:ClaudeBackend`.
- `POST /infer/stt` — non-streaming WAV/PCM fallback keyed by `{call_id, speaker, stream_id}`; returns one `{confirmed, pending, confidence}` per call.
- `WS /infer/stt/ws` — streaming STT (R-25). First frame JSON `{call_id, speaker, stream_id, sample_rate}`; subsequent frames Int16 PCM @ 16kHz mono; per-chunk replies `{confirmed, pending, confidence}` within ~300ms; on segment finalization the server-side code invokes WS-01's `PersistentEventLog.append` directly (in-process, **not** an HTTP call back to itself) with an `UtterancePayload{speaker:"peer"}`.

Upstream: WS-00 pins the LLM request/response Zod/Pydantic twins in `packages/api-types/src/infer.ts` and all event payload shapes (`UtterancePayload`, etc.); WS-01 exports `EventLogProtocol.append`. Downstream: WS-06 (iOS) only consumes WS-07's LLM fallback for cloud handoff; WS-15 (desktop parity client) is the real consumer of both endpoints.

Constraints pervasive to this plan:
1. **Autonomous only.** No human speaks into a mic in any automated test. STT fixtures are WAV files on disk, read, resampled to 16kHz mono Int16 PCM, and piped into the WebSocket frame-by-frame. LLM tests either replay a captured `CactusLMCompleteResult` JSON fixture against a monkey-patched backend, or invoke the real FunctionGemma dylib with `temperature:0, topK:1, forceTools:true` against a fixed transcript and compare to a canonical fixture.
2. **Regression coupling.** WS-07's own tests break intentionally when WS-00 edits `packages/api-types/src/infer.ts` or any payload schema — every unit/contract/acceptance test imports the shared Pydantic model and must fail loudly when the wire shape drifts. Symmetrically, WS-06 and WS-15 have consumer tests that pin the `/infer/stt/ws` first-frame schema and per-chunk reply shape; if WS-07 renames a field, those consumer tests fail in CI before WS-07 merges.

---

## Unit tests

Location: `cloud_server/tests/test_infer_unit.py` (pure Python, no Cactus dylib, no network). Run in <3s on CI.

### LLM request/response validators
- `test_llm_request_accepts_ios_fixture` — load `cloud_server/tests/fixtures/llm_request_ios.json` (captured verbatim from a real iOS run, structurally equal to what `buildLocalAnalysisRequest` emits: `{messages:[{role:'system',content:'/no_think...'},{role:'user',...}], options:{temperature:0, topK:1, maxTokens:160, stopSequences:['<start_function_response>','<|im_end|>','<end_of_turn>'], forceTools:true, telemetryEnabled:false, enableThinking:false}, tools:[...]}`) into the Pydantic `CactusLMCompleteRequest` imported from `cloud_server/inference/schemas.py`. Assert `.model_validate(payload)` passes and round-trips to `.model_dump()` byte-identically.
- `test_llm_request_rejects_missing_tools` — drop `tools`, expect `ValidationError` on `tools` required.
- `test_llm_request_rejects_wrong_stop_sequences_type` — `stopSequences:"string"` must fail (strict list).
- `test_llm_response_matches_cactus_shape` — Pydantic `CactusLMCompleteResult` validates `cloud_server/tests/fixtures/llm_response_recorded.json` captured from a real FunctionGemma run; optional fields `functionCalls`, `thinking`, `confidence`, `cloud_handoff` all accept `None`.

### Session map logic for `/infer/stt/ws`
- `test_session_map_keyed_by_stream_id` — open two fake sessions with `{call_id:"c1", speaker:"self", stream_id:"s1"}` and `{call_id:"c1", speaker:"peer", stream_id:"s2"}`; assert the `SessionRegistry` dict has two disjoint entries.
- `test_session_map_rejects_duplicate_stream_id` — re-opening the same `stream_id` returns the existing handle or raises `DuplicateStreamError` (we prefer raise — simpler).
- `test_session_close_releases_handle` — after `close(stream_id)`, the map has no entry and subsequent lookup raises `UnknownStreamError`.

### WAV → Int16 PCM chunking
- `test_wav_to_pcm16_16k_mono` — load `cloud_server/tests/fixtures/audio/salmon_15_pounds.wav` (a 2-3s WAV at 48kHz stereo synthesized once from TTS during fixture setup, or a hand-recorded clip committed to the repo), run the harness helper `wav_to_int16_pcm(path, target_sr=16_000, mono=True) -> bytes`, assert output length matches `num_samples * 2` bytes and the sample rate metadata is discarded in the raw-bytes output.
- `test_chunk_into_frames_500ms_at_16k` — given a 3-second PCM buffer (96_000 samples), `chunk_pcm(buf, frame_samples=8_000)` yields 6 frames of exactly 8_000 samples (16_000 bytes) with no truncation; the last partial frame is zero-padded to 8_000 samples.
- `test_chunk_preserves_byte_order` — PCM16LE only; pack first sample as known value `0x1234`, assert the first two bytes of the first chunk are `0x34 0x12`.

### Per-session lock handling
- `test_per_session_lock_serializes_same_stream` — spin two `asyncio.create_task` coroutines calling the (mock) `decode_chunk(stream_id="s1", pcm=b"...")` concurrently. Instrument the mock to record `(enter, exit)` wall-clock; assert no overlap for the same `stream_id`.
- `test_per_session_lock_parallel_different_streams` — same test with `stream_id="s1"` and `stream_id="s2"`; assert overlap IS observed (the lock is per-session, not global).
- `test_llm_global_lock_serializes_all_calls` — LLM handle uses a single `asyncio.Lock` at module scope; two simultaneous `/infer/llm` requests must serialize. Test against a stubbed `LlmEngine` that sleeps 50ms.

All unit tests monkey-patch `cloud_server.inference.cactus_bindings` so no dylib load is attempted.

---

## Contract tests

Location: `cloud_server/tests/test_infer_contract.py`. Uses FastAPI `TestClient` + `starlette.testclient.WebSocketTestSession`. Cactus engines replaced with deterministic stubs (see Mock contract section).

### `/infer/llm` producer contract
- `test_llm_accepts_exact_ios_request_shape` — `TestClient.post("/infer/llm", json=<fixture>)` where `<fixture>` is the **unmodified** captured JSON body from iOS (`llm_request_ios.json`). Expect 200. Assert the response body, after Pydantic parse with `CactusLMCompleteResult`, has the keys `{response, functionCalls, thinking, timeToFirstTokenMs, totalTimeMs, confidence, cloud_handoff}` — with optional fields allowed to be `None` but the keys present in the dict.
- `test_llm_response_feeds_extractLocalAnalysis_unchanged` — cross-language round-trip: take the response JSON, write to `packages/api-types/test-fixtures/llm_response.json`, then run `pnpm --filter api-types test -- llmResponseParses.test.ts` which imports the Zod schema from `packages/api-types/src/infer.ts` and parses the fixture. Both sides green = shape agreement. (CI job runs the pytest and the pnpm test; if either fails the PR blocks.)
- `test_llm_rejects_drift` — post a request with `options.temperature: "0"` (string instead of number). Expect 422; error body mentions `temperature`.

### `/infer/stt/ws` producer contract
- `test_ws_first_frame_schema` — connect `TestClient` WebSocket to `/infer/stt/ws`, send `{"call_id":"c1","speaker":"peer","stream_id":"s1","sample_rate":16000}` as text. Server must reply with a `{type:"session_open", stream_id:"s1"}` ack (no transcript yet). Sending a malformed first frame (missing `sample_rate`) closes the connection with code 1008.
- `test_ws_chunk_reply_shape` — after opening, send a 500ms PCM frame (8_000 samples × 2 bytes) as binary. Server reply is JSON text: validate against Pydantic `PartialTranscript` schema `{confirmed: str, pending: str, confidence: float}`. Field names are non-negotiable — rename drift = consumer test failure.
- `test_ws_finalization_writes_utterance_via_ws01` — monkey-patch `cloud_server.events.PersistentEventLog.append` with a `MagicMock`. Drive a full fixture through the WS so the decoder reaches a segment boundary; assert `append.call_args` holds an `EventEnvelope` whose `kind == "utterance"`, `payload.speaker == "peer"`, `payload.text` non-empty, `payload.confirmed is True`. Crucially, assert this is an in-process call (not via `httpx`/`TestClient`) — the fact that the mock is on `PersistentEventLog.append` and not on the REST route is the contract.

### `/infer/stt/ws` consumer contract (cross-workstream)
- `packages/api-types/test/infer-ws-contract.test.ts` — a tiny TS test that imports the Zod schema for the first-frame and per-chunk reply, loads the pytest-generated fixture (same JSON bytes server emitted in `test_ws_chunk_reply_shape`), parses successfully. Fails if WS-07 renames `confirmed`/`pending`/`confidence` or changes the first-frame key set.

---

## Mock contract

Location: `cloud_server/inference/stub.py`. Imported via a FastAPI dependency override when the env var `CACTUS_HACK_USE_STUB=1` is set; WS-15 always sets this in its CP2-phase dev loop so it can exercise the real HTTP/WS surfaces without the dylib.

### Stub contents
- `StubLlmEngine.complete(request: CactusLMCompleteRequest) -> CactusLMCompleteResult` — returns a canned payload with `response: '{"tool":"check_local_inventory","args":{"item":"salmon"}}'`, a fabricated `functionCalls:[{"name":"stage_calls","arguments":{...}}]`, `timeToFirstTokenMs: 50`, `totalTimeMs: 120`, `confidence: 0.92`, `cloud_handoff: false`. Payload is committed as `cloud_server/tests/fixtures/llm_response_stub.json` so the contract test and the stub stay in sync.
- `StubSttEngine.stream(stream_id, pcm_chunks) -> AsyncIterator[PartialTranscript]` — state machine keyed by `(stream_id, chunk_index)`:
  - Chunks 1–3: `{confirmed: "", pending: "I need", confidence: 0.4}`, `{..., pending: "I need 15", 0.6}`, `{..., pending: "I need 15 pounds", 0.78}`.
  - Chunk 4: `{confirmed: "I need 15 pounds of salmon", pending: "", confidence: 0.97}` — triggers finalization-append path.
  - Subsequent chunks idle with `{confirmed:"", pending:"", confidence:0.0}` until the session is closed.

The canned tokens are shaped like Moonshine output (lowercase-leaning, no trailing punctuation) so the transcript a consumer sees is realistic even without the model. The LLM tokens are shaped like FunctionGemma's post-processed `functionCalls` array (Cactus Python SDK already decodes `<start_function_call>...<end_function_call>`).

### Where WS-15 uses it
- `apps/desktop/src/test/ws07-stub.spec.ts` — boots the FastAPI app with `CACTUS_HACK_USE_STUB=1` via a child-process test harness (or hits a pre-started stub server). Drives the desktop `AudioWorkletNode → WebSocket` pipeline against it, asserts the transcript pane eventually shows "I need 15 pounds of salmon". This is WS-15's CP2 acceptance — WS-07 supplies the stub, WS-15 is the tester.
- CI wiring: `.github/workflows/ws07.yml` publishes the stub config and fixture JSON as artifacts; WS-15's workflow downloads them so WS-15 can develop against the stub without any pytest execution.

---

## Integration tests

Location: `cloud_server/tests/test_infer_integration.py`. Runs with the real Cactus dylib IF `CACTUS_DYLIB_PRESENT=1` is exported in CI; otherwise falls back to the stub (documented per test below). Mandatory on the dev demo machine, optional on Linux CI.

### WS-07 + WS-01 (real event log)
- `test_finalization_writes_real_utterance_row` — boots FastAPI with `PersistentEventLog` backed by an ephemeral SQLite (`tmp_path / "events.db"`). Stream the salmon WAV through `/infer/stt/ws` using a Python websockets client. On session close, assert `sqlite3` query `SELECT payload FROM events WHERE call_id=? AND kind='utterance'` returns exactly one row and the JSON payload parses as `UtterancePayload{speaker:"peer", text contains "salmon", confirmed: True}`.
- `test_finalization_seq_monotonic_with_call_lifecycle` — pre-seed the event log with a `call_started` envelope at seq=1; stream WAV; after finalization, the `utterance` row lands at seq=2. Uses WS-01's real `PersistentEventLog.append` to exercise the lock.
- Takes the **stub STT** path if dylib absent (chunk 4 of the stub triggers finalization deterministically).

### WS-07 + WS-00 (schema validation)
- `test_llm_request_rejects_post_ws00_drift` — a parametrized regression harness: for every *historically* valid iOS request JSON in `cloud_server/tests/fixtures/llm_request_archive/`, assert `/infer/llm` accepts it today. If WS-00 renames a field in `infer.ts`, this whole test file fails with a clear "WS-00 changed `options.stopSequences` — every archived iOS request now rejects" message; both workstream owners see the break and coordinate a cut.
- `test_ws_session_open_matches_wso0_schema` — the first-frame Pydantic model in WS-07 MUST be `from cloud_server.events.schemas import SttSessionOpen` (defined in WS-00). If WS-00 removes a field, `from` import fails; if it renames a field, the contract test above detects it.

### WAV fixture streamed via Python WebSocket client (~300ms partial latency)
- `test_partial_transcript_within_300ms` — uses `websockets.connect("ws://.../infer/stt/ws")` from pytest. Sends the first 500ms PCM frame, starts a `time.perf_counter()` stopwatch, awaits the first text reply, asserts `elapsed_ms < 300` with an additional tolerance of 150ms if `SLOW_CI=1` env is set. Real Moonshine-base if dylib present; stub otherwise (stub sleeps 30ms to simulate). This test is the R-25 acceptance knife.
- `test_full_wav_produces_expected_confirmed_transcript` — end-to-end: pipe all chunks of `salmon_15_pounds.wav`, collect all `PartialTranscript` replies, assert the final `confirmed` transcript (case-insensitive, punctuation-stripped) matches the fixture `expected_transcript.txt`. Small-tolerance comparison via `difflib.SequenceMatcher.ratio() > 0.92` to absorb Moonshine nondeterminism.

### Real `/infer/llm` against recorded output
- `test_llm_temp0_force_tools_matches_recorded_function_calls` — real FunctionGemma only (skipped if dylib absent). POST the canonical iOS request fixture (the transcript is a fixed salmon-script slice); assert the returned `functionCalls[0].name == "stage_calls"` (or whichever tool name WS-07/WS-06 settle on) and `arguments.tool == "check_local_inventory"`. `temperature:0, topK:1, forceTools:true` give us enough determinism to assert the tool choice; we do NOT assert on exact `rationale` text (not deterministic across dylib rebuilds).

---

## Acceptance test

The two workstreams.md bullets are rewritten as pytest-asyncio tests in `cloud_server/tests/test_stt_ws.py` + `cloud_server/tests/test_infer_llm.py`:

### `pytest cloud_server/tests/test_infer_llm.py::test_curl_equivalent`
Replaces the `curl -X POST /infer/llm -d '@llm_fixture.json'` line. Uses FastAPI `TestClient`:
```python
def test_curl_equivalent(client):
    payload = json.loads((FIXTURES / "llm_request_ios.json").read_text())
    response = client.post("/infer/llm", json=payload)
    assert response.status_code == 200
    assert response.elapsed.total_seconds() < 3.0  # matches workstreams.md "<3s on dev laptop"
    parsed = CactusLMCompleteResult.model_validate(response.json())
    assert parsed.functionCalls is not None and len(parsed.functionCalls) >= 1
```
Dylib-required variant (real weights); stub variant runs in CI.

### `pytest cloud_server/tests/test_stt_ws.py::test_finalization_appends_event`
Replaces the `websocat /infer/stt/ws` line. Uses `httpx_ws.aconnect_ws` (or starlette's `TestClient.websocket_connect` for the in-process path — pick the one that doesn't hit WebSocket buffering quirks; we standardize on `httpx-ws` against a live `uvicorn` the test spawns):

```python
@pytest.mark.asyncio
async def test_finalization_appends_event(live_server, event_log):
    async with aconnect_ws(f"{live_server.ws_url}/infer/stt/ws") as ws:
        await ws.send_json({"call_id":"c-test","speaker":"peer","stream_id":"s-test","sample_rate":16000})
        ack = await ws.receive_json()
        assert ack["type"] == "session_open"

        pcm = wav_to_int16_pcm(FIXTURES / "audio/salmon_15_pounds.wav")
        for frame in chunk_pcm(pcm, frame_samples=8_000):
            await ws.send_bytes(frame)
            # drain any partials the server returns immediately
            while True:
                try:
                    reply = await asyncio.wait_for(ws.receive_json(), timeout=0.35)
                except asyncio.TimeoutError:
                    break
                PartialTranscript.model_validate(reply)  # shape contract
        await ws.close()

    rows = await event_log.query(call_id="c-test", kind="utterance")
    assert len(rows) == 1
    assert rows[0].payload.speaker == "peer"
    assert "salmon" in rows[0].payload.text.lower()
```

### `pytest cloud_server/tests/test_stt_ws.py::test_partial_within_300ms`
Identical harness but asserts the first partial reply's arrival is under 300ms from the first PCM send (the R-25 acceptance).

All three acceptance tests run autonomously — no mic, no human, no browser. The WAV fixture is checked into the repo at `cloud_server/tests/fixtures/audio/salmon_15_pounds.wav` and is small (<500KB). The PCM-from-WAV streamer utility lives in `cloud_server/tests/_harness/audio.py` and is shared with WS-06 (which needs it for its own fixture-replay tests).

---

## Regression hooks

WS-07's test surface is the schema seam between three workstreams. The regression intent is "a rename in WS-00 or a breaking change in WS-01 makes WS-07 red before WS-07 breaks WS-06/WS-15 silently."

### WS-00 → WS-07 regression (upstream)
- Every WS-07 test file begins `from cloud_server.inference.schemas import CactusLMCompleteRequest, CactusLMCompleteResult, PartialTranscript, SttSessionOpen`. These types are re-exports of WS-00's canonical Pydantic models (or re-derivations pinned to WS-00's `packages/api-types/src/infer.ts` via a code-gen smoke test — see below).
- `scripts/check-ws00-drift.sh` runs in CI pre-merge: regenerates the Python Pydantic models from the Zod schemas in `packages/api-types/src/infer.ts` (via `zod-to-python` or a hand-written extractor) and diffs against the committed `cloud_server/inference/schemas.py`. Diff non-empty ⇒ CI fails with "WS-00 changed the wire shape; regenerate schemas.py".
- `test_llm_request_rejects_post_ws00_drift` (see Integration tests) explicitly loads archived iOS requests and ensures they continue to parse — a rename in WS-00 flips this test red with a meaningful error, not a silent schema divergence.

### WS-07 → WS-06/WS-15 regression (downstream)
- `packages/api-types/test/infer-ws-contract.test.ts` (see Contract tests) parses a real WS-07 fixture reply against the Zod schema. If WS-07 renames `confirmed` → `final_text`, this fails in WS-15's test suite before WS-07 merges.
- `cloud_server/tests/test_consumer_contract.py::test_finalization_envelope_shape_matches_ws01` — builds the envelope WS-07 emits on finalization using `PersistentEventLog.append` mock, asserts the envelope parses against WS-01's `EventEnvelope` Pydantic model imported from `cloud_server.events.schemas`. WS-01 renaming `kind` or tightening `UtterancePayload` breaks WS-07 here.
- `apps/desktop/src/test/ws07-stub.spec.ts` (owned by WS-15 but runs in WS-07's CI as a cross-workstream check) — if WS-07 alters the first-frame JSON, the desktop consumer break is visible in WS-07's own pipeline.

### Cross-workstream CI gate
A composite GitHub Actions workflow `.github/workflows/schema-contract.yml` runs:
1. WS-00 round-trip (`pytest test_schemas_round_trip.py` + `pnpm --filter api-types test`).
2. WS-07 contract tests against WS-00 schemas.
3. WS-15's consumer spec against the WS-07 fixture.
4. WS-06's agent-prompt spec against the WS-07 `/infer/llm` response shape (owned by WS-06, run here as a tripwire).

Any red step blocks merges into `main` for all four workstreams.

---

## Autonomy notes

Every layer above runs without a human. The engine story per layer:

- **Unit (`test_infer_unit.py`)** — No engines loaded. Cactus bindings are monkey-patched with a `FakeCactusDylib` that returns hardcoded bytes for `cactus_complete` and a synthetic token stream for `cactus_stream_transcribe_*`. WAV-to-PCM is pure `numpy`/`scipy`/`soundfile`. Session lock tests use `asyncio.Lock` directly; no engine involvement. Autonomy score: 10/10; runs on any machine, no dylib, no GPU, no network.

- **Contract (`test_infer_contract.py`)** — `FastAPI TestClient` with a dependency override that swaps the real `LlmEngine`/`SttEngine` for `StubLlmEngine`/`StubSttEngine` from `cloud_server/inference/stub.py`. No dylib load is attempted. The stub LLM returns a canned `CactusLMCompleteResult` verbatim from `llm_response_stub.json`; the stub STT emits the 5-step canned transcript described in the Mock contract section. Determinism: total. These are the regression-gate tests.

- **Mock contract** — Not a test layer on its own; it's the shared fixture file and stub module that Contract + some Integration tests and WS-15's consumer tests rely on. No engine interaction. Fixture files are committed; stub state machines are deterministic; ratio-based text comparisons are NOT used here (exact equality only — the point is that the stub is the contract).

- **Integration (`test_infer_integration.py`)** — Two paths, selected per test by a pytest marker:
  - **Real-engine path** (marker `@pytest.mark.dylib`) — FunctionGemma-270M-IT warmed at lifespan via `ctypes` bindings against `cactus/python/libcactus.dylib`; Moonshine-base warmed the same way. LLM determinism comes from `temperature:0, topK:1, forceTools:true, stopSequences:['<start_function_response>','<|im_end|>','<end_of_turn>']` matching iOS exactly — this is enough to pin `functionCalls[0].name` and `functionCalls[0].arguments.tool` across runs on the same weights. We do NOT compare `rationale` text. Moonshine is **not perfectly deterministic** even at temp=0 (beam search + float nondeterminism); tests use `difflib.SequenceMatcher.ratio() > 0.92` against the canonical `expected_transcript.txt`, with casing/punctuation normalized out. Skipped on CI where the dylib is absent (marker-gated).
  - **Monkey-patched path** (default, dylib-absent) — Same test bodies, but the FastAPI app boots with the stub engines. The finalization-appends-event assertion still works because the stub STT fires a finalization on chunk 4. Schema-level assertions (shape, session map, lock handling) are identical either way.

- **Acceptance (`test_stt_ws.py` + `test_infer_llm.py`)** — Autonomous. WAV fixtures + recorded LLM JSON are checked in; no mic; no human; no browser. Uses `httpx-ws` against a `uvicorn --workers 1` spawned by a pytest fixture (`live_server`). The `live_server` fixture is parameterized — `--stub` mode for CI portability, `--real` mode for pre-demo dylib validation on the Mac demo box. Both modes must pass the same assertions; the only delta is which engine sits behind the FastAPI dependency.

- **Regression hooks** — Pure schema tests; no engines at all. Run on every PR touching WS-00, WS-01, WS-06, WS-07, WS-15.

**Documented decision:** Moonshine is treated as "approximately deterministic" at the confirmed-transcript level but NOT at the partial-transcript level — partial `pending` strings can differ run-to-run even at the same settings. Tests therefore:
- Assert *exact* equality on the stub path.
- Assert ratio-based equality on the real-engine path, comparing only `confirmed` transcripts.
- Never assert on `pending` text content — only on shape and that it's non-empty when the stream is mid-utterance.

**Documented decision:** FunctionGemma at `temperature:0, topK:1, forceTools:true` IS deterministic enough on the same weights/build to assert `functionCalls[0].name` and the argument keys (not values for free-text args like `rationale`). Weight changes or dylib rebuilds invalidate fixtures; the `test_llm_temp0_force_tools_matches_recorded_function_calls` test has a maintenance cost of ~5 minutes to refresh the recorded JSON after a `cactus download functiongemma-270m-it` bump. The regenerate script lives at `cloud_server/tests/_harness/regen_llm_fixture.py` and is documented in the test module docstring.
