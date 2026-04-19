# Test plan — Workstream WS-06 On-device STT + agent tick (iOS)

## Workstream summary

WS-06 owns the iOS on-device pipeline that (a) transcribes the local microphone with Cactus STT (R-24 — "each side transcribes itself"), and (b) runs the FunctionGemma-270m-it agent tick (R-05) on each finalized utterance + each `topic_changed` event, producing `UtterancePayload` and `ToolStagedPayload` envelopes into the shared event stream owned by WS-01.

Concrete outputs WS-06 ships (from workstreams.md §WS-06):
- `apps/mobile/src/lib/streamProcessor.ts` — `makeStreamProcessor({sttRef, speakerLabel, onConfirmedDelta})`, factored out of `voice-agents-hack/sample/sample-app/App.tsx:197-209`'s `onMicrophoneData` / `chunkQueueRef` / `processQueuedChunks` pattern. Called by iOS (WS-06) and reused shape on desktop (WS-07/WS-15).
- `apps/mobile/src/lib/staging.ts` — `produceStagedCalls({transcript, currentTopic, enabledTools}): Promise<{topic_guess, staged: ToolStagedPayload[]}>`. The **only** thing downstream consumes — raw FunctionGemma envelopes never leak past this boundary.
- `apps/mobile/src/agent/pipeline.ts` — `startAgentPipeline({callId, speakerLabel, tools, eventSink}) -> { stop(): void }`. Glues STT → staging → `POST /calls/:id/events`.
- `apps/mobile/src/lib/localAnalysis.ts` (cloned/adapted from `voice-agents-hack/sample/sample-app/src/lib/localAnalysis.ts`) — keeps the 3-tier `extractLocalAnalysis` pipeline (tool-payload → raw-tag → JSON-fallback) and `analyzeTranscriptHeuristically` unchanged. `analyzeTranscriptHeuristically` is the **primary** path for the scripted demo per plan.md Phase 2.5; FunctionGemma is decorator + tie-breaker only.
- Two fixtures owned by WS-06:
  - `server/tests/fixtures/salmon.jsonl` — canonical pre-recorded `utterance` sequence for the salmon script (ship **day 1** per workstreams.md critical-path compression note; unblocks WS-05, WS-08, WS-09, WS-14 when Cactus work slips).
  - `apps/mobile/src/lib/__tests__/fixtures/staging.fixtures.ts` — 5 canned `ToolStagedPayload[]` arrays keyed by salmon-script turn. WS-08 (commit-review) and WS-09 (dispatcher) import this to develop against without running Cactus.

Upstream: WS-00 (`UtterancePayload`, `ToolStagedPayload`, `staging_id` helper, `ToolCatalogEntry`, `TopicChangedPayload`). Downstream consumers of WS-06 contracts: WS-08 (reads `ToolStagedPayload` from `staging.ts`), WS-09 (reads same + pipeline's event emission), WS-14 (iOS in-call render), WS-05 (consumes `salmon.jsonl`), WS-15 (re-uses `makeStreamProcessor` shape).

The two non-negotiables this test plan enforces:

1. **Autonomous-only tests.** No test in this plan speaks into a microphone. STT input comes from WAV fixtures; FunctionGemma is exercised via heuristic primary path + recorded-replay fixtures. "Speak into the iPhone" becomes a manual smoke, not a regression.
2. **Regression coupling.** Any WS-00 change to `UtterancePayload` / `ToolStagedPayload` / `staging_id` formula breaks WS-06 contract tests (by design — they import from `@cactus/api-types`). Any WS-06 change to `staging.ts` return shape, the pipeline event-sink call signature, or `staging.fixtures.ts` breaks WS-08 / WS-09 consumer tests (again by design — shared-fixture files + shared-interface imports). These are features, not bugs.

---

## Unit tests

Pure TS, Jest, no Cactus runtime, no network. Lives in `apps/mobile/src/lib/__tests__/`.

### U-1. `makeStreamProcessor`

File: `streamProcessor.test.ts`.

The stream processor owns two things: (a) draining `onMicrophoneData` PCM frames into `chunkQueueRef` and calling `sttRef.pushFrame`; (b) invoking `onConfirmedDelta({speaker, text, ts_started, ts_ended})` when the STT handle emits a confirmed segment. Both are testable with a fake `sttRef`.

- **U-1.1 Queueing under backpressure.** Given a fake `sttRef` whose `pushFrame` is slow (returns a promise that resolves on a manual trigger), feed 20 PCM frames back-to-back via `onMicrophoneData`. Assert `chunkQueueRef.length` grows, then drains to zero once `pushFrame` resolves. No frames dropped.
- **U-1.2 Speaker label stamping.** Instantiate with `speakerLabel: "self"`. Fire a fake `onConfirmed` from the stub `sttRef` with text "I need salmon". Assert `onConfirmedDelta` was called with `{speaker: "self", text: "I need salmon", ts_started, ts_ended}` where timestamps are `Date` objects (not strings) — matches WS-00 `UtterancePayload` shape.
- **U-1.3 Empty-confirmed-delta is a no-op.** Stub `sttRef` emits `""`. Assert `onConfirmedDelta` not called. (Guards against empty-envelope spam after VAD silence.)
- **U-1.4 Stop teardown.** Call `stop()`. Assert `sttRef.stop` called exactly once; subsequent `onMicrophoneData` calls are no-ops.

### U-2. `extractLocalAnalysis` 3-tier pipeline

File: `localAnalysis.test.ts` (extend the existing one at `voice-agents-hack/sample/sample-app/__tests__/localAnalysis.test.ts`).

The 3 tiers in precedence order (from `voice-agents-hack/sample/sample-app/src/lib/localAnalysis.ts:697-724`):
1. `result.functionCalls[0].arguments` — structured, preferred.
2. `extractToolCallPayload(result.response)` — regex over `<start_function_call>...<end_function_call>` raw tags when Cactus failed to parse.
3. `extractFirstJsonObject(result.response)` — last-ditch free-JSON extraction.

- **U-2.1 Tier-1 happy path.** Construct a fake `CactusLMCompleteResult` with `functionCalls: [{arguments: {...valid args for STAGE_CALLS_TOOL...}}]`. Assert extraction returns the normalized `{topic_guess, staged_tool_calls: [...]}` shape.
- **U-2.2 Tier-2 raw-tag fallback.** `functionCalls: undefined`, `response: "<start_function_call>call:stage_calls{topic_guess:<escape>buying salmon<escape>,staged_tool_calls:[{tool:<escape>check_local_inventory<escape>,args:{item:<escape>salmon<escape>},rationale:<escape>buyer asked<escape>}]}<end_function_call>"`. Assert the `parseToolObject` / `parseQuotedToolString` path (existing code) hands back the same normalized shape as U-2.1.
- **U-2.3 Tier-3 JSON-in-prose fallback.** `response: "Sure thing. { \"topic_guess\": \"buying salmon\", \"staged_tool_calls\": [...] } hope that helps"`. Assert `extractFirstJsonObject` locates the braces and normalizes.
- **U-2.4 All tiers fail → throws.** Empty `response`, no `functionCalls`. Assert `extractLocalAnalysis` throws. Upstream caller (`staging.ts` → `produceStagedCalls`) catches and falls back to heuristic — tested in U-4.
- **U-2.5 Malformed JSON in tier-3.** `response: "{ not valid json"`. Assert throws, same upstream heuristic fallback.
- **U-2.6 `<escape>`-wrapped values preserved.** Values containing commas, braces, or nested JSON inside `<escape>...<escape>` must pass through verbatim (already covered by `parseQuotedToolString` at `localAnalysis.ts:124-146` — add a test case with `args:{note:<escape>hello, world {nested:true}<escape>}`).

### U-3. `analyzeTranscriptHeuristically` — hardcoded trigger fan-out

File: `heuristicStaging.test.ts`.

This is the **primary** demo path per plan.md Phase 2.5 and the PRD risk line (R-05, FunctionGemma BFCL Simple at 61.6%). The existing `analyzeTranscriptHeuristically` (`localAnalysis.ts:862`) already classifies intent + action hints; WS-06 extends it with the scripted trigger set: salmon keywords → `check_local_inventory` + `log_purchase_to_sheet`; on-call keywords → `debug_oncall_issue` + `create_google_calendar_event`; "done/bought/confirmed" tokens on a purchase topic → `update_local_todo`.

- **U-3.1 Salmon trigger.** Input `"Hey, I need salmon for tomorrow."` → heuristic stages `check_local_inventory({item:"salmon"})`. Assert exact args.
- **U-3.2 Quantity + unit-price extraction.** `"I need 15 pounds of salmon."` followed later by `"OK, $7/lb works."` → by the time the second utterance lands, heuristic has enough state to stage `log_purchase_to_sheet({item:"salmon", qty:15, unit_price:7})`. Unit test feeds a growing transcript and asserts the stage shape after each line — lock in the exact turn at which the purchase-price args crystallize.
- **U-3.3 Commit-intent trigger for local todo.** `"Great, thanks Bob."` with prior salmon purchase context → heuristic stages `update_local_todo({item:"buy salmon", status:"done"})`.
- **U-3.4 On-call trigger.** `"We're seeing a 500 on the checkout service."` → stages `debug_oncall_issue({error_text:"500 on the checkout service", hypothesis: null})`.
- **U-3.5 On-call follow-up schedules calendar.** `"Let's do the post-mortem tomorrow at 3."` → stages `create_google_calendar_event({title: "Post-mortem", start: <tomorrow 3pm>, end: <tomorrow 4pm>})`. Use a frozen `Date.now` (Jest fake timers) so "tomorrow at 3" is deterministic.
- **U-3.6 Contradiction case — no staging re-issued in-topic.** Transcript `"I need salmon... actually, make that tuna."` → on the first line heuristic stages `check_local_inventory({item:"salmon"})`; on the second line it stages `check_local_inventory({item:"tuna"})` but **does not** re-emit the salmon stage. (The discard of the salmon stage is WS-08's job — not WS-06's. WS-06's job is: don't spam duplicates.) Assert `staged.length === 2`, distinct `staging_id`.
- **U-3.7 Empty transcript is a no-op.** `""` → `{topic_guess: "", staged: []}`.
- **U-3.8 Disabled tools are filtered.** Pass `enabledTools: [...without check_local_inventory]`. Input "I need salmon." → `staged` excludes `check_local_inventory` (enforces R-11 at the producer layer so WS-13 regressions surface here).

### U-4. `produceStagedCalls`

File: `staging.test.ts`.

The boundary the rest of the app sees. `produceStagedCalls` must:
1. Always return `ToolStagedPayload[]` matching WS-00 schema (asserted by contract tests — see below).
2. Call `analyzeTranscriptHeuristically` first.
3. Only call FunctionGemma if the LM stub is injected; if the LM throws or returns null, fall through to heuristic.
4. Stamp `staging_id` via `@cactus/api-types`'s `makeStagingId(call_id, topic_id, tool, args)` helper — never hand-roll.

- **U-4.1 Heuristic-only path (FunctionGemma stub returns null).** Inject `cactusLM: { complete: () => Promise.resolve(null) }`. Input salmon transcript. Assert `staged[0].tool === "check_local_inventory"`, `staged[0].staging_id` is a 12-hex string, `staged[0].rationale` is the heuristic default rationale string (not an empty string).
- **U-4.2 FunctionGemma decorates.** Inject an LM stub whose `complete` returns a recorded fixture (see Autonomy notes §A-2) that carries a richer `rationale` field. Assert the returned `staged[0].rationale` equals the model's rationale, not the heuristic default — but `tool` and `args` still match heuristic (FunctionGemma's role is to decorate, not override, on the scripted path).
- **U-4.3 FunctionGemma errors → heuristic fallback.** LM stub `.complete` throws `"Local model did not return valid JSON."`. Assert `staged` still contains the heuristic's `check_local_inventory` stage and no exception propagates.
- **U-4.4 `staging_id` is call-scoped.** Two calls with `call_id:"A"` and `call_id:"B"`, same tool + args + topic → distinct `staging_id`. (Sanity check on WS-00's hash.)
- **U-4.5 Canonical-args hashing is order-independent.** `args: {item: "salmon", qty: 15}` and `args: {qty: 15, item: "salmon"}` must produce the same `staging_id` (WS-00 canonical JSON). If this test fails, either WS-00 changed its canonicalization or WS-06 stopped routing through the helper.
- **U-4.6 FunctionGemma path bypass flag.** Pass `opts: { skipModel: true }` (or equivalent; WS-06 to define). Assert `.complete` never called. This is the knob we flip in integration tests to keep them autonomous without special-casing test harness everywhere.

---

## Contract tests

Contract tests assert wire compatibility at the producer/consumer seam. Single source of truth = `@cactus/api-types` (WS-00). Any drift between WS-06 output and WS-00 schemas is caught here, not at CP2 integration.

File: `apps/mobile/src/lib/__tests__/contract.test.ts`.

### C-1. `produceStagedCalls` returns WS-00-valid `ToolStagedPayload[]`

- **C-1.1** Run `produceStagedCalls` over each of the 5 salmon-script turns. For every returned `ToolStagedPayload`, `ToolStagedPayloadZ.parse(item)` (imported from `@cactus/api-types`) must succeed. Required fields: `staging_id` (12 hex), `tool` (string), `args` (record), `rationale` (string), `kind` ("local"|"cloud").
- **C-1.2** The `kind` field is correctly derived from the tool's metadata (local tools → `"local"`, cloud tools → `"cloud"`). Feed a `ToolCatalogEntry[]` with mixed kinds and assert the produced stages tag them correctly — this is how WS-13 / WS-10 / WS-11 / WS-12 regressions are caught at the producer layer.
- **C-1.3** Round-trip: emit a `ToolStagedPayload`, JSON-serialize, `ToolStagedPayloadZ.parse(JSON.parse(...))` — byte-identical. (Catches `Date` vs ISO-string drift if `ToolStagedPayload` ever picks up a timestamp.)

### C-2. Utterance POST body matches WS-00 `UtterancePayload`

The pipeline (`startAgentPipeline`) posts each confirmed STT segment via `POST /calls/:id/events` with body `EventEnvelope{kind:"utterance", payload: UtterancePayload}`.

- **C-2.1** Mock `fetch`. Feed a fake STT-confirmed delta through the pipeline. Assert the captured request body parses as `EventEnvelopeZ` with `kind === "utterance"` and `payload` parses as `UtterancePayloadZ` with `speaker === "self"`, `confirmed === true`, `ts_started` and `ts_ended` as ISO-8601 strings.
- **C-2.2** `speaker: "peer"` must **never** be emitted by WS-06 (contract pinned in workstreams.md §WS-00 emit-path). Test: feed a fake peer utterance into the pipeline's transcript state — assert pipeline still only posts `speaker: "self"` events; peer utterances arrive from the event stream, not from the client append path. This test guards the emit-path contract from the client side.
- **C-2.3** `POST /calls/:id/events` URL template — assert the `call_id` in the URL matches `UtterancePayload.call_id`'s parent envelope, and no inline object literals are constructed (i.e., the envelope was built via `makeUtteranceEnvelope(...)` helper, not `{kind: "utterance", ...}`).

### C-3. `staging_id` is produced via the WS-00 helper, not reimplemented

- **C-3.1** Monkey-patch `makeStagingId` in the import graph with a sentinel implementation that returns `"SENTINEL_XXXX"`. Run `produceStagedCalls`. Assert every `staging_id` === `"SENTINEL_XXXX"`. (If someone inlines `sha256(...)` inside WS-06, this test catches it — closes the loophole where WS-06 "computes its own hash that happens to match today".)

### C-4. Consumer-view: WS-08 and WS-09 parse `staging.fixtures.ts` cleanly

The fixture file is in the WS-06 tree but imported by WS-08 and WS-09 tests. Contract-check on our side:

- **C-4.1** For each of the 5 fixture arrays, every entry parses as `ToolStagedPayloadZ`. (Fixture staleness is our problem to catch here, not theirs.)
- **C-4.2** Fixture file exports the type `type SalmonStagingFixture = Record<"turn1"|"turn2"|"turn3"|"turn4"|"turn5", ToolStagedPayload[]>` — the exact exported-shape contract WS-08/WS-09 import. Adding a turn without updating the key union is a compile-time error, caught in TS typecheck.

---

## Mock contract

Two files WS-06 owns; other workstreams import them.

### M-1. `server/tests/fixtures/salmon.jsonl`

- **Path:** `server/tests/fixtures/salmon.jsonl` (top-level `server/` directory, shared with Python tests).
- **Shape:** one `EventEnvelope` JSON per line, all `kind === "utterance"`, covering the 8-line salmon demo script (PRD §2 Demo A). `speaker` alternates `"self"` / `"peer"` from Alice's point of view.
- **Ship date:** day 1 (plan.md §0.6, workstreams.md critical-path "WS-06 ships `salmon.fixtures.ts` day 2" — we beat that by one day to unblock WS-05/09/14).
- **Owners who import:**
  - **WS-05** (topic projection) — `pytest cloud_server/tests/test_topic_projection.py` feeds it via `TopicProjectionWorker` and asserts ≥3 `topic_changed` emissions.
  - **WS-09** (dispatcher) — `pnpm --filter dispatcher test` replays it event-by-event and asserts `DispatcherState`.
  - **WS-14** (iOS render) — Storybook story renders the transcript pane from the same fixture (via a tiny JS loader that reads the JSONL).
- **Content example (first two lines):**
  ```jsonl
  {"event_id":"01HXXXX...","call_id":"call_salmon_demo","kind":"utterance","subject":"utterance","seq":1,"ts":"2026-04-19T10:00:00.000Z","payload":{"speaker":"self","text":"Hey, I need salmon for tomorrow.","confirmed":true,"ts_started":"2026-04-19T10:00:00.000Z","ts_ended":"2026-04-19T10:00:02.400Z"}}
  {"event_id":"01HXXXY...","call_id":"call_salmon_demo","kind":"utterance","subject":"utterance","seq":2,"ts":"2026-04-19T10:00:03.100Z","payload":{"speaker":"peer","text":"How much?","confirmed":true,"ts_started":"2026-04-19T10:00:02.800Z","ts_ended":"2026-04-19T10:00:03.600Z"}}
  ```
- **Regression surface:** any change to `UtterancePayload` that renames a field (e.g. `text` → `transcript`) fails WS-05 + WS-09 + WS-14 tests simultaneously, because their loaders all run the envelope through `EventEnvelopeZ.parse`. If only the fixture is updated without regenerating from a golden pipeline run, we treat that as a lie — see CI hook in Regression §R-3.

### M-2. `apps/mobile/src/lib/__tests__/fixtures/staging.fixtures.ts`

- **Path:** `apps/mobile/src/lib/__tests__/fixtures/staging.fixtures.ts`.
- **Shape:**
  ```ts
  import type { ToolStagedPayload } from "@cactus/api-types";

  export const salmonStagingFixtures: Record<
    "turn1" | "turn2" | "turn3" | "turn4" | "turn5",
    ToolStagedPayload[]
  > = {
    turn1: [
      {
        staging_id: "a1b2c3d4e5f6",
        tool: "check_local_inventory",
        args: { item: "salmon" },
        rationale: "Buyer mentioned needing salmon for tomorrow.",
        kind: "local",
      },
    ],
    turn2: [ /* ...after "How much?" — still pending, no new stages */ ],
    turn3: [
      {
        staging_id: "b2c3d4e5f6a7",
        tool: "log_purchase_to_sheet",
        args: { item: "salmon", qty: 15, unit_price: null },
        rationale: "Quantity mentioned; price pending.",
        kind: "cloud",
      },
    ],
    turn4: [
      {
        staging_id: "c3d4e5f6a7b8",
        tool: "log_purchase_to_sheet",
        args: { item: "salmon", qty: 15, unit_price: 7 },
        rationale: "Price now known: $7/lb agreed.",
        kind: "cloud",
      },
    ],
    turn5: [
      {
        staging_id: "d4e5f6a7b8c9",
        tool: "update_local_todo",
        args: { item: "buy salmon", status: "done" },
        rationale: "Topic closed affirmatively.",
        kind: "local",
      },
    ],
  };
  ```
- **How WS-08 imports it:** `apps/mobile/src/lib/__tests__/commitReview.test.ts` does `import { salmonStagingFixtures } from "./fixtures/staging.fixtures";` and feeds `turn1`'s salmon stage + a fake "salmon → tuna" resolved-topic fixture into `reviewStagedCall(...)` to assert `{decision: "discard"}`.
- **How WS-09 imports it:** `packages/dispatcher/__tests__/dispatcher.test.ts` does `import { salmonStagingFixtures } from "../../apps/mobile/src/lib/__tests__/fixtures/staging.fixtures";` (via a path alias in root `tsconfig.json` — `"@fixtures/staging": "apps/mobile/src/lib/__tests__/fixtures/staging.fixtures"`) and replays `turn1..turn5` into the dispatcher, asserting `DispatcherState.staged` after each turn.
- **Regression surface:** any change to `ToolStagedPayload` field names / types breaks `staging.fixtures.ts` at compile-time (TS error), which then breaks WS-08 and WS-09 tests at compile-time. Intentional coupling.

---

## Integration tests

WS-06 agent pipeline + WS-01 (real event log via stub event sink) + WS-13 stub tool catalog. All autonomous.

File: `apps/mobile/src/agent/__tests__/pipeline.integration.test.ts`.

### I-1. WAV-fixture driven pipeline replay

- **I-1.1 Fixture setup.** Ship `apps/mobile/src/agent/__tests__/fixtures/salmon_alice.wav` — a pre-recorded 16kHz mono PCM WAV of one voice reading Alice's 4 lines from the salmon script (no peer audio; peer utterances arrive via event stream simulation). Duration ~20s.
- **I-1.2 Mock Cactus STT adapter.** WS-06 exports `createMockSttAdapter(wavPath, segmentTimingsJson)` — reads the WAV, but the segment timings + confirmed-text deltas come from `salmon_alice.segments.json` (a sidecar JSON listing `[{start_ms, end_ms, confirmed_text}]` for each segment). The adapter plays the WAV in chunks to the pipeline's PCM sink but drives `onConfirmed` from the sidecar — **this is what "replayed transcripts" means**: we don't run real STT over the WAV (which would require the Cactus dylib + deterministic-seed Moonshine, both bad test-infra bets); we replay known-good STT output timed to the WAV.
- **I-1.3 Stub tool catalog.** `{"tools": [check_local_inventory (local), update_local_todo (local), log_purchase_to_sheet (cloud), debug_oncall_issue (cloud), create_google_calendar_event (cloud)]}` — the 5-tool set from R-11.
- **I-1.4 In-memory event sink.** Use WS-01's `InMemoryEventLog` stub (day 0.5 deliverable per workstreams.md §WS-01). Pipeline's `eventSink` config points at it.
- **I-1.5 Assertions.**
  - (a) By pipeline-stop, `InMemoryEventLog` contains exactly 4 `utterance` envelopes (one per Alice line) with `speaker: "self"` and `confirmed: true`.
  - (b) At least one `tool_staged` envelope with `tool === "check_local_inventory"` within 1.5s (wall-clock) of the "I need salmon" utterance landing. (Tests the `topic_changed`-independent agent tick path.)
  - (c) Every emitted envelope parses as `EventEnvelopeZ`.
  - (d) `staging_id` values are unique across emitted stages.

### I-2. Topic-driven agent tick

- **I-2.1** Same setup as I-1, but inject a synthetic `topic_changed` envelope into the pipeline's topic subscription between Alice's lines 3 and 4. Assert: the pipeline re-runs the agent tick on receipt of the topic event (not just on utterance), observable by a second `tool_staged` emission for `log_purchase_to_sheet` even if no new utterance arrived between the topic event and the assertion.

### I-3. Enabled-tool filter (R-11 / WS-13 boundary)

- **I-3.1** Run I-1 with `log_purchase_to_sheet` disabled in the stub tool catalog. Assert: no `tool_staged` envelope for `log_purchase_to_sheet`, but `check_local_inventory` still stages. This is the integration-layer mirror of unit U-3.8.

### I-4. FunctionGemma-off integration smoke

- **I-4.1** Run I-1 with `opts: { skipModel: true }` (heuristic-only path). All I-1 assertions still hold. This is the version we can run on any laptop with zero Cactus dylib requirement — the one we put in the mobile-repo CI job so PR checks don't depend on building `libcactus.dylib`.

### I-5. FunctionGemma-replay integration

- **I-5.1** Run I-1 with `cactusLM: createReplayLm(path("./fixtures/functiongemma.replay.json"))` — a fixture-backed LM that returns canned `CactusLMCompleteResult` for each expected `complete` call (matched by a hash of `messages[].content`). Assert the pipeline's behavior with FunctionGemma "live" but deterministic; acceptance from I-1 plus: the rationale text on staged envelopes matches the fixture's recorded rationale (not the heuristic default) on turns 1 and 4.
- See Autonomy notes §A-2 for how `functiongemma.replay.json` is captured.

---

## Acceptance test

The PRD R-05 acceptance reads: "Given the salmon script, the agent produces sensible staged calls (`check_local_inventory`, `update_local_todo`, etc.) at the points the demo expects." The PRD R-24 acceptance reads: "Both speakers' utterances appear in the transcript pane within ~1–2s of speaking."

We split these into **autonomous** (regression-gated, run in CI) and **manual smoke** (demo-morning gate, not a regression gate).

### A-1. Autonomous acceptance — fixture replay

**This is the acceptance test for WS-06 as far as CI is concerned.** It is the WS-06 mirror of plan.md's CP2 dry-run step 5.

- **A-1.1** Bootstrap: `apps/mobile/src/agent/__tests__/fixtures/salmon_alice.wav` + `salmon_alice.segments.json` + `functiongemma.replay.json` + stub tool catalog.
- **A-1.2** Run `startAgentPipeline(...)` against an in-memory event log.
- **A-1.3** Assert the full salmon-script staging sequence lands:
  - After "I need salmon for tomorrow." → `tool_staged{tool:"check_local_inventory", args:{item:"salmon"}}` within 2s.
  - After "I need 15 pounds of salmon." → `tool_staged{tool:"log_purchase_to_sheet", args:{item:"salmon", qty:15, unit_price:null|?}}`.
  - After "OK, $7/lb works." (peer line, injected from event-stream simulation) → `tool_staged{tool:"log_purchase_to_sheet", args:{item:"salmon", qty:15, unit_price:7}}`. (Same tool, same item, same qty → `staging_id` updates when args change; dedup-on-canonical-args is dispatcher's job, not ours.)
  - After "Great, thanks Bob." → `tool_staged{tool:"update_local_todo", args:{item:"buy salmon", status:"done"}}`.
- **A-1.4** No "speaking into iPhone" step. The WAV is a fixture; STT is a replay; FunctionGemma is a replay. End-to-end autonomous.

### A-2. Manual smoke — demo-morning gate

Explicitly **not a regression test**. Documented here so it doesn't accidentally end up in the CI job.

- **A-2.1** On a physical iPhone with `expo-dev-client` installed and `libcactus.dylib` bundled, open the app's in-call screen (WS-14) with a stub signaling server.
- **A-2.2** Tap "record" and say: "I need 15 pounds of salmon."
- **A-2.3** Within 1–2s, expect: an `utterance` envelope lands in the event stream and a `tool_staged{tool: "check_local_inventory", args: {item: "salmon"}}` envelope follows within 2s more.
- **A-2.4** Pass/fail criterion is visual — tester reads the Expo dev-tools network pane. This catches real-hardware regressions (mic audio-session collisions, Cactus load-time surprises, FunctionGemma misfires on real prosody) that the fixture-replay can't.
- **A-2.5** Frequency: run on the morning of demo day; also run any day we upgrade `react-native-webrtc`, `cactus-react-native`, or swap FunctionGemma weights.

---

## Regression hooks

### R-1. Upstream (WS-00) contract breakage surfaces in WS-06

- **R-1.1** All WS-06 imports for envelope types come from `@cactus/api-types` (no re-exports, no local copies). Any rename in WS-00 (e.g. `UtterancePayload.speaker` → `UtterancePayload.speaker_label`) causes WS-06 to fail `tsc` before any test even runs. Codified as CI gate `pnpm --filter mobile typecheck`.
- **R-1.2** `staging_id` canonicalization changes in WS-00 break C-3.1 and U-4.5. Both intentional.
- **R-1.3** `ToolStagedPayload.kind` enum changes in WS-00 break C-1.2. Intentional.

### R-2. Downstream consumers (WS-08, WS-09) break when WS-06 changes

- **R-2.1** Changing `produceStagedCalls`'s return shape (e.g. adding a required field to the output envelope) breaks WS-08's `commitReview.test.ts` and WS-09's `dispatcher.test.ts` at compile-time because they import the `ToolStagedPayload` fixtures from WS-06's tree. Intentional coupling.
- **R-2.2** Changing the `staging.fixtures.ts` export-shape (renaming `turn1..turn5`) breaks WS-08 and WS-09 tests at compile-time. Mitigation: before renaming, the WS-06 owner opens a draft PR; WS-08/WS-09 owners rebase their tests in parallel.
- **R-2.3** `salmon.jsonl` ordering or `call_id` change breaks WS-05's `test_topic_projection.py`. Intentional — if we rewrite the fixture, the topic projection has to re-tune its thresholds; that's the whole point of the coupling.

### R-3. Fixture authenticity CI hook

- **R-3.1** `scripts/regen-salmon-fixtures.ts` — one-button regenerator that (a) re-runs `produceStagedCalls` against `salmon_alice.segments.json` turn-by-turn in `{skipModel: true}` mode, (b) writes out `staging.fixtures.ts` + a canonicalized form of `salmon.jsonl`. CI runs this as `--check` (regenerate in-memory, compare byte-for-byte; fail on drift). This prevents someone "fixing" a failing test by hand-editing the fixture to match their broken code.
- **R-3.2** CI grep (`scripts/no-inline-events.sh`, shared with WS-00's hook): any `kind: "tool_staged"` or `kind: "utterance"` string literal under `apps/mobile/src/` outside a `__tests__/fixtures/` directory fails CI. All envelope construction must go through WS-00 helpers.

### R-4. Cactus runtime drift

- **R-4.1** Pinned `cactus-react-native` version in `apps/mobile/package.json`. If a dep bump changes the `CactusLMCompleteResult` shape, U-2.1 through U-2.4 catch it at unit level before integration.
- **R-4.2** `functiongemma.replay.json` carries a `_generatedWith: {cactus: "1.12.x", model: "functiongemma-270m-it@sha256:..."}` header. The replay LM stub refuses to serve if the bundled Cactus version mismatches by minor; test fails with a clear "re-capture the replay fixture" message.

### R-5. Audio-path regression

- **R-5.1** U-1 covers the TS-side stream processor. The audio-session itself (WebRTC owns `AVAudioSession`; `DefaultToSpeaker | AllowBluetooth` in AppDelegate) is WS-03's responsibility — regressions there are caught in WS-03's manual-smoke, not here. Document the seam so nobody moves audio-session config into `makeStreamProcessor` by mistake.

---

## Autonomy notes

This is the hot-spot the non-negotiable flagged. FunctionGemma is a 270M-param tool-calling model with mediocre zero-shot accuracy (BFCL Simple 61.6% per model card, called out explicitly in plan.md Risk 3) and a custom `<start_function_call>` token format that only Cactus parses correctly. Running it in CI is infeasible and indeterminate. Here is exactly how WS-06 tests run without it.

### A-1. Primary path: heuristic is the default; FunctionGemma is a decoration

Per plan.md Phase 2.5 ("make `analyzeTranscriptHeuristically` the **primary** path for the scripted demos — hardcode the salmon/on-call trigger phrases"):

- The **unit tests** (U-3 and U-4) exercise the heuristic path directly. They **never** construct a Cactus LM.
- The **integration test I-4** (`skipModel: true`) asserts pipeline behavior with FunctionGemma disabled entirely. This is what runs in the `pnpm --filter mobile test` CI job; it does not require `libcactus.dylib`.
- If FunctionGemma regresses to total nonsense tomorrow, the demo still works and these tests still pass. That's the design.

### A-2. Secondary path: FunctionGemma via recorded replay

For the contract + integration layers where we want to exercise the FunctionGemma decoration behavior end-to-end (U-4.2, I-5, A-1), we use a **recorded replay** strategy:

- **Capture step (one-time, run on a Mac with `libcactus.dylib` + FunctionGemma weights).** `scripts/capture-functiongemma-replay.ts` plays `salmon_alice.segments.json` into a real `CactusLM.complete({..., temperature:0, topK:1, forceTools:true, enableThinking:false, /no_think, stopSequences:['<start_function_response>','<|im_end|>','<end_of_turn>'], seed:<fixed>})` and serializes every `{request_hash, response: CactusLMCompleteResult}` pair to `apps/mobile/src/lib/__tests__/fixtures/functiongemma.replay.json`.
- **Determinism conditions** (all required):
  - `temperature: 0, topK: 1` — greedy decoding. Matches plan.md Phase 2.5's pinned options.
  - `forceTools: true` — forces the function-call path, eliminates the prose-fallback branch (which is non-deterministic across Cactus versions).
  - `seed: <fixed>` — pass the same seed to `cactus_complete` on every capture. (If Cactus's current API doesn't accept a seed explicitly, we rely on temperature=0 + topK=1 being deterministic for this model; document the Cactus version in the replay header R-4.2.)
  - `messages` content is byte-stable — the heuristic's tool-list ordering, transcript-slicing, and developer-prompt text are pinned. Any change to these invalidates the replay fixture; regen is the expected response.
- **Replay step (runs in CI on any machine).** `createReplayLm(path)` returns a `LocalAnalysisCapableLM` whose `.complete(request)` does:
  1. Hash `request.messages.map(m => m.content).join("\n")`.
  2. Look up the hash in `functiongemma.replay.json`.
  3. If found, return the recorded response (synchronously wrapped in a Promise).
  4. If not found, **throw** with a clear "no replay entry for this request; re-capture needed" message. Tests fail loudly rather than silently covering different ground each run.

### A-3. Fixture location + ownership

- `apps/mobile/src/lib/__tests__/fixtures/functiongemma.replay.json` — WS-06 owns. Regenerated any time the developer prompt, options, or FunctionGemma model weights change.
- `apps/mobile/src/agent/__tests__/fixtures/salmon_alice.wav` — WS-06 owns. One-time hand-recorded by whoever is doing WS-06 from a quiet room reading Alice's 4 lines. Committed under Git LFS if we add LFS; otherwise PCM-encoded to keep size ~640KB.
- `apps/mobile/src/agent/__tests__/fixtures/salmon_alice.segments.json` — WS-06 owns. Each entry `{start_ms, end_ms, confirmed_text}` for the 4 Alice segments. Can be hand-authored once; no need to re-run STT.
- `server/tests/fixtures/salmon.jsonl` — WS-06 owns (yes, even though it's in `server/`, it's owned by the same person who records `salmon_alice.wav`). Regenerated by `scripts/regen-salmon-fixtures.ts` from `salmon_alice.segments.json` + the peer script (hard-coded in the regenerator).

### A-4. Why not run real FunctionGemma + determinism-by-temp=0 in CI?

Considered and rejected for three reasons:

1. `libcactus.dylib` only builds on Mac (per plan.md Phase 0.1 and Risk 5 — the cross-build to Linux is a full day's budget we aren't spending on hackathon-tier CI). GitHub Actions Linux runners can't execute the test.
2. Mac runners are expensive and slow (~10× a Linux runner on GH-hosted). Running every PR through real FunctionGemma adds 3–5 minutes per CI run for a test that still isn't deterministic across Cactus version bumps.
3. The demo is heuristic-primary. If CI only gates on the heuristic path, it gates on what we actually ship. FunctionGemma is a nice-to-have decorator; test it via replay on the owner's machine, not in CI gate.

If we later get a Mac CI runner and a Cactus version we trust for stable seeded decoding, we add a nightly `pnpm test --project functiongemma-live` job that runs the real thing against `salmon_alice.wav` and asserts `staged[0].tool === "check_local_inventory"` — that's a reasonable upgrade. It is **not** a blocker for WS-06 being considered test-complete.

### A-5. What WS-06's "done" signal for tests looks like

- Unit suite green on any laptop with `pnpm install` (no dylib, no weights, no network).
- Contract suite green on any laptop (imports `@cactus/api-types`, parses fixtures).
- Integration I-1..I-4 green on any laptop (I-5 requires the captured replay fixture being committed; re-capture is a dev-machine chore, not a CI concern).
- Acceptance A-1 green on any laptop.
- Manual smoke A-2 green on a physical iPhone **on demo morning**, not on every push.
