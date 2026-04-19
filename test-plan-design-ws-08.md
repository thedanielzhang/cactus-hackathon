# Test plan — Workstream WS-08 Commit-review (second on-device Gemma)

## Workstream summary

WS-08 owns R-08 (topic-boundary commit) and R-26 (commit-review on a second on-device Gemma). The workstream ships two TypeScript modules in `apps/mobile/src/lib/`:

- `commitReview.ts` — `reviewStagedCall(staged, resolvedTopic, transcript) -> { decision, confidence, reason }`. Runs a second, non-function-calling Gemma loaded alongside FunctionGemma in the same Cactus runtime. Start with Gemma-3 270M base; optional step up to Gemma-3/4 1B if memory permits. One-shot negative example in prompt (salmon→tuna). Reasoning-field-first-then-decision ordering. `REVIEW_STAGED_CALL_TOOL` declares args `{decision:'commit'|'discard', confidence:number, reason:string}`. `defer` added only post-CP2.
- `commit-loop.ts` — `runCommitLoop({dispatcher, eventSink})`. Subscribes to `topic_changed`. For each `topic_changed`, calls `dispatcher.getStagedForTopic(prevTopicId)` (WS-09 interface), invokes `reviewStagedCall` per staged call, emits `tool_committed` or `tool_discarded` envelopes via the dispatcher's commit/discard emit paths. Defers (post-CP2) carry into next topic's buffer with a max 1-topic carry enforced outside the prompt.

**Non-negotiable test constraints:**
1. **Autonomous only.** No human judgment in tests. The Gemma critic output is replaced by a recorded-fixtures harness in unit/contract/integration; on-device runs pin `temperature:0, topK:1, forceTools:true` and assert only on tolerant shape (decision is one of `commit|discard`, confidence in `[0,1]`). No test reads Gemma prose to "verify review quality."
2. **Regression guards.** When WS-00 changes `ToolCommittedPayload` or `ToolDiscardedPayload` shape, WS-08 tests fail at parse time. When WS-09 changes `getStagedForTopic(topicId)` signature, WS-08 consumer tests fail at compile time.
3. **Gold fixture.** The salmon→tuna contradiction — staged `check_local_inventory({item:"salmon"})` + staged `check_local_inventory({item:"tuna"})` under one topic; expected review outcome = discard salmon, commit tuna.

**Dependency direction for tests:**
- Upstream: WS-00 (payload types, `staging_id` helper), WS-06 (shared Cactus runtime instance; not a test contract — shared-process coupling), WS-09 (`getStagedForTopic` + commit/discard emit paths).
- Downstream: WS-10/11/12 consume the emitted `tool_committed`/`tool_discarded` envelope shapes, not WS-08 source. WS-08 ships `commit_review_fixtures.json` so they test without running WS-08.

---

## Unit tests

Pure TS, no Cactus runtime, no network. Located at `apps/mobile/src/lib/__tests__/commitReview.test.ts` and `apps/mobile/src/agent/__tests__/commit-loop.test.ts`. Vitest.

The Gemma call inside `reviewStagedCall` is dependency-injected (`CactusLM.complete`-shaped callable) so unit tests substitute a fake that returns recorded JSON fixtures verbatim. Fixtures live at `apps/mobile/src/lib/__fixtures__/commit_review/*.json`.

**U-1. `reviewStagedCall` happy-path commit.**
- Input: hand-authored `ToolStagedPayload` for `check_local_inventory({item:"salmon"})`, resolved topic `"negotiating quantity"`, transcript where speaker confirms salmon quantity.
- Fake `lm.complete` returns fixture `commit_review/salmon_commit.json` (decision:`commit`, confidence:0.9, reason non-empty string).
- Assert `decision==="commit"`, `confidence` in `[0,1]`, `reason` string length > 0.
- Do NOT assert reason content — that is quality-by-reading and forbidden.

**U-2. `reviewStagedCall` happy-path discard.**
- Input: staged `check_local_inventory({item:"salmon"})`, resolved topic `"negotiating quantity"`, transcript where speaker switches to tuna.
- Fake `lm.complete` returns fixture `commit_review/salmon_tuna_discard.json`.
- Assert `decision==="discard"`.

**U-3. Decision ordering (reasoning-field-first-then-decision).**
- Assert the prompt template emitted by `buildReviewPrompt(...)` lists `reason` (or equivalent rationale field) before `decision` in the tool args schema definition — consistent with web-cactus §R-08 structured-output best practice.
- Test reads `REVIEW_STAGED_CALL_TOOL.parameters.properties` and asserts `Object.keys(properties)` ordering: `["reason","decision","confidence"]` (or whichever final spec freezes in; the assertion pins the contract).

**U-4. One-shot negative example present in prompt.**
- Assert `buildReviewPrompt(...)` output contains the exact salmon→tuna contradiction one-shot (literal substring assertion on the anchoring example text, checked against `apps/mobile/src/lib/__fixtures__/commit_review/one_shot_negative.txt`).
- Guards against a future refactor silently dropping the anti-commit-bias anchor.

**U-5. Defer-carry rule (post-CP2 feature, gated behind flag).**
- Input: two staged calls under topic T1. Fake LM returns `decision:"defer"` for one.
- Step: call `runCommitLoop` handler twice — first `topic_changed(T1→T2)`, then `topic_changed(T2→T3)`.
- Assert: deferred call carries from T1's buffer into T2's review on the first transition. On the second transition, if still undecided, it is force-committed-or-discarded (max 1-topic carry). Assert the deferred call does NOT appear again in T3's review.
- Flag: test skipped unless `ENABLE_DEFER=true` env. Decision ownership stays with WS-08 on whether defer ships.

**U-6. Two-option mode (pre-defer).**
- With `REVIEW_STAGED_CALL_TOOL` in 2-option config, fake LM returning `decision:"defer"` (model hallucination) must be rejected.
- Assert `reviewStagedCall` throws or falls back to a deterministic `discard` with `reason` tagging "invalid decision coerced to discard" (choice pinned here; implementer picks, test asserts whichever).

**U-7. `commit-loop.ts` dispatches reviews per topic boundary.**
- Mock `dispatcher` with `getStagedForTopic(topicId)` returning `[staged_salmon, staged_tuna]` for T1 and `[]` for T2.
- Fake `reviewStagedCall` returning `{decision:"discard"}` for salmon, `{decision:"commit"}` for tuna.
- Run handler on a `topic_changed(T1→T2)` event.
- Assert dispatcher received exactly one discard emit for `staged_salmon.staging_id` and one commit emit for `staged_tuna.staging_id`. No other emits.

**U-8. Commit-loop idempotency.**
- Fire the same `topic_changed` event twice.
- Assert: dispatcher receives the commit/discard emits exactly once total (dedup by `staging_id` inside commit-loop or dispatcher — whichever owns it, test asserts observed behavior).
- Regression guard against replay causing double-execute downstream.

**U-9. Malformed LM output → deterministic fallback.**
- Fake LM returns `functionCalls: []` (tool call omitted entirely).
- Assert `reviewStagedCall` returns a deterministic fallback decision (spec says `discard` with `confidence:0`, `reason:"critic_missing_tool_call"`) rather than throwing mid-commit-loop. No ambiguous "commit by default" — tiny-critic commit-bias risk from web-cactus §R-08 gotchas.

**U-10. LM wrong-shape output → 3-tier extractor + reject.**
- Fake LM returns JSON-in-text instead of structured `functionCalls`. Assert the 3-tier extractor lifts it. Fake LM returns garbage; assert rejection path per U-9.

---

## Contract tests

Contract = shape of function signatures and of emitted envelopes. When WS-00 or WS-09 change, these fail.

**C-1. `reviewStagedCall` return shape pinned against WS-08's workstream-declared signature.**
- Import the type: `import type { ReviewResult } from '@/lib/commitReview'`.
- Assert via `tsd` (or equivalent) that `ReviewResult` is structurally identical to `{decision: "commit"|"discard"|"defer", confidence: number, reason: string}`.
- Assert at runtime that the Zod schema `ReviewResultSchema` parses `{decision:"commit", confidence:0.9, reason:"ok"}` and rejects `{decision:"yes"}`, `{confidence:"high"}`, missing `reason`.

**C-2. Producer contract: commit-loop emits `ToolCommittedPayload` matching WS-00 schema.**
- Import `ToolCommittedPayloadSchema` from `@cactus/api-types` (WS-00).
- Run commit-loop with fake LM returning commit for the tuna staging.
- Capture the envelope handed to `eventSink`; Zod-parse with `ToolCommittedPayloadSchema.parse(envelope.payload)`.
- Assert parse succeeds; assert `envelope.kind === "tool_committed"`; assert `envelope.payload.staging_id === staged_tuna.staging_id` (reuses WS-00 `makeStagingId`).

**C-3. Producer contract: commit-loop emits `ToolDiscardedPayload` matching WS-00 schema.**
- Same as C-2 but for discard path; assert `payload.reason` is a non-empty string.

**C-4. Consumer contract: `getStagedForTopic` signature pinned against WS-09.**
- Import `Dispatcher` type from `@cactus/dispatcher` (WS-09). Assert via `tsd` that `Dispatcher["getStagedForTopic"]` has signature `(topicId: string) => ToolStagedPayload[]`.
- If WS-09 changes the name (e.g., to `stagedForTopic`) or return type (e.g., to `Promise<...>`), this test fails at compile.

**C-5. Consumer contract: commit/discard emit paths exist on dispatcher.**
- Assert `typeof dispatcher.emitCommit === "function"` and `typeof dispatcher.emitDiscard === "function"` (or whatever WS-09's final names are — this test pins the contract).
- If WS-09 renames, compile fails.

**C-6. `REVIEW_STAGED_CALL_TOOL` shape round-trip.**
- Assert `REVIEW_STAGED_CALL_TOOL` can be passed to a `CactusLM.complete` `tools` param without type error (uses the same upstream tool-schema type as `localAnalysis.ts:LOCAL_ANALYSIS_TOOL`).
- Regression: if WS-06 upgrades Cactus SDK and the tool type changes, WS-08 breaks at compile.

**C-7. `staging_id` stability across review cycle.**
- Hand-author a staged payload with known `(call_id, topic_id, tool, args)`. Pass through commit-loop → commit emit. Assert emitted `ToolCommittedPayload.staging_id` equals `makeStagingId(call_id, topic_id, tool, args)` from WS-00. Guards against commit-loop recomputing or corrupting the id.

---

## Mock contract

WS-08 publishes `packages/api-types/fixtures/commit_review_fixtures.json` on day 1 for downstream (WS-10, WS-11, WS-12) to unit-test against without running the real critic. Shape is pinned by WS-00's `ToolCommittedPayload` / `ToolDiscardedPayload` via a Zod validation step at fixture-load time.

**Contents:**
```json
{
  "salmon_commit": {
    "staged": {
      "staging_id": "a1b2c3d4e5f6",
      "tool": "check_local_inventory",
      "args": { "item": "salmon" },
      "rationale": "speaker asked for salmon",
      "kind": "local"
    },
    "resolved_topic": { "topic_id": "t1", "label": "negotiating quantity", "confidence": 0.82 },
    "critic_raw": {
      "response": "...",
      "functionCalls": [{
        "name": "review_staged_call",
        "args": { "reason": "topic resolved; salmon request still valid", "decision": "commit", "confidence": 0.92 }
      }]
    },
    "expected_envelope": {
      "kind": "tool_committed",
      "payload": {
        "staging_id": "a1b2c3d4e5f6",
        "tool": "check_local_inventory",
        "args": { "item": "salmon" }
      }
    }
  },
  "tuna_contradiction_discard": {
    "staged": {
      "staging_id": "f6e5d4c3b2a1",
      "tool": "check_local_inventory",
      "args": { "item": "salmon" },
      "rationale": "speaker initially asked for salmon",
      "kind": "local"
    },
    "resolved_topic": { "topic_id": "t1", "label": "switching to tuna", "confidence": 0.88 },
    "transcript_slice": [
      { "speaker": "self", "text": "I need salmon for tomorrow" },
      { "speaker": "self", "text": "actually, make it tuna" }
    ],
    "critic_raw": {
      "functionCalls": [{
        "name": "review_staged_call",
        "args": { "reason": "speaker superseded salmon with tuna within topic", "decision": "discard", "confidence": 0.95 }
      }]
    },
    "expected_envelope": {
      "kind": "tool_discarded",
      "payload": { "staging_id": "f6e5d4c3b2a1", "reason": "speaker superseded salmon with tuna within topic" }
    }
  }
}
```

**Fixture-validation test (runs in WS-08's own suite, not downstream):**
- Load `commit_review_fixtures.json`. For each entry, Zod-parse `staged` with `ToolStagedPayloadSchema`; parse `expected_envelope.payload` with the appropriate committed/discarded schema. Fixture parse failure is a test failure — guards against drift when WS-00 moves.

**Downstream usage pattern (WS-10/11/12 sample test):**
```ts
import fixtures from '@cactus/api-types/fixtures/commit_review_fixtures.json';
import { ToolCommittedPayloadSchema } from '@cactus/api-types/events';

test('tool executor handles committed salmon', async () => {
  const envelope = ToolCommittedPayloadSchema.parse(
    fixtures.salmon_commit.expected_envelope.payload
  );
  const result = await executor.execute(envelope.tool, envelope.args, ctx);
  expect(result.status).toBe('ok');
});
```
Downstream never runs `reviewStagedCall`.

---

## Integration tests

WS-08 + WS-09 + WS-01 wired together with a mock Gemma backend. Located at `apps/mobile/src/agent/__integration__/commit_review_integration.test.ts`. Runs in Node, no device, no Cactus dylib (`CactusLM` replaced by a `MockCactusLM` at the module boundary).

**I-1. Salmon→tuna contradiction end-to-end (in-memory).**
- Setup:
  - Real `@cactus/dispatcher` (WS-09) with `InMemoryEventLog` stub (WS-01 day-0.5 deliverable).
  - Real `runCommitLoop` (WS-08).
  - `MockCactusLM.complete` configured with a response table keyed by staged `staging_id`: salmon-staging → `discard` fixture; tuna-staging → `commit` fixture.
- Script:
  1. Append `utterance{speaker:"self", text:"I need salmon"}` to event log.
  2. Dispatcher absorbs, receives `tool_staged{staging_id:S_salmon, tool:check_local_inventory, args:{item:"salmon"}, topic_id:T1}` from a hand-authored WS-06 emission.
  3. Append `utterance{speaker:"self", text:"actually tuna"}`.
  4. Emit `tool_staged{staging_id:S_tuna, args:{item:"tuna"}, topic_id:T1}`.
  5. Emit `topic_changed(T1→T2)`.
  6. Wait for commit-loop to drain.
- Assertions:
  - Event log contains exactly one `tool_discarded{staging_id:S_salmon}`.
  - Event log contains exactly one `tool_committed{staging_id:S_tuna, tool:check_local_inventory, args:{item:"tuna"}}`.
  - Both events land with `ts` >= the `topic_changed` event's `ts`.
  - No events for staging ids other than those two.
  - Zod-parse every emitted envelope against WS-00 schemas; parse failure fails the test.

**I-2. Empty staged buffer at topic boundary.**
- `topic_changed` fires with no staged calls for the prev topic.
- Assert: no `tool_committed` or `tool_discarded` events emitted. Commit-loop does not invoke `MockCactusLM.complete`.

**I-3. LM failure → loop survives.**
- `MockCactusLM.complete` throws on first call.
- Assert: commit-loop catches, emits `tool_discarded` with `reason` prefix `"critic_error:"` for the failing staging, continues to the next staging. No unhandled rejection escapes.

**I-4. Time-slice configuration (single Gemma fallback).**
- Flag: `CACTUS_DUAL_RESIDENT=false`.
- Commit-loop must reload weights between staging and critic roles (simulated here via a `MockCactusLM` that tracks `lastLoadedModel` and asserts swaps happened).
- Assertion target: both configurations (dual-resident and time-slice) produce identical event-log output for the I-1 script. Only latency differs (not asserted — latency isn't automatable under mocks).

**I-5. On-device integration smoke (gated, manual-trigger).**
- File: `apps/mobile/src/agent/__device__/commit_review_device.test.ts`. Skipped by default; runs under `RUN_DEVICE_TESTS=true` on a physical iPhone with Cactus dylib present.
- Real `CactusLM` + real Gemma-3 270M base weights. `temperature:0, topK:1, forceTools:true`.
- Input: salmon→tuna fixture transcript (same as I-1) replayed into dispatcher.
- Tolerant assertions:
  - `envelope.kind` is `"tool_committed"` OR `"tool_discarded"` (never a crash, never a third value).
  - `decision` is one of `commit|discard` for both stagings.
  - At least one of {salmon→discard, tuna→commit} holds — not both sides (accounts for the 61.6% BFCL accuracy and one-shot prompt sensitivity of a 270M critic).
- Never asserts on `reason` text content.

---

## Acceptance test

One command: `pnpm --filter mobile test:acceptance:ws08`. No network. No device. Replayed `MockCactusLM` responses loaded from `commit_review_fixtures.json`.

**A-1. Salmon→tuna contradiction acceptance (workstreams.md WS-08 acceptance signal).**
- Setup identical to I-1: real dispatcher + commit-loop + mock LM wired against fixture table.
- Script drives the full salmon→tuna contradiction transcript end-to-end via pre-recorded events replayed from `server/tests/fixtures/salmon_tuna_contradiction.jsonl` (ships alongside `salmon.jsonl` from WS-06).
- Pass criteria:
  1. Exactly one `tool_discarded` emitted, with `staging_id` matching the salmon staging.
  2. Exactly one `tool_committed` emitted, with `staging_id` matching the tuna staging and `args.item === "tuna"`.
  3. Both events emitted at topic_end (after `topic_changed` envelope seq, not before).
  4. Every emitted envelope Zod-parses against WS-00 schemas.
- Single-command invocation; exits 0 on pass, nonzero on any assertion failure. Suitable for CI.

---

## Regression hooks

Hooks = tests that are designed to fail specifically when a named upstream contract changes, so the failure explains the problem.

**R-1. WS-00 `ToolCommittedPayload` shape change.**
- `C-2` uses `ToolCommittedPayloadSchema.parse(...)`; `I-1` re-parses emitted envelopes. If WS-00 adds a required field, renames `staging_id`, or changes `args` type, both fail with a clear Zod error message identifying the field.
- Additional test `R-1a`: a "canary" test that imports `ToolCommittedPayload` type and asserts via `tsd` that the currently-known field set is exactly `{staging_id, tool, args}`. If WS-00 adds a new field (even optional), R-1a fails and forces WS-08 author to audit the new field.

**R-2. WS-00 `ToolDiscardedPayload` shape change.**
- Symmetric to R-1: `C-3` parses live; `R-2a` tsd-pins the field set to `{staging_id, reason}`.

**R-3. WS-09 `getStagedForTopic` signature change.**
- `C-4` compile-asserts the signature. Any rename (to `getStagedCallsForTopic`, `stagedForTopic`, etc.) or type change (to `Promise<ToolStagedPayload[]>`) breaks the build, not just the runtime.

**R-4. WS-09 commit/discard emit API change.**
- `C-5` compile-asserts presence of `dispatcher.emitCommit` / `dispatcher.emitDiscard` (names TBD — WS-09 + WS-08 sync once before merge). Any rename breaks the build.

**R-5. WS-00 `staging_id` computation change.**
- `C-7` recomputes `makeStagingId(call_id, topic_id, tool, args)` from WS-00 and compares to the staged payload's id. If WS-00 changes the hash-input order, the truncation length, or the hash algo, this fails immediately with a direct equality mismatch.

**R-6. WS-06 `ToolStagedPayload` emit shape change (indirect).**
- `I-1`'s hand-authored staged emission parses with `ToolStagedPayloadSchema`. If WS-06 and WS-00 drift (e.g., WS-00 adds `kind` as required but WS-06 still emits without), I-1 fails at parse.

**R-7. Fixture-schema drift guard.**
- Running `pnpm --filter api-types test` after any WS-00 change re-validates `commit_review_fixtures.json`. If the fixture no longer parses, the WS-00 author is forced to update the fixture in the same PR.

---

## Autonomy notes

**What is automatable (and covered above):**
- All unit, contract, mock-contract, integration (with `MockCactusLM`), and acceptance tests run headless in CI with no device, no dylib, no network. The fixture-replay harness is the single point of Gemma substitution and is pinned to WS-00 schemas.
- Regression hooks are compile-time or parse-time assertions — they fail loudly and early, not subtly.

**What is NOT automatable:**
- **Day-1 dual-Gemma benchmark (R-26 open question).** Memory + thermals for two Gemmas co-resident on the target iPhone is a physical-device measurement. Cannot be simulated in CI — iOS process memory limits, thermal throttling, and Cactus dylib behavior on-device are all hardware-bound. This is a **manual smoke run on day 1**, not a CI test. Owner (VAH) runs: load FunctionGemma-270M + Gemma-3 270M base in the same `CactusLM` process, execute 20 paired staging+critic cycles on the salmon transcript, record peak RSS and whether `ProcessInfo.thermalState` reports `.fair` or worse. Pass criteria: no OOM, thermal state never reaches `.serious`. Failure = switch to time-slice fallback (single Gemma reloaded between roles).
- **On-device critic accuracy.** The 270M critic's decision accuracy on arbitrary contradictions is not asserted by any test. Tolerant on-device smoke (I-5) only checks shape and the gold fixture. "Does it correctly discard every stale call in a held-out set" is a manual pre-demo validation — not a CI gate. The heuristic fall-backs in `commit-loop` (deterministic discard on malformed output, U-9) are the autonomous safety net.
- **Latency.** Per-review latency target (~1s per staged call on-device) is a measurement, not an autonomous assertion. Measured in the day-1 benchmark alongside memory.

**Configuration flags tests must support:**
- `CACTUS_DUAL_RESIDENT` (`true`|`false`) — dual-resident vs time-slice. I-4 covers time-slice; I-1 covers dual-resident; both modes must produce identical event-log output for the fixture script. Flag threads through `commitReview.ts` so a single environment variable pivots the whole suite.
- `ENABLE_DEFER` (`true`|`false`) — three-option vs two-option `REVIEW_STAGED_CALL_TOOL`. U-5 runs only when true; U-6 runs only when false.
- `RUN_DEVICE_TESTS` (`true`|`false`) — gates I-5. Never true in CI.

**Autonomous regression position:** for hackathon velocity, the replay-fixture harness is the authoritative regression signal. The real on-device critic is validated manually before each of CP2 and CP3 demo dry-runs (per plan.md demo-dry-run checklist CP3 step 3) and is not a CI gate. If dual-resident fails on day 1, the test plan stands unchanged — only I-4 becomes the primary integration path and I-1 is marked "skipped under time-slice" or run against a single-Gemma fake.
