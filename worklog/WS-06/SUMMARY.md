**Status:** partial

# WS-06 — On-device STT + agent tick (R-24, R-05)

R-IDs: R-24 (Cactus STT, each side transcribes itself), R-05
(FunctionGemma agent tick on each confirmed utterance + each
`topic_changed`). Heuristic-primary per plan.md Phase 2.5;
FunctionGemma decoration deferred.

## What shipped

### Production code
- `apps/mobile/src/lib/streamProcessor.ts` — `makeStreamProcessor({sttRef,
  speakerLabel, onConfirmedDelta})`. PCM-drain FIFO + confirmed-segment
  re-emission. No `cactus-react-native` import (fake-friendly `SttHandle`).
- `apps/mobile/src/lib/staging.ts` — `produceStagedCalls(input, opts)` ->
  `{topic_guess, staged: ToolStagedPayload[]}`. Heuristic primary, LM
  optional decorator. `staging_id` via WS-00 `makeStagingId` helper.
  Filters by enabled-tool catalog; derives `tool_kind` from catalog.
- `apps/mobile/src/lib/localAnalysis.ts` — cloned + extended with salmon
  / on-call heuristics. 3-tier extraction preserved. `HEURISTIC_RATIONALE`
  exported.
- `apps/mobile/src/agent/pipeline.ts` — `startAgentPipeline(opts)` ->
  `{stop(), injectTopic(t)}`. Stream-processor -> tick -> event-sink.
  Single-flight tick guard; dedup on `staging_id`. Emits only
  `speaker:"self"` (WS-00 emit-path contract). No singleton Cactus
  runtime; handles injected by WS-14 caller.

### Mock contracts (demo-unblocking)
- `apps/mobile/src/lib/staging.fixtures.ts` — 5 `ToolStagedPayload[]`
  arrays keyed by salmon-script turn (1, 3, 4, 7, 8). All 6 entries parse
  via Zod; `staging_id`s pre-computed via `makeStagingId`. Consumed by
  WS-08 + WS-09 tests. Absent turns (2, 5, 6) mean "no new staging".
- `fixtures/events/salmon.jsonl` — 8-turn utterance sequence for PRD §2
  Demo A. `call_id="call_salmon_demo"`, monotonic `seq`, Alice's-POV.
  Consumed by **WS-05** (`ws_05_topic_projection.py:65`), **WS-09**
  (`packages/dispatcher/src/salmon-replay.test.ts`), **WS-06** acceptance
  case. All three currently green.
- `fixtures/events/oncall.jsonl`, `fixtures/events/salmon_tuna_discard.jsonl`
  — sibling fixtures for Demo B / contradiction case.

**Path note:** `workstreams.md` §WS-05/§WS-06 and `test-plan-design-ws-06.md`
§M-1 name `server/tests/fixtures/salmon.jsonl`. Actual fixture ships at
`fixtures/events/salmon.jsonl` (top-level cross-WS tree WS-00 adopted).
All downstream consumers already read the actual path; spec references
are stale but not blocking.

### Support
- `scripts/gen_fixtures_ws06.py` — Pydantic-validated fixture regenerator.
- `scripts/no-inline-events.sh` ALLOWED_PATHS includes `staging.fixtures.ts`
  + `gen_fixtures_ws06.py`.
- `fixtures/events/README.md` — Alice's-POV speaker convention + regen steps.

### Tests (26 passing)
Location: `apps/mobile/src/{lib,agent}/__tests__/*.ws-06.test.ts`.
- `streamProcessor.ws-06.test.ts` (4) — U-1.1 backpressure, U-1.2 speaker-
  label stamping, U-1.3 empty-delta no-op, U-1.4 stop teardown.
- `staging.ws-06.test.ts` (19) — U-3.1..U-3.4 + U-3.7..U-3.8 heuristic
  triggers; U-4.1..U-4.6 `produceStagedCalls` boundary; C-1.1/C-1.2
  contract; **A-1.3 x4 acceptance turns replaying `fixtures/events/
  salmon.jsonl`**.
- `pipeline.ws-06.test.ts` (3) — pipeline integration slice (in-memory
  event sink, topic injection, single-flight tick).

## Acceptance — PRD test passing; Makefile target missing

The brief's critical assertion — "unit test produceStagedCalls against
salmon transcript fixture; assert `staged[0].tool === "check_local_
inventory"` at right turn" — is implemented + green as
`staging.ws-06.test.ts` > "A-1.3 turn 1 (Alice salmon) -> staged[0].tool
=== 'check_local_inventory'". Run:

```
pnpm --filter @cactus/mobile exec vitest run ws-06
=> Test Files 3 passed (3) | Tests 26 passed (26)
```

The full salmon-script staging sequence also asserts turn-3 qty-only
`log_purchase_to_sheet`, turn-7 qty-and-price variant, and turn-8
`update_local_todo{status:"done"}`. Physical-iPhone smoke (A-2) deferred
to demo morning per the dispatch brief (hardware unavailable).

**Blocker on the `make test-ws-06` deliverable:** the target is missing
from `Makefile`; all 12 peer workstreams have their target but WS-06
does not. `make test-ws-06` currently exits with "No rule to make target".
See `worklog/WS-06/escalation-1.md` — this is a one-block Makefile append
the team lead needs to land (session 3 ws-lead lacks Agent tool, so
Appendix-A dispatch cannot happen in-session).

## In-WS decisions (no new DECs proposed)

1. **Heuristic primary; LM decorates.** `produceStagedCalls` always runs
   `analyzeTranscriptHeuristically` first, then merges an LM result if
   provided. Policy (§U-4.2): heuristic owns `tool` + `args` on the
   scripted path; LM contributes `rationale` on matching tuples; LM-only
   seeds are appended (still catalog-filtered). Matches plan.md §2.5.
2. **Injected handles, no singleton Cactus runtime.** `pipeline.ts`
   accepts `sttRef` and `cactusLM` via opts — caller (WS-14) constructs
   the real handles once and passes them to BOTH the WS-06 staging
   pipeline AND the WS-08 commit-review loop. Decouples shared-process
   coupling from contract coupling; WS-08 has no edit-collision risk
   on this file.
3. **`ConfirmedDelta` uses `Date`, not ISO string.** Wire format is ISO-
    8601 (WS-00); in-memory pipeline form stays `Date` so envelope-
   build site canonicalizes with `.toISOString()` at the boundary.
4. **Single-flight tick with trailing re-run.** If a tick is in flight
   when a new utterance lands, queue at most one re-tick — avoids the
   N-ticks-for-N-utterances race on bursty audio.
5. **Dedup on `staging_id`.** Pipeline tracks an in-memory set of emitted
   ids; re-emits dropped. Args change -> new id, so price-updated
   purchase rows do surface as fresh events.
6. **Heuristic fallback on LM throw.** Caught inside `produceStagedCalls`;
   `merged = heuristic` and execution continues. Matches §U-4.3.
7. **Fixtures rendered from Alice's client POV.** Mirror-view is
   consumer-side relabeling.
8. **Absent turns in `SALMON_STAGED_CALLS` != empty arrays.** Turns 2,
   5, 6 omitted entirely; consumer tests use `Object.entries(...)` so
   they can distinguish.

## Cross-WS decisions to record

None proposed. All in-WS choices fit inside DEC-001..DEC-008.

## Open followups

### For team lead (1 action, low effort)
- Append `make test-ws-06` target to `Makefile` per `escalation-1.md`:
  ```makefile
  test-ws-06:
  	@command -v pnpm >/dev/null && pnpm --filter @cactus/mobile exec vitest run ws-06 || echo "SKIP: pnpm not installed"
  ```
  Also add `test-ws-06` to the `.PHONY` line on Makefile:8.

### Demo-morning (not regression-gated)
- A-2 physical-iPhone smoke — "I need 15 pounds of salmon", observe
  `check_local_inventory` event in dev tools within 2s.

### Optional
- FunctionGemma replay fixture (`functiongemma.replay.json` per test-plan
  §A-2) — end-to-end U-4.2 coverage. Not blocking; U-4.2 currently
  uses an inline LM stub.
- `salmon_alice.wav` + `salmon_alice.segments.json` for the WAV-replay
  I-1 integration path. Current integration slice uses a synthetic STT
  fake; sufficient for the R-24/R-05 surface.

## Iteration counter

Iterations used: **2** of 3 max (session 3 dispatch cap). Phase:
**B-impl-landed-no-dispatch-iter-2**. Blocked on Agent tool availability
in this session — see `escalation-1.md`.
