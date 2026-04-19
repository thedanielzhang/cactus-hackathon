# Team-lead prompt review — alignment with existing spec docs

Review axis: do the team lead prompt's assumptions about the structure and content of `prd.md`, `plan.md`, `workstreams.md`, `test-plan-design-infra.md`, and the 17 `test-plan-design-ws-XX.md` files actually match those docs?

Reviewed file: `/Users/danielzhang/src/cactus-hackathon/implementation-team-lead-prompt.md`.

## Verdict

**ship-with-noted-fixes.** The prompt's structural assumptions about counts, naming conventions, and the mocks-first dispatch design are accurate. Two real misalignments need fixing before dispatch: (1) the `make checkpoint-cpN` target the run-checkpoint.sh script invokes is not defined anywhere in `test-plan-design-infra.md` — that doc defines the demo-script tests as **three commands per CP** (pytest mark + Playwright spec + Maestro YAML), not a single make target; (2) the "all 16 in parallel after WS-00" framing slightly overstates the design — WS-08 has a non-contract "shared Cactus runtime" coupling with WS-06 that mocks can't bridge for the on-device integration smoke. Plus several smaller noted fixes below.

## Misalignments

### M-1. `make checkpoint-cp1|cp2|cp3` targets do not exist in the spec [Phase 4 / Appendix D]

The prompt's `scripts/run-checkpoint.sh` shells `make "checkpoint-$(echo "$cp" | tr A-Z a-z)"` (Appendix D, line 444). The team lead prompt also acknowledges in Appendix D, lines 451–455, that "the make checkpoint-cpN targets are owned by the test infra (per `test-plan-design-infra.md` regression-command section). If they don't exist when the team lead runs Phase 0, write a stub Makefile target..."

Reality: `test-plan-design-infra.md`'s `Makefile` block (lines 276–417) does NOT define `checkpoint-cp1`, `checkpoint-cp2`, or `checkpoint-cp3` targets. It defines:

- `test-regression`, `test-py`, `test-ts`, `test-desktop-e2e`, `test-mobile-maestro`, `test-integration`, `test-slow`, `test-device`, `fixtures-record`, plus 17 `test-ws-XX` targets.

Per-CP commands are spelled out in the verification-agent workflow at lines 472–477: each CP gate is **three** commands run in parallel (pytest with `-m "acceptance and cp1"` + Playwright spec + Maestro YAML), not one make target.

**Fix options:**
- (a) Replace `make "checkpoint-$cp"` in Appendix D with the three-command sequence directly (`pytest -m "acceptance and cp1" && playwright test tests/e2e/cp1.spec.ts && maestro test tests/maestro/cp1_call_flow.yaml`), keyed off `$cp`.
- (b) Have Phase 0 write a small `Makefile` stub (TL-owned, separate from the test-infra Makefile) that aggregates the three commands into a single `checkpoint-cpN` target. The current prompt acknowledges this fallback but treats it as defensive; given the spec doc has no such target, it's actually the **default path** and should be written that way.

Either way: the current language ("if they don't exist when the team lead runs Phase 0, write a stub") is wrong — they will not exist, full stop.

### M-2. "All 16 in parallel after WS-00" overstates one specific coupling [Phase 1, Step 1.1]

The prompt (lines 99–104) says all 16 non-WS-00 workstreams can dispatch in one parallel batch because each "uses mocks for any other inter-workstream dependency." Spot-checking `workstreams.md` line 294:

> WS-08 inputs: "WS-00 → tool-event payload types. **WS-06 → shares the same Cactus runtime instance (not a contract — shared-process coupling).** WS-09 → `getStagedForTopic(topicId) -> ToolStagedPayload[]` + commit/discard emit paths."

WS-08 explicitly cannot mock its dependency on WS-06's Cactus runtime. The unit/contract/integration tests can use `MockCactusLM` (per `test-plan-design-ws-08.md` lines 23–26), so test-time parallelism works. But the **on-device dual-Gemma benchmark** (the WS-08 day-1 risk gate per `test-plan-design-ws-08.md` lines 288–289) physically cannot run before WS-06 has loaded FunctionGemma into the same Cactus runtime. This isn't a blocker for kicking WS-08's lead off in parallel (lead does test-mode work first), but the prompt should acknowledge that WS-08's *acceptance* depends on a real WS-06 runtime.

Less-significant cases where deps go beyond WS-00:
- WS-13 deps on WS-04 + WS-10/11/12 metadata (mock contract day 1 with hardcoded six-tool default — fine for parallel start).
- WS-14, WS-15 dep on WS-03 + WS-09 (mocks via `createPeerMock` + `createMockDispatcher` — fine).
- WS-12 deps on WS-11's shared router (stub from WS-11 day 1 — fine).
- WS-16 deps on WS-04 + WS-01 (msw stubs + fixture JSON — fine).

**Fix:** Soften "all 16 in parallel" to "all 16 dispatched in parallel; each lead develops against published mocks until its real dependencies land. WS-08's day-1 dual-Gemma benchmark is the one real-world gating measurement that requires WS-06's runtime to be alive — the team lead should expect that escalation specifically."

### M-3. Phase 4 says "demo verifiers ... using `scripts/run-checkpoint.sh` internally" but the script uses an undefined make target [Phase 4]

Compounds M-1. Until M-1 is fixed, Phase 4 demo verifiers will dispatch, the script will fail with `make: *** No rule to make target 'checkpoint-cp1'`, and the verifier worklog will record a non-deterministic "infrastructure missing" failure rather than a real CP pass/fail signal.

**Fix:** Resolve M-1 before Phase 4 can run. Phase 4's `scripts/run-checkpoint.sh internally` plumbing is the right design — the underlying issue is solely that the script's payload command needs to be the three-command sequence (or a real make target Phase 0 writes).

### M-4. PRD R-ID grouping is by section letter, not a flat index [Appendix A required reading]

The prompt's Appendix A tells the workstream lead "Read ./prd.md (sections covering your R-IDs)." PRD §5 is structured into sub-sections A-I, with R-IDs scattered non-contiguously inside each (e.g., section B "Audio & transcription" contains R-03, R-24, R-04, R-25 in that order; R-22 lives inside section E with R-09, R-10, R-11; R-23 and R-27 live inside section F with R-12, R-13, R-14). A WS lead with R-IDs spanning multiple letter-sections (e.g., WS-15 has only R-18, single section, fine; but the team lead's mental model of "PRD section by R-ID" doesn't map cleanly).

Severity: low. Each R-ID has a stable `#### R-NN:` heading, so a workstream lead can grep for their R-IDs and read top-to-`---` block per ID. The prompt could clarify "grep `#### R-<your-ID>:` and read the block to next `---`" rather than "sections covering your R-IDs."

**Fix:** Replace "sections covering your R-IDs" in Appendix A line 232 with "the `#### R-<your R-IDs>:` blocks (each block runs to the next `---` divider)."

### M-5. PRD §6 is concrete but covers only product scope, not contract scope [Constraints, line 194]

The prompt cites "PRD §6 'Out of scope' is binding" and says "If a workstream lead proposes adding scope, decline and record DEC." PRD §6 (lines 400–409) is concrete — 8 bullet items: real auth, group calls, tool authoring UI, TTS, auto-injection, TURN, Android, production hardening. These are all **product** features.

The realistic class of scope-creep escalations in this implementation will be **contract** decisions (e.g., "should `ToolStagedPayload` carry a `confidence` field?"). PRD §6 doesn't address those. The prompt should acknowledge that scope decisions split into:
- **Product scope** — PRD §6 binding (decline).
- **Contract / interface scope** — handled by team lead with a `DEC-NNN`, no PRD authority needed; but the team lead needs a separate guardrail (e.g., "additions to WS-00 schemas require WS-00's lead's sign-off, recorded as DEC").

**Fix:** Tighten the Constraints section: "PRD §6 binds product scope; contract/interface additions are TL-decided via DEC, with WS-00 lead sign-off required for schema changes."

### M-6. "10 implementation research files (3 in-repo + 7 web)" — count is right but the per-R-ID structure claim is partial [Required reading, Appendix A]

The prompt says "workstream leads use the slices relevant to their R-IDs" implying per-R-ID structure. Verified by spot-check:
- `implementation-research-web-cactus.md` has `## Per-requirement analysis` with R-05, R-08, R-13 subsections. ✓ Good.
- `implementation-research-web-frontend.md` has R-18, R-19, R-20, R-21 subsections, then a `## Notes for tech lead` section with cross-cutting topics like "The shared-TS-between-RN-and-Next decision (R-06)" — referenced in passing inside the notes. So WS-09's lead (R-06) needs to read the **notes** section, not a per-R-ID block.

The structure is per-R-ID for primary slices but cross-references in notes. Workstream leads searching only for their R-ID will miss the cross-references.

**Fix:** Appendix A's "implementation-research-*.md (10 files) — reference only; workstream leads use the slices relevant to their R-IDs" should add: "...AND grep the entire research directory for any mention of your R-IDs in case they appear in a Notes section of a different file."

### M-7. Phase 2 "5 workstreams affected" example is conservative [Phase 2.4]

Phase 2.4 says "Cross-cutting fixes (e.g., a contract change in WS-00 schemas that affects 5 workstreams)." Per the workstream table, **every** non-WS-00 workstream depends on WS-00, so a WS-00 schema change actually affects all 16. The "5" is illustrative but understates the real fan-out. Not a misalignment per se, but the example trains the team lead to under-estimate the blast radius of WS-00 changes.

**Fix:** Change "5 workstreams" to "every dependent workstream (a WS-00 schema change typically affects all 16)" in Phase 2.4.

## Confirmed-correct

- **R-ID count = 27.** Verified by `grep ^#### R-\d+:` of `prd.md`: R-01, R-02, R-03, R-24, R-04, R-25, R-05, R-06, R-07, R-08, R-26, R-09, R-10, R-22, R-11, R-12, R-23, R-27, R-13, R-14, R-15, R-16, R-17, R-18, R-19, R-20, R-21 = 27 entries. R-03 alone is marked superseded; no other gaps.
- **17 workstreams = WS-00 through WS-16.** ✓ Verified in workstreams.md §"Workstream table" (lines 9–27): exactly 17 rows; the table footer says "Total: **17 workstreams** (WS-00 + 16 implementers)."
- **WS-00 is the universal prerequisite.** ✓ Every other workstream has WS-00 in its `Depends on` column. WS-00's own deps are `—`.
- **17 test-plan-design-ws-XX.md files exist with consistent naming.** ✓ Verified `ls`: `test-plan-design-ws-00.md` through `test-plan-design-ws-16.md`, no gaps. WS-XX zero-padded, two digits.
- **Test plans concrete enough for verif agents.** ✓ Spot-checked `test-plan-design-ws-00.md` and `test-plan-design-ws-08.md`. Both define test names, file paths, fixture paths, exact assertions, and runner commands. A verif agent following Appendix C can implement directly.
- **`make test-regression` exists in test-plan-design-infra.md.** ✓ Defined at line 300, calls `test-py test-ts test-desktop-e2e test-mobile-maestro` with a <5min wall-clock budget.
- **17 per-WS Make targets exist.** ✓ Defined at lines 351–406 (`test-ws-00` through `test-ws-16`).
- **CP1/CP2/CP3 demo tests are defined somewhere.** ✓ Three Maestro YAMLs at `tests/maestro/cp{1,2,3}_*.yaml`, three Playwright specs at `apps/desktop/tests/e2e/cp{1,2,3}.spec.ts`, plus pytest `acceptance and cpN` mark — all in test-plan-design-infra.md.
- **PRD §6 exists and is concrete.** ✓ Lines 400–409, 8 bullet items each one-liner. Sufficient to decline product-scope expansions.
- **Re-dispatch is part of Phase 2.** ✓ Phase 2 step 3 says workstream leads resume from where they left off after escalation resolution. Decisions.md re-read on each re-dispatch (Appendix A line 238) makes sense given this design.
- **Math: 17 - WS-00 = 16.** ✓ Trivially correct.
- **workstreams.md "Test-plan implications" section accurately describes per-WS test shape.** ✓ Spot-checked WS-08, WS-13, WS-15 — each one-liner matches what the corresponding `test-plan-design-ws-XX.md` actually specifies.
- **Phase 4 dispatches "CP1, CP2, CP3 each get one" demo verifier.** ✓ Maps cleanly to the three CP-acceptance test sets defined in `test-plan-design-infra.md`. No CP1.5 or per-script variations exist; the three CPs are the only checkpoint identifiers in the spec.
- **Fixtures are agent-autonomous.** ✓ test-plan-design-infra.md §"Fixture catalog" + §"LLM determinism strategy" pin recorded-replay as the default; no test in the spec requires human input.
- **Appendix C verif agent reading list is correct.** ✓ Each verif agent reads its own `test-plan-design-ws-<NUM>.md`, plus `test-plan-design-infra.md` for runners/fixtures, plus the impl agent worklogs. Matches the actual division of content between those docs.

## Per-question findings

### Q1 — R-ID coverage

PRD §5 contains exactly 27 numbered requirements (R-01–R-27). Verified via `grep -c '^#### R-\d\+:' prd.md` — returned 27. Exact list (in document order, as headings appear in `prd.md`): R-01 (L124), R-02 (L132), R-03 (L147, **superseded**), R-24 (L150), R-04 (L159), R-25 (L167), R-05 (L180), R-06 (L188), R-07 (L200), R-08 (L208), R-26 (L216), R-09 (L229), R-10 (L237), R-22 (L255), R-11 (L264), R-12 (L276), R-23 (L284), R-27 (L293), R-13 (L311), R-14 (L319), R-15 (L333), R-16 (L341), R-17 (L349), R-18 (L366), R-19 (L378), R-20 (L386), R-21 (L392). R-03 is the only one marked superseded ("**SUPERSEDED BY R-24**" on line 147). No other gaps. **Prompt is correct.**

### Q2 — 17 workstreams + WS-00 as day-0 prereq

`workstreams.md` §"Workstream table" (lines 9–27) lists 17 rows; footer (line 29) says "Total: 17 workstreams". WS-00's `Depends on` column is `—`; every other row lists WS-00 as a dep. So WS-00 is the unique "no upstream deps" workstream.

But several non-WS-00 workstreams have **additional** declared deps that the prompt's "all 16 in parallel" framing doesn't acknowledge:
- WS-02: `WS-00, WS-01 (stub OK)` — mocked by InMemoryEventLog day 0.5.
- WS-03: `WS-02 (signaling contract)` — mocked by SignalingMsg union day 0.
- WS-05: `WS-00, WS-01 (stub OK)` — mocked.
- WS-08: `WS-00, WS-06 (shared Cactus runtime), WS-09 (staged buffer)` — WS-06 coupling is **not** mocked; explicitly called "shared-process coupling."
- WS-10: `WS-00, WS-09 (interface)` — mocked via interface defs.
- WS-11: `WS-00, WS-04 (token table)` — schema migration coupling.
- WS-12: `WS-00, WS-11 (shared router)` — mocked via WS-11 stub day 1.
- WS-13: `WS-00, WS-04, WS-10/11/12 (metadata)` — mocked via hardcoded six-tool default day 1.
- WS-14: `WS-00, WS-03, WS-09` — mocked via createPeerMock + createMockDispatcher.
- WS-15: `WS-00, WS-03, WS-07, WS-09` — mocked via similar fixtures.
- WS-16: `WS-00, WS-04, WS-01 (projections)` — mocked via msw + fixture JSON.

The mocks-first design **does** allow parallel dispatch in practice. But the prompt's claim is over-clean — see M-2.

### Q3 — Mock contracts per workstream

Spot-checked three:
- **WS-03** (workstreams.md L205): `createPeerMock({onLocalStream, onRemoteStream})` returns fake MediaStream. Concrete. **Implementation file path** specified in test-plan-design-ws-03.md L258: `packages/rtc/src/test-utils/createPeerMock.ts`. Real published mock.
- **WS-08** (workstreams.md L302): "Tool event shapes pinned by WS-00. WS-10/11/12 unit-test against hand-authored `tool_committed` envelopes without running WS-08." This is a **passive mock** — the WS-00 schemas + a downstream pattern, not a separate published file. test-plan-design-ws-08.md lines 113–168 add a real published file: `packages/api-types/fixtures/commit_review_fixtures.json` with concrete content. Concrete after all.
- **WS-13** (workstreams.md L410): "Day-1 `GET /users/:id/tools` with hardcoded six-tool default set." test-plan-design-ws-13.md lines 125–139 specifies the exact stub JSON content + `cloud_server/tools/stub_router.py` as the FastAPI router. Concrete.

**Note:** The four leaf workstreams (WS-08 actually has consumers but WS-14, WS-15, WS-16) have `Mock contract for dependents: N/A (leaf)` because nothing downstream depends on them. The prompt's "every workstream has published mock contracts" is therefore not literally true — the leaf workstreams correctly have nothing to publish. Minor language issue, not a real misalignment. The prompt template (Appendix A) handles this fine because `<MOCK-CONTRACTS>` would just be filled with "N/A (leaf)" for those.

### Q4 — test-plan-design-ws-XX.md naming

Verified via `ls`: 17 files, `test-plan-design-ws-00.md` through `test-plan-design-ws-16.md`, all two-digit zero-padded. Confirmed correct.

### Q5 — Verification agent test specs are implementable

Spot-checked WS-00 and WS-08 test plans. Both list test names, file paths, exact fixture paths, exact assertions, and runner-marker selectors. Examples:
- WS-00 L11: "test_staging_id_is_deterministic — `makeStagingId(\"call1\",\"topic1\",...)` called twice returns identical 12-hex string. Assert `/^[0-9a-f]{12}$/` and `result1 === result2`. Input: literal args. No I/O." — A verif agent can write this verbatim.
- WS-08 L27–32: "U-1. `reviewStagedCall` happy-path commit. Input: hand-authored `ToolStagedPayload`... Fake `lm.complete` returns fixture `commit_review/salmon_commit.json`... Assert `decision==="commit"`, `confidence` in `[0,1]`..." — Equally implementable.

The bigger concern is **fixture availability**: WS-00 fixtures (`packages/api-types/fixtures/events.json`, `staging_ids.json`) are required by WS-00 itself plus every dependent workstream. Per WS-00 L138: "committed day 0." Verif agents for WS-08 won't be able to run their fixture-loading tests until WS-00 ships. This is a real ordering constraint the prompt's Step 1.0 (WS-00 alone first) handles correctly.

### Q6 — Regression command in test-plan-design-infra.md

`make test-regression` defined at L300, runs `test-py test-ts test-desktop-e2e test-mobile-maestro` with a stated <5min wall-clock budget (L429). Per-workstream: 17 targets `test-ws-00` (L351) through `test-ws-16` (L405). All defined. ✓

### Q7 — Demo CP1/CP2/CP3 tests

Defined in two places in `test-plan-design-infra.md`:
- Maestro: `tests/maestro/cp1_call_flow.yaml`, `cp2_transcript_flow.yaml`, `cp3_commit_flow.yaml` (L133–135).
- Playwright: `e2e/cp1.spec.ts`, `cp2.spec.ts`, `cp3.spec.ts` (L154–156).
- pytest mark: `acceptance` + `cp1|cp2|cp3` markers in pytest config (referenced L44, L474).

Verification-agent workflow at L472–477 makes the per-CP run-command explicit:
```
For CP1: run the CP1 acceptance tests:
  pytest -m "acceptance and cp1"
  playwright test tests/e2e/cp1.spec.ts
  maestro test tests/maestro/cp1_call_flow.yaml
All three must pass.
```

Demo verifier could execute these. **But** no `make checkpoint-cp1` target wraps them — see M-1 / M-3.

Per-WS test plans (e.g., `test-plan-design-ws-15.md` L243–296) also define A-CP1 / A-CP2 / A-CP3 acceptance specs at the WS level — a Phase 4 demo verifier covering CP2 desktop would run `apps/desktop/tests/e2e/cp2.spec.ts` (top-level) and the WS-15 `tests/acceptance/ws15-cp2-understands.spec.ts` (workstream-level). The relationship between these two layers is implicit in the spec — top-level CP specs are the demo end-to-end; per-WS specs are the workstream's own CP acceptance against its declared upstream stubs.

### Q8 — PRD §6

Lives at `prd.md` L400–409. Eight concrete bullets:
- Real auth, multi-org, sharing
- Group calls (>2 participants) — stretch goal only
- Tool authoring UI
- TTS / agent speaking out loud
- Auto-injecting tool results into call audio
- TURN server / NAT traversal beyond same-network or public STUN
- Android client
- Production hardening

Each is unambiguous and would let the team lead deny a scope-add cleanly. ✓ Note however these are all **product** scope items; contract/interface scope sits elsewhere — see M-5.

### Q9 — Workstream lead reading PRD sections

PRD §5 organizes R-IDs by section letter A-I (call transport, audio, agent loop, topic, tool execution, cloud infra, iOS, desktop, dashboard). R-IDs are non-contiguous within sections (e.g., section B has R-03, R-24, R-04, R-25 in that order). A WS lead with R-IDs spanning multiple section letters (e.g., WS-14 = R-15, R-16, R-17 — all section G; WS-08 = R-08 (section D) + R-26 (section D) — single section) needs to grep for each `#### R-XX:` heading. Each R-ID block runs to the next `---` divider, so block extraction is well-defined. See M-4 for the recommended language tweak in Appendix A.

### Q10 — Re-dispatch design

Phase 2 step 3 (L128): "Re-dispatch the affected workstream lead(s) with the resolution as new context. They resume from where they left off." Phase 2 step 4 (L130–131): cross-cutting fixes spawn a coordination subagent to make the coordinated edit, then re-dispatch all affected leads. So re-dispatch is the explicit design. Appendix A L237–238 telling leads to "re-read decisions.md each time you're re-dispatched" is consistent and correct.

### Q11 — Implementation research per-R-ID

7 web research files at root + 3 in-repo files in subdirs (multi-agent-demo, voice-agents-hack, python-iriai-compose) = 10 files, matching the prompt. Spot-checked structure:
- `implementation-research-web-cactus.md` has `## Per-requirement analysis` with R-05, R-08, R-13 sub-sections. ✓
- `implementation-research-web-frontend.md` has R-18, R-19, R-20, R-21 sub-sections, then a `## Notes for tech lead` section that contains cross-cutting items including R-06 (which would be needed by WS-09's lead) and R-09's desktop variant inside an R-18 discussion. So per-R-ID extraction works for primary slices but misses cross-references.

See M-6 for the recommended addition.

### Q12 — 17 - 1 = 16 math

Trivially correct. ✓

### Q13 — workstreams.md "Test-plan implications" section accuracy

Spot-checked three:
- WS-08 (workstreams.md L492): "reviewStaged unit tests with hand-authored staged payloads + resolved-topic fixture; dual-Gemma benchmark is its own integration harness on device." — `test-plan-design-ws-08.md` Unit section + I-5 device test confirm both elements. ✓
- WS-13 (workstreams.md L497): "Stubbed registries feeding merge-view endpoint." — `test-plan-design-ws-13.md` L26 ("Subject under test: `cloud_server.tools.catalog.merge_tools(registry_rows, config_rows)`") confirms. ✓
- WS-15 (workstreams.md L498): "createMockDispatcher(state) + msw-stubbed REST; no device/browser mic needed for most screens." — `test-plan-design-ws-15.md` Unit section confirms (U-1 through U-6 use mocks; A-CP1/2/3 use Playwright + `--use-fake-device-for-media-stream`). ✓

### Q14 — `scripts/run-checkpoint.sh CP1|CP2|CP3` parameterization

The script (Appendix D L424) takes one of `CP1 | CP2 | CP3` and invokes `make "checkpoint-$(echo "$cp" | tr A-Z a-z)"`. The three checkpoints are the only checkpoint identifiers in the entire spec — no CP1.5, no per-demo-script variations (Demo A salmon and Demo B oncall both flow through the same CP1/CP2/CP3 gates per `prd.md` §3). Parameter set is correct.

The actual problem is the **make target the script invokes** — see M-1 / M-3.

### Q15 — Cross-cutting WS-00 changes affect how many workstreams

Per the workstreams table, WS-00 is in every other workstream's `Depends on` column. So a WS-00 schema change realistically affects **all 16** other workstreams, not "5." See M-7 for the language fix.

In practice, a **specific** WS-00 schema change might only affect a subset (e.g., adding a field to `UtterancePayload` only affects WS-06, WS-07, WS-09, WS-14, WS-15 — not WS-04 or WS-11). But the prompt's "5 workstreams" example trains the team lead to scope cross-cutting fixes too narrowly; "every dependent workstream" is the safer default until proven otherwise per change.

---

## Summary of fixes

Mandatory before dispatch:
1. **M-1 / M-3** — fix the `make checkpoint-cpN` issue. Either bake the three-command sequence into Appendix D directly or have Phase 0 write a real Makefile target.

Should-fix:
2. **M-2** — soften "all 16 in parallel" to acknowledge WS-08's shared-runtime coupling (and that mocks cover the test layer but not the day-1 device benchmark).
3. **M-5** — split the PRD §6 binding into product-scope (PRD §6 binding) vs interface-scope (TL DEC + WS-00 sign-off).
4. **M-7** — change "5 workstreams" example in Phase 2.4 to "every dependent workstream (a WS-00 schema change typically affects all 16)."

Nice-to-have:
5. **M-4** — clarify Appendix A reading instructions to grep for `#### R-<ID>:` blocks rather than "sections."
6. **M-6** — tell leads to also grep the research-files Notes sections for their R-IDs, not just the per-R-ID blocks.

Not flagged: the prompt's structural assumptions (17 workstreams, 27 R-IDs, ws-XX file naming, mocks-first dispatch design, regression command, Phase 0/1/2/3/4/5 flow, decision-protocol, worklog layout) all match the spec.
