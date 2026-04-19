# Implementation team lead prompt — review (clarity, completeness, template usability)

Reviewed file: `/Users/danielzhang/src/cactus-hackathon/implementation-team-lead-prompt.md`
Reviewer axis: completeness, clarity, template usability for a fresh `general-purpose` LLM agent.
Date: 2026-04-18.

## Verdict

**needs-revision.** The orchestration narrative is well-structured and the directory/decision/worklog discipline is clear. But the embedded subagent templates (Appendices A/B/C) are missing enough operational detail (Agent JSON shape, subagent type, brief authoring guidance, timestamp format, in/out scope rules for tests vs production code, integration-test scope) that dispatched subagents will produce inconsistent or deadlocked output. Several Phase 0 prerequisites (git init, Makefile existence, file-content sanity checks) are silently assumed. Fix the items in "Critical clarity defects" before shipping; the "Template improvements" section gives concrete edits.

## Critical clarity defects

These will cause real failures, not just stylistic infelicities.

1. **No git init.** Phase 0 step 5 writes `scripts/run-checkpoint.sh`, which calls `git rev-parse --show-toplevel` and `git worktree add`. The environment description shows the repo is NOT a git repository. The team lead must `git init` (and ideally make an initial commit so `HEAD` exists) BEFORE the script can ever work. The prompt never says this. The script will fail on first invocation; CHECKPOINTS.md will be misleading. **Add a Phase 0 step: "If `.git/` does not exist, run `git init` and `git commit --allow-empty -m 'init'` so worktrees can snapshot HEAD."**

2. **Subagent dispatch shape unspecified.** Appendices A/B/C give the *prompt text* but not the *Agent invocation shape*. A workstream lead reading Appendix A doesn't know they should pass `subagent_type: "general-purpose"`, what `description` to set, or that `prompt` carries the filled template. Without an example Agent JSON call, leads will guess and some will fail. **Add Appendix G: "How to invoke a subagent" with a literal Agent tool-call example.**

3. **Test-vs-production code boundary creates deadlock.** Appendix B says impl agents write production only, NOT tests. Appendix C says verif agents write tests, do NOT modify production. Real change: an impl agent edits a Pydantic schema; an existing integration test fixture references the old shape. The impl agent runs "existing tests touching your changes" (B step 3), they fail, but B forbids touching tests, and C forbids touching production. Result: impl returns blocked, verif gets dispatched, finds prod is fine but fixture is stale, recommends "fix-and-retest" — but who fixes the fixture? **Add explicit rule:** impl agents MAY update test fixtures and test files when their production change forces a mechanical update (rename, schema shape, signature). They MUST NOT add new test cases or assertions. Verif agents own new tests + assertions.

4. **Timestamp format unspecified.** `<TS>` appears in worklog filenames (Appendix B/C/F) and the checkpoint script. The script uses `date +%Y%m%dT%H%M%S` (second-precision). Two impl agents dispatched in parallel in the same second WILL collide. **Specify:** `<TS> = $(date -u +%Y%m%dT%H%M%S%N)` or include a per-agent random suffix; or include a `<SEQ>` (already used for verif) on impl too.

5. **DEC-NNN allocation race.** Multiple workstream leads return concurrently in Phase 1.2. Each return carries `decisions_to_record[]`. The team lead is sole writer but the prompt never says how to allocate numbers. **Specify:** team lead reads current max DEC-NNN from `decisions.md` and increments monotonically as it appends; bubbled-up decisions get the next free number at write time, not at workstream-lead time. The workstream lead's return record carries no number; only the team lead assigns.

6. **Phase 1.0 "wait" wording is misleading.** The prompt says "Wait for return; record decisions; check schema files exist on disk." A foreground Agent call already blocks. The "wait" phrasing implies the team lead might dispatch in background, which would be wrong (WS-00 must finish before WS-01..16 dispatch). **Reword:** "Dispatch WS-00 in the foreground (it will block until return). On return, append decisions, then verify schema files via `Read` (paths from `mocks_published_at`)."

7. **"Required reading exists" check has no method.** Phase 0 step 1 says verify files exist, but doesn't say HOW (Read tool? `ls`?) or what to do if a file exists but is empty/partial (e.g., `workstreams.md` has a placeholder section). **Specify:** use `Glob` for existence; for each required file, use `Read` and confirm length > N tokens AND a known sentinel string (e.g., `workstreams.md` must contain "WS-16"). Abort listing all defects, not just the first.

8. **CHECKPOINTS.md content has no template.** Phase 0 step 5 gestures at sections ("how to run, what each CP verifies, which workstreams must report done") but supplies no template. Different team leads will produce different docs. **Add Appendix H** with the CHECKPOINTS.md skeleton.

9. **Coordination subagent has no template.** Phase 2 mentions "spawn a coordination subagent" twice (escalation triage + cross-cutting fix). No prompt template. The team lead will improvise inconsistently. **Add Appendix I: coordination subagent prompt template.** It is materially different from impl/verif (read-mostly, propose-then-edit, multi-WS scope).

10. **Verif agent test-layer scope ambiguity.** Test plans include unit, contract, integration, mock, acceptance, and regression layers. Appendix C says "write the tests specified" — implying ALL of them. But (a) some require infra not yet built (the fixtures from `test-plan-design-infra.md`), (b) the order matters for fast feedback (unit before integration), (c) some integration tests cross workstreams that haven't published yet. **Specify in Appendix C:** order of test creation (unit → contract → mock → acceptance → workstream-local integration); cross-workstream integration is Phase 3 only, not in Phase B verify; if a fixture is missing, recommend "escalate" rather than skip.

## Template improvements

### Appendix A (workstream lead)

- **Add an explicit "How to dispatch" subsection** above Phase A with a literal Agent JSON example:
  ```
  Agent({
    description: "Impl agent: <WS-ID> publish mocks",
    subagent_type: "general-purpose",
    prompt: "<full Appendix B template, filled>"
  })
  ```
- **Add task-granularity guidance** (currently absent): "Each impl agent dispatch covers ONE coherent change unit — typically one R-ID's worth of files, OR one mock-publication, OR one bug-fix from a verif failure. Do NOT bundle multiple R-IDs unless they share a single file."
- **Add task-brief authoring guidance** for the `<TASK BRIEF>` slot in Appendix B: "Brief must include: (a) goal in 1 sentence, (b) files to create/modify with rough line budgets, (c) interfaces/types they must conform to (paste the relevant signature), (d) what 'done' looks like, (e) any decision in `decisions.md` that constrains them (cite DEC-NNN)."
- **Define "regression hooks"** inline or link to `test-plan-design-infra.md` section name. Currently the term is used 3x with no anchor.
- **Make Phase B iteration counter persistent**: the lead is a stateless subagent re-dispatched on escalation return. The iteration counter must live in `worklog/<WS-ID>/SUMMARY.md` (or a dedicated `state.json`), not in the lead's working memory.
- **Specify subagent type** for impl/verif dispatches: "Pass `subagent_type: 'general-purpose'`."
- **Clarify return semantics for partial completion**: status `partial` is in the schema but no guidance on when to use it vs. `blocked`.

### Appendix B (impl agent)

- **Carve out test-file exception** (see Critical defect #3): "You MAY update existing test files when your production change mechanically requires it (renamed symbol, changed signature, changed schema shape, moved file). You MAY NOT add new test cases, change assertions, or relax assertions. If you cannot make a mechanical update without changing assertions, return blocked with the failing test path."
- **Specify TS format**: replace `<TS>` with `$(date -u +%Y%m%dT%H%M%S%N)` or document the format inline.
- **State Bash availability explicitly**: "You have Bash, Read, Write, Edit, Glob, Grep available. Use Bash for the test-run step."
- **Specify "linters / type-checkers"** by name or by detection rule (e.g., "if `package.json` has `lint`, run `npm run lint`; if `pyproject.toml` has ruff config, run `ruff`").
- **Required reading list has a placeholder `<existing files in scope>`** with no guidance. Add: "Workstream lead populates this with explicit paths; if absent, glob the WS-ID's directory under `src/`."
- **Add "Do not run cross-workstream tests"** so impl agents don't accidentally run the entire suite and burn cycles on unrelated failures.

### Appendix C (verif agent)

- **Order the test creation** (see Critical defect #10).
- **Cross-workstream integration scope**: explicitly say "Phase B verif uses MOCKS for cross-workstream deps. Real cross-workstream integration is Phase 3, dispatched separately by the team lead."
- **Specify TS format** (same as Appendix B).
- **Disambiguate `status` vs `recommendation`**: the return schema has `status: pass|fail|blocked` and `recommendation: done|iterate|escalate`. The mapping is implicit. Spell it out: pass→done, fail→iterate, blocked→escalate.
- **Allow test-file edits by verif**: clarify that verif MAY edit/refactor test files they previously wrote (currently ambiguous — "do NOT modify production code" is clear, but does "may add tests" imply may edit?).
- **Phase 3 verif vs Phase B verif** are conflated. Either add Appendix C2 for Phase 3 verif (different brief: real deps, no mocks, integration-only scope, writes to `worklog/integration/`), or add a Phase-3 mode toggle paragraph to Appendix C.

### Appendix D (run-checkpoint.sh)

- **Pre-flight check**: add `git rev-parse --is-inside-work-tree >/dev/null 2>&1 || { echo "not a git repo — team lead must git init"; exit 3; }` so the failure mode is clear.
- **`make` existence check**: add `command -v make >/dev/null || { echo "make not installed"; exit 4; }`.
- **The Makefile fallback** is described in prose after the script ("write a stub Makefile target"). Add it to Phase 0's explicit step list, not buried after the script.
- **Result file write captures stderr but loses exit code**: change `( cd "$wt" && make ... ) 2>&1 || echo "[non-zero exit]"` to capture and record the actual exit code in the result file (currently the user can't tell if the `[non-zero exit]` line means rc=1 or rc=137).
- **`trap` removes worktree on success too** (correct — comment is fine), but the `2>/dev/null || true` swallows real errors. Tighten or log.
- **No file-locking** — if the user invokes two CP runs in the same second, `${ts}` collides. Add `ts=$(date +%Y%m%dT%H%M%S)-$$` (PID suffix).

### Appendix E (decisions.md format)

- **Auto-numbering rule**: add note "Team lead allocates DEC-NNN at append time by reading current max from this file. Workstream-lead returns omit the number."
- **DEC-000 contents**: Phase 0 step 3 says "DEC-000 establishing the run" — give a one-line template ("Establish implementation run; team lead = LLM; start time = …").
- **Status values**: prompt body uses `awaiting-user`, format uses `decided | awaiting-user`. Add `superseded` (for when a later DEC overrides an earlier one) and `withdrawn`.
- **Linked worklog field is required** but for team-lead-originated decisions there may be no worklog. Allow `n/a`.

### Appendix F (worklog layout)

- **Add `state.json` per WS** if you adopt the iteration-counter persistence change in Appendix A.
- **`escalation-<N>.md`**: clarify N allocation (per-WS monotonic, set by the writer).

## Per-question findings

### Q1. Phase 0 executable by a fresh agent?

Partially. Step 1 ("verify required reading exists") gives no method or empty-section behavior — see Critical defect #7. Step 2 (create directories) is fine but doesn't specify permissions (assume default umask is OK). Step 3 (decisions.md header + DEC-000) gives no template — needs a 5-line skeleton. Step 4 (build dependency graph) tells the lead WHAT to do but not where to STORE the graph; without persistence it's only useful within this turn. Step 5 (write script + CHECKPOINTS.md) is the most under-specified — see Critical defects #1, #8 and Appendix D fixes. Step 6 (summary) is fine. **Net: a fresh agent will get through Phase 0 but produce a non-functional checkpoint script and an inconsistent CHECKPOINTS.md, and may proceed past missing/empty input files.**

### Q2. Appendix A completeness for workstream leads.

Materially incomplete. Issues:
- No Agent JSON shape (Critical defect #2).
- No `subagent_type` specified (assumes `general-purpose`).
- `<TASK BRIEF>` placeholder has no authoring guidance — leads will write briefs of varying quality, especially for non-engineers among the LLM persona.
- Task granularity (one file? one R-ID? PR-sized?) is unspecified — default behavior will be "all R-IDs in one impl call," which loses parallelism.
- "Regression hooks" is undefined here; defined in `test-plan-design-infra.md` but the appendix doesn't anchor it.
- Iteration counter is in working memory, but the lead is re-dispatched on escalation return — counter resets to 0, infinite loop risk.

### Q3. Appendix B job boundary — deadlock.

Real risk. See Critical defect #3. The fix is a single explicit paragraph in Appendix B carving out mechanical test-file edits while reserving new assertions for verif.

### Q4. Appendix C test-writing scope.

Ambiguous. "Write the tests specified" implies all layers. But:
- Order isn't given; verif will likely write integration tests first (most visible) and skip unit (most boring).
- Phase B integration tests use mocks; Phase 3 uses reals — this distinction is in the team-lead body but not in Appendix C, so verif agents reading only their template will not know.
- Missing-fixture handling defaults to skip; should default to escalate. See Critical defect #10.

### Q5. DEC-NNN numbering race.

Real bug. Workstream leads return concurrently. Their `decisions_to_record[]` entries have no numbers. The prompt says team lead is sole writer but doesn't say "assign numbers monotonically at append time." Two simultaneous returns could be assigned overlapping numbers if the team lead processes them in parallel rather than serially. **Fix: append serially, re-read max DEC-NNN from disk before each append.** See Critical defect #5.

### Q6. Timestamp format.

Real bug. `<TS>` is unspecified. Script uses `+%Y%m%dT%H%M%S` (second precision). Two parallel impl agents dispatched in the same second → identical filenames → silent overwrite. Recommendation: `+%Y%m%dT%H%M%S%N` (nanoseconds, GNU `date`) or `+%s%N`, OR include a per-agent monotonic SEQ alongside TS, OR use `mktemp`-style suffixing. macOS `date` does NOT support `%N`; suggest using `python -c 'import time; print(int(time.time()*1e6))'` or a SEQ counter. See Critical defect #4.

### Q7. Bash availability for subagents.

Not stated. `general-purpose` does have Bash, so things will work, but a fresh agent reading Appendix B won't know whether step 3 ("Run any existing tests") is achievable. Add one line: "You have Read, Write, Edit, Glob, Grep, and Bash."

### Q8. Task brief authoring.

No guidance. `<TASK BRIEF>` is a slot with zero structure. Add the 5-element template in "Template improvements / Appendix A" above (goal, files+budgets, interfaces, done-criteria, decision references). Without this, briefs will be one-liners on day 1 and 500-line walls of text on day 2.

### Q9. Phase 1.0 "wait" wording.

Misleading. Foreground Agent calls block. The "wait" wording suggests background dispatch, which would be incorrect. Reword as in Critical defect #6 to say "Dispatch in foreground (blocks until return); on return, append decisions; then verify schema files via Read."

### Q10. 16 parallel dispatches in one message.

Two real concerns:
- **Detection of rejection.** No guidance. The team lead won't know whether silent failure means rate-limit, message-size, or tool-call-count cap. Add: "If <16 returns arrive and the missing ones produce no error, treat as silent failure — re-dispatch the missing IDs in a second message."
- **Message-size budget.** Each Appendix-A-filled prompt is ~2000 tokens. 16 dispatches × 2000 = ~32k tokens of dispatch payload alone, plus the team lead's accumulated context. This is large but not prohibitive at 1M context. However, RESPONSES from 16 parallel returns also accumulate — even with "short confirmations + paths" discipline, 16 × ~500 token returns = 8k. Should be OK, but worth noting: "If the assembled message would exceed the runtime's per-message tool-call cap, fall back to two batches of 8."

### Q11. CHECKPOINTS.md template.

Missing. Prose direction ("how to run, what each CP verifies, …") is insufficient for consistent output. See Critical defect #8 and Appendix H suggestion.

### Q12. scripts/run-checkpoint.sh — bash dependencies.

The big one is the missing `git init` (Critical defect #1). Other dependencies (`make`, `date`, `dirname`, `mkdir -p`) are standard but worth the pre-flight checks listed under "Appendix D" template improvements. The Makefile-target stub fallback is described in prose; promote it to an explicit Phase 0 step.

### Q13. Coordination subagent.

Not templated. Phase 2 references it twice. The team lead will improvise. Add Appendix I (coordination subagent template). Different from impl/verif: it's read-mostly across multiple workstreams, may propose a contract change, must NOT make the change unilaterally — must return a recommendation for the team lead to decide.

### Q14. Phase B verif vs Phase 3 verif.

Conflated. Both are "verif agents (Appendix C)" but with different scope (mocks vs reals, single-WS vs cross-WS). Solutions:
- (a) Two appendices: C1 (workstream-local verif), C2 (integration verif).
- (b) One appendix with a `<MODE>` slot: `workstream-local | integration | demo`, and per-mode behavior bullets.
Either works; (b) is shorter. The current "one appendix, two callsites" approach will produce confused integration tests that use mocks where they shouldn't.

### Q15. End-of-turn summary length budget.

10 lines is tight but achievable IF the user is expected to drill into FINAL-REPORT.md for detail. The summary's job is signal, not synthesis. Recommended structure (each line ≤120 chars):
```
1. Workstreams: <X> shipped, <Y> blocked, <Z> awaiting-user
2-4. Top 3 risks/blockers (one per line)
5. Decisions made: <N> total, <M> awaiting-user
6. Checkpoint status: CP1=<…> CP2=<…> CP3=<…>
7. Files to read first: FINAL-REPORT.md §<X>, decisions.md DEC-<N>
8-10. Action items for user (if any)
```
This fits. But the prompt should state "≤10 lines, each ≤120 chars" so leads don't produce 10-line walls.

## Suggested new appendices

- **Appendix G — How to dispatch a subagent** (Agent JSON example, subagent_type rule, return-handling pattern).
- **Appendix H — `CHECKPOINTS.md` skeleton** (sections: Overview / How to run / What each CP verifies / Which WS must be done / Where results go).
- **Appendix I — Coordination subagent template** (read-mostly, propose-not-decide, returns recommendation + impact).

## Recap of must-fix items before dispatch

1. Add `git init` step to Phase 0.
2. Specify `<TS>` format.
3. Add Agent JSON shape example (Appendix G).
4. Carve out mechanical-test-edit exception in Appendix B.
5. Order test-creation in Appendix C; clarify Phase B vs Phase 3 verif.
6. Specify DEC-NNN allocation rule (serial, append-time).
7. Add CHECKPOINTS.md skeleton.
8. Add coordination subagent template.
9. Persist iteration counter (so re-dispatched leads don't reset).
10. Pre-flight checks in run-checkpoint.sh + capture exit code.
