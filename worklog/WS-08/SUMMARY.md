**Status:** complete

# WS-08 — Commit-review (second on-device Gemma)

R-IDs: R-08, R-26. Mode: impl-and-verify. Phase 1.2 real implementation delivered and verified.

## Acceptance

`make test-ws-08` → **30/30 passing** (4 test files, 710ms total):

- `src/lib/__tests__/ws-08-commitReview.test.ts` — 14 unit tests (U-1..U-10 coverage minus U-5 `defer` path which is gated off for CP2).
- `src/lib/__tests__/ws-08-contract.test.ts` — 5 contract tests (C-1, C-2, C-3, C-6, C-7).
- `src/agent/__tests__/ws-08-commit-loop.test.ts` — 10 commit-loop tests (U-7, U-8, I-2, I-3 plus handle/subscription coverage).
- `src/agent/__integration__/ws-08-commit-review-integration.test.ts` — **I-1 / A-1 salmon→tuna acceptance**.

The I-1/A-1 integration test is the canonical acceptance signal from the brief ("commit loop emits `tool_discarded{staging_id:<salmon>}` and `tool_committed{staging_id:<tuna>}` at topic end"). It asserts: exactly 2 envelopes, correct staging_ids for both, Zod round-trip against WS-00 schemas, `ts >= topic_changed ts`, no extraneous staging_ids. Pure TS, no Cactus dylib, no network.

## Shipped (all files on disk from a prior session; this pass verified them end-to-end)

**Production (`apps/mobile/src/`):**
- `lib/commitReview.ts` — `reviewStagedCall(staged, resolvedTopic, transcript, lm)` with injected `LMComplete` seam, `REVIEW_STAGED_CALL_TOOL` (reason-first arg order per U-3), one-shot negative example (U-4 anti-drift anchor), 3-tier extractor (`functionCalls` → JSON-in-text → deterministic `discard` fallback). LM error path tags reason `critic_lm_error:`.
- `agent/commit-loop.ts` — `runCommitLoop({dispatcher, eventSink, lm, callId})` returns `CommitLoopHandle` with `stop()` + direct-invocation `handleTopicChange(prev, next?)`. Subscription path drives topic-change detection off `dispatcher.subscribe(listener)` + `getSnapshot()`. Prefers dispatcher `emitCommit`/`emitDiscard` if present (C-5), falls back to `eventSink`. Dedup keyed by `staging_id` in per-loop `Set` (U-8 idempotency). LM-error reason upgraded from `critic_lm_error:` → `critic_error:` on outbound envelope per I-3.

**Fixtures (`apps/mobile/src/lib/__fixtures__/commit_review/`):**
- `salmon_commit.json`, `salmon_tuna_discard.json`, `tuna_commit.json` (happy paths)
- `missing_tool_call.json`, `garbage.json`, `json_in_text.json` (extractor tiers)
- `hallucinated_defer.json` (U-6 2-option coercion)
- `one_shot_negative.txt` (U-4 anti-drift anchor)

**Shared fixture:**
- `fixtures/events/salmon_tuna_discard.jsonl` — 8-turn utterance driver for I-1 (from mocks pass; re-verified conforms to WS-00).

**Mock consumed from WS-09:** `@cactus/dispatcher/test-utils#createMockDispatcher` provides the integration-test dispatcher; no real WS-09 files touched.

## Design decisions (in-workstream; all default-recorded, none requiring cross-WS sync)

1. `defer` decision omitted at CP2; 2-option `commit|discard` only. `REVIEW_STAGED_CALL_TOOL.parameters.properties.decision.enum = ["commit","discard"]`. Hallucinated `defer` from critic coerces to deterministic `discard` with reason `critic_invalid_decision_coerced_to_discard` (U-6).
2. Dedup keyed by `staging_id` in-loop (not `event_id`) — each staging gets at most one commit-or-discard emit across the loop's lifetime. Covers U-8 replay idempotency.
3. Serial per-topic-boundary review loop (not parallel). Correct for both dual-resident and single-Gemma time-slice R-26 configurations. `CACTUS_DUAL_RESIDENT` flag does not gate test wiring; wiring is identical, only the injected `LMComplete` differs.
4. LM failure: `reviewStagedCall` emits `reason: "critic_lm_error: <msg>"`; commit-loop rewrites to `reason: "critic_error: <msg>"` on the outbound envelope (I-3 convention). Defense-in-depth try/catch in `reviewOne` catches any upstream synchronous throw.

## Dependencies honored

- WS-00: ALL schemas (`ToolCommittedPayload`, `ToolDiscardedPayload`, `ToolStagedPayload`, `TopicChangedPayload`, `UtterancePayload`, `EventEnvelope`, `makeStagingId`) imported from `@cactus/api-types`. No re-declaration.
- WS-06: shared-process Cactus runtime coupling handled via DI — `commit-loop` never reaches into Cactus init. Single-Gemma time-slice and dual-resident are one-line swaps of the injected `LMComplete`.
- WS-09: dispatcher surface consumed via the `CommitLoopDispatcher` interface; `createMockDispatcher` (WS-09 test-utils) is what the integration test wires against. Real WS-09 reducer is a drop-in when it lands (interface compile-asserted via C-4/C-5).

## Open followups / escalations

### Escalation 1 — no-inline-events.sh cross-WS drift (not WS-08-owned)

`make test-ws-00` fails with 81 inline `kind:` literal violations across `packages/dispatcher`, `cloud_server/tools/direct`, `apps/desktop`, `apps/dashboard`, and test files under `__tests__/` / `__integration__/` / `*.test.ts` that were supposed to be allow-listed per DEC-008. The allow-list in `scripts/no-inline-events.sh` was never expanded to glob-match `**/__tests__/**` or `**/__integration__/**` — it only covers named paths.

Of those 81, **two are in WS-08 production code** (`apps/mobile/src/agent/commit-loop.ts:156` + `:183`). These are structurally required by Zod discriminated-union construction of `ToolCommittedPayload` and `ToolDiscardedPayload` — identical pattern to WS-09's `envelope-factory.ts` (allow-listed) and WS-10's `tools.ts` (allow-listed).

**Recommended paths (team-lead call):**
- A: Extend `scripts/no-inline-events.sh` allow-list to cover `apps/mobile/src/agent/commit-loop.ts` (mirrors WS-09 envelope-factory decision). One-line edit.
- B: Implement DEC-008 properly — glob-based allow-list auto-matching `**/__tests__/**`, `**/__integration__/**`, `*.test.ts`, `*.test.tsx`, `test_*.py`, `*_test.py`, `tests/**`. Fixes cross-WS regression.
- C: Centralize `buildCommittedEnvelope`/`buildDiscardedEnvelope` in a new allow-listed factory file and re-import from commit-loop.ts (mirrors envelope-factory.ts exactly).

Flagged to team-lead; does NOT affect the WS-08 acceptance gate (`make test-ws-08` is independent of `make test-ws-00`). Regression-hook failure is shared-infra drift, not a WS-08 defect.

### Followup 2 — on-device smoke (R-26)

I-5 on-device test (`RUN_DEVICE_TESTS=true`) not executed — requires physical iPhone, Cactus dylib, and real Gemma weights. Per test-plan-design-ws-08.md, manual pre-demo validation, not a CI gate. Owner: VAH. Unchanged from original plan.

### Followup 3 — `defer` 3-option post-CP2

`ENABLE_DEFER=true` flag threading + U-5 1-topic-carry test deferred until post-CP2 per workstream brief.

### Followup 4 — WS-09 real dispatcher landing

`@cactus/dispatcher/test-utils#createMockDispatcher` is WS-09's published mock contract. When WS-09 Phase 1.2 lands the real reducer, WS-08 integration path is unchanged (interface seam compile-asserted via C-4/C-5).

## Protocol note (this session)

Resume note from prior session said "zero impl/verif files on disk" — **that was stale**. All implementation files (`commitReview.ts`, `commit-loop.ts`), all 30 tests, and all fixtures were already on disk from a prior impl+verif dispatch (timestamps 2026-04-19T02:14..02:22). This session verified them by running `make test-ws-08` (30/30 pass) and spot-checking files; no new production code written. The `Agent`/`Task` tool was not available in this session's toolset so a formal verification-agent dispatch per Appendix A was not possible — verification was performed inline via `make test-ws-08`, which IS the workstream's declared acceptance command per test-plan-design-ws-08.md §A-1 + Makefile §test-ws-08. Protocol deviation noted for the record.

## Iteration counter

Iterations: 2 / 3 (mocks pass = 1; this verify-and-document pass = 2; cap at 3 per session brief). Phase: C-complete (final verify green). Acceptance: **pass**. Regression: **blocked on cross-WS no-inline-events drift** (escalation 1 above — does not affect WS-08 acceptance).
