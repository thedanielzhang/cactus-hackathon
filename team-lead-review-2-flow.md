# Team-lead prompt review #2 — flow / resume / Phase-6 / STATUS

Scope: resume protocol correctness, Phase 6 loop correctness, STATUS.md doc coherence.
Reviewed: `implementation-team-lead-prompt.md` (1456 lines), `scripts/status.sh`, `scripts/team-lead-supervisor.py`.

## Verdict

**ship-with-fixes** — three real blockers and several should-fixes. None require a redesign; all are surgical edits to the prompt.

## Blockers

(must fix before kickoff)

1. **Phase 0 doesn't write `worklog/current-phase.json` or `STATUS.md` even though the Resume protocol depends on the former and references the latter.**
   - The Resume protocol (lines 56–95) defines fresh-vs-resume by checking `worklog/current-phase.json`. The fresh path falls through to Phase 0. Phase 0 is enumerated as steps 1–8 (lines 219–278). NEITHER `worklog/current-phase.json` NOR `STATUS.md` appears anywhere in those eight steps.
   - Lines 88–95 then say "after determining where you are, **write or update `worklog/current-phase.json`** with your starting position" — but this instruction lives in the Resume protocol section, not in Phase 0 itself, and a Claude session executing Phase 0 step-by-step would plausibly skip it. Even if observed, it's only "starting position" — not the post-Phase-0 transition.
   - Line 89 parenthetical ("Phase 0 is also where you write the initial STATUS.md") is the only mention of Phase-0-writes-STATUS.md. Appendix K describes the template but Phase 0 doesn't reference Appendix K.
   - **Concrete failure mode:** TL completes Phase 0, dispatches WS-00 (Phase 1.0), crashes mid-Phase-1.0. On resume there is still no `worklog/current-phase.json`, so the supervisor's restart treats this as a fresh start — Phase 0 re-runs (step 4 will fail or duplicate DEC-000; step 6 will overwrite `scripts/run-checkpoint.sh` cleanly so that's fine; step 4 will refuse if `decisions.md` already has DEC-000 only if the prompt thinks to check). Worst-case: DEC-000 appended a second time, max-DEC scan now broken because two DEC-000 entries exist.
   - **Fix:** add explicit Phase 0 steps "9. Write initial `worklog/current-phase.json` with `{phase: '0', sub_phase: 'complete', ...}`." and "10. Write initial `STATUS.md` per Appendix K (most rows say 'not-started')." Also: Phase 0 step 4 should say "if `decisions.md` already exists, skip — this is a partial-Phase-0 resume."

2. **`files_changed` from hack-remediation is capped at 10, but Phase 6 step 5 uses it for `git checkout` revert.**
   - Phase 6 step 5: "If the demo fails, revert the agent's edits via `git checkout` of the changed files."
   - Appendix I hack-remediation return: `files_changed: ["<paths>"]`.
   - Constraints (line 581): "Cap any unbounded list (`files_changed`, `failures`) at 10 entries with `+N more` pointing at the worklog."
   - **Concrete failure mode:** clean fix touches 14 files, demo breaks. TL `git checkout`s the 10 listed files; 4 remain modified. Codebase is now in a half-reverted state. Subsequent hack-remediation attempts run against contaminated tree; subsequent `git stash create -u` snapshots include the orphaned edits in checkpoint runs.
   - **Fix options:** (a) Make hack-remediation's `files_changed` exempt from the 10-cap. (b) Have hack-remediation work on a branch and return the branch ref so TL can `git checkout main -- .` blanket-revert. (c) Have TL snapshot a git ref BEFORE dispatch and `git checkout <ref> -- .` on revert. (c) is cleanest and 3 lines of prompt.

3. **Failed hack-workaround attempts leave edits in place, then a second attempt is dispatched on top.**
   - Phase 2 hack-mode failure path (lines 392–400): "If a hack-workaround agent's first attempt doesn't unblock the workstream, dispatch a second hack attempt with brief expanded to 'even more aggressive…'"
   - Appendix I hack-workaround (lines 1265–1296): no instruction to leave files untouched on failure. Compare with hack-remediation (line 1316): "return failure WITHOUT leaving uncommitted changes — the team lead will revert via `git checkout`."
   - **Concrete failure mode:** hack #1 stubs three files but doesn't actually unblock (e.g., the consuming code fails an unrelated check). Hack #2 sees the stubs as ground truth, builds on them. Hack #3 same. By the time the workstream is `complete-hacked` the codebase has three layered hacks where one would have done; DEC log only describes the final hack. The supersession trail is lost.
   - **Fix:** add to Appendix I hack-workaround: "On failure to unblock, the team lead will revert your changes via `git checkout` based on your `files_changed` list — return `files_changed` even on failure." Then add to Phase 2 step 2c (the hack-mode dispatch): "If first hack attempt fails, revert its `files_changed` before dispatching the second attempt."

## Should-fix

(worth doing but not strict blockers)

4. **Resume during in-flight parallel batch dispatch has no good detection.** (Q3)
   - Lines 73–80 ("Look for ORPHANED worklogs") describes detecting in-flight workstreams via leftover impl-/verif- worklogs. But a workstream lead that crashed BEFORE dispatching anything has zero footprint: no SUMMARY.md, no state.json, no impl-* files. Indistinguishable from a never-dispatched workstream.
   - On resume after a 16-way dispatch crash, TL reads `current-phase.json` (correctly says "1.1, dispatched 16 leads") and… finds no orphans. TL has no way to distinguish "WS-04 lead crashed before its first impl call" from "WS-04 was dispatched cleanly and the orchestrator restarted it cleanly". Default to re-dispatching all 16 in MODE=mocks-only is safe (mocks are idempotent file writes — overwriting is fine), but the prompt should SAY that.
   - **Fix:** add to Resume protocol step (g) or as a new step: "If `current-phase.json.sub_phase` indicates a parallel batch (e.g., 'phase 1.1 dispatched all 16'), and any of WS-01..WS-16 has no `worklog/<WS-ID>/SUMMARY.md`, re-dispatch the missing ones in MODE=mocks-only. Mocks-only writes are idempotent (overwriting fixture/stub files is safe)." Same logic for Phase 1.2 with idempotency caveat for impl agents (less safe; call it out).

5. **Phase 6 idle-cycle burns ~30s + Claude startup forever when nothing is left to do.** (Q4)
   - Phase 6 step 3 last bullet: "If no hacks remain (all clean) OR all remaining hacks have hit 3 attempts: write a 'NOTHING-TO-DO' iteration note, … exit `rc=0`."
   - Supervisor: `rc=0` → `POST_CLEAN_BACKOFF_SEC=30` → restart. TL re-checks decisions.md, still nothing to do, exits rc=0, 30s nap, restart. **Forever.**
   - At ~30s + ~10–60s Claude startup + ~5s for TL to read decisions.md and decide nothing-to-do, that's roughly 1 cycle/min × maybe 5–25k tokens/cycle for the read pass = nontrivial overnight burn for zero work.
   - The prompt sort of expects this ("Supervisor will restart later if STOP is still absent; this prevents infinite cheap loops") but it doesn't actually prevent the loop — only caps it at MAX_TOTAL_ITERATIONS=50.
   - **Fix options:** (a) Add to supervisor: detect consecutive "nothing-to-do" exits (TL writes a sentinel file like `worklog/phase6-idle-marker`); after 3 in a row, increase backoff to e.g. 30 minutes. (b) Have TL on idle exit write `worklog/phase6-idle-since.txt` with timestamp; supervisor reads it and uses exponential backoff up to ~1 hour. (c) Make the idle-state explicit: TL writes `STOP` itself when there's truly nothing left? Probably too aggressive — user might still want to add work later. (a) is simplest.

6. **STATUS.md update cadence is described but not enforced; easy to skip.** (Q6)
   - Line 150: "Update it at every phase boundary, every Phase 6 iteration, and whenever a workstream changes status." Reasonable but trivially forgotten.
   - The prompt has no explicit checklist or post-step "did I update STATUS.md?" gate. A forgetful TL hops from Phase 1.1 to Phase 1.2 without an update; user reads stale STATUS.md and thinks dispatch hasn't happened.
   - `status.sh` IS a robust backup (it grovels raw state files), so the user has recourse. But STATUS.md is what they'll instinctively `cat` first.
   - **Fix:** add a 2-line "STATUS.md update checklist" at the top of every phase: "When entering Phase N, your first action is to update STATUS.md with phase=N. Your last action before dispatching any subagent in this phase is to update STATUS.md again."

7. **STATUS.md template uses literal `...` rows that an agent might leave in place.** (Q13)
   - Appendix K workstream table:
     ```
     | WS-00 | complete              | n/a  | <ts>                |       |
     | WS-01 | complete-hacked       | 3    | <ts>                | hacked via DEC-12 |
     | WS-02 | in-flight             | 5    | <ts>                | impl iter 5/7 |
     | WS-03 | shipped-degraded      | 7    | <ts>                | exhausted hacks; CP1 affected |
     | ...   | ...                   | ...  | ...                 | ...   |
     ```
   - Says "Workstreams (17)" in the header. A copy-paste-prone agent renders 4 example rows + literal `...`. User reads STATUS.md, sees 4 workstreams.
   - **Fix:** template should spell out all 17 rows (WS-00..WS-16) with placeholder `<status>` `<iter>` etc. in every cell. Or add an explicit instruction line: "Render ALL 17 workstreams in this table; do not truncate with '...'. The example rows above are formatting examples only."

8. **Workstream lead doesn't write a `**Status:**` line in SUMMARY.md, but `status.sh` greps for one.** (Q8)
   - `status.sh` line 101: `s=$(grep -m1 -E '^\*\*Status:\*\*' "$summary" 2>/dev/null | sed 's/.*Status:\*\* *//')`
   - Appendix A SUMMARY.md spec (line 704): "your aggregated workstream summary (what shipped, in-WS design decisions, open followups, iteration counter at end)." No `**Status:**` line.
   - Result: status.sh always falls through to "(in-flight)" once state.json exists. The status column is effectively useless; the user gets less information than they think.
   - **Fix:** add to Appendix A SUMMARY.md outputs description: "First line of SUMMARY.md MUST be `**Status:** <complete|complete-hacked|blocked|partial|shipped-degraded|in-flight>`. Update on every revision." Trivial change, immediate payoff.

9. **Phase 6 priority "DECs blocking demo paths that ARE currently passing" is a tongue-twister.** (Q10)
   - Phase 6 step 3 priority bullet 1: "DECs blocking demo paths that ARE currently passing (highest value: clean a hack without risking the demo)."
   - Read carefully: pick a hack on a *passing* demo so you can clean it without risk. Logic is sound — step 5 reverts on break — but the wording is dangerously close to "pick hacks blocking demos that aren't passing yet." A tired Claude session at 4am could invert this.
   - **Fix:** rephrase to "Hacks where the gating demo CURRENTLY PASSES (so a clean fix that breaks the demo can be reverted via Step 5 with no demo regression)."

10. **Idempotency on resume — DEC duplication risk via bubbled decisions.** (Q11)
    - Workstream lead returns include `decisions_to_record` — a list TL appends to decisions.md. If TL crashes after appending DEC-12 from WS-04's return but before re-dispatching WS-04 with the resolved escalation, the resume protocol re-reads decisions.md (sees DEC-12), but WS-04 won't be re-called automatically — the TL on resume sees WS-04's status as `complete` in SUMMARY.md and moves on. No duplication.
    - But the symmetric case: TL crashes BEFORE appending DEC-12. Resume protocol re-reads SUMMARY.md but the bubbled `decisions_to_record` lived only in the (lost) tool-call return value. WS-04 won't be re-called. **DEC silently dropped.**
    - **Fix options:** (a) require workstream leads to write decisions to `worklog/<WS-ID>/pending-decisions.md` BEFORE returning, so TL's resume-pass can read them off disk and re-append any that aren't yet in `decisions.md`. (b) add to Resume protocol: "for each WS-ID, diff the WS's SUMMARY.md decisions section against decisions.md by `Affects: [WS-ID]` lookup; re-append any missing." (a) is more robust; (b) needs SUMMARY.md to actually carry the decision text reliably.

11. **STOP-file race: late detection.** (Q15)
    - STOP only checked at "phase boundaries" + Phase 6 iteration starts. A mid-Phase-1.2 STOP could go unnoticed for tens of minutes (16 workstream leads in flight, each running an internal 7-iteration impl/verify loop).
    - Probably acceptable for a hackathon — the supervisor itself only respects STOP between TL invocations — but worth calling out: subagents do not check STOP, so their work runs to completion. If user wants immediate stop, they need `Ctrl-C` the supervisor process.
    - **Fix:** add a sentence to the STOP section: "Subagents in flight will run to completion. If you need an immediate hard stop, kill the supervisor process; STOP is graceful only."

## Per-question findings

### Q1. Resume protocol soundness on first run

**Real bug** — see Blocker #1. Phase 0 enumerated steps (1–8) write neither `worklog/current-phase.json` nor `STATUS.md`. Resume protocol's "write or update" instruction is in the Resume section, not Phase 0; an agent reading top-to-bottom will not necessarily map "after determining where you are" to "after Phase 0 completes." The line 89 parenthetical about STATUS.md is the only mention.

### Q2. Resume after partial Phase 0

**Likely-broken.** Phase 0 has no idempotency check. If `decisions.md` already exists (from a partial prior run), step 4's "Create `decisions.md` with header + DEC-000" is ambiguous — overwrite? append? The prompt doesn't say. If TL overwrites, prior DECs are lost. If TL appends DEC-000 again, max-DEC scan returns 0 from the latest DEC-000 line, but in fact DEC-12 might exist higher up. Even step 6 (write `scripts/run-checkpoint.sh`) is fine to overwrite (it's deterministic), but step 4 needs an explicit "if file exists, skip and proceed."

Coupled with Blocker #1: with no `current-phase.json` written by Phase 0, partial Phase 0 always re-runs as fresh. So the issue manifests every crash before Phase 1.0 completes.

### Q3. Resume during parallel batch dispatch

**Real but partly mitigated.** See Should-fix #4. Workstream leads that crashed before producing any output are invisible to "look for orphaned worklogs." Best safe fallback: re-dispatch all WS-IDs without SUMMARY.md as MODE=mocks-only (idempotent). Phase 1.2 (impl) is harder — re-dispatching mid-impl could cause partial double-edits, but workstream lead's `state.json` iteration counter would catch it on the lead's next read.

The prompt's claim "Subagents are idempotent enough — file-naming with microsecond TS + PID + SEQ guarantees no overwrites" addresses worklog files but NOT production code edits. An impl agent re-dispatched mid-flight will re-edit production files. The workstream lead is supposed to prevent double-dispatch by reading state.json — but the LEAD itself might have crashed before persisting state.json.

### Q4. Phase 6 termination / idle cycle

**Real burn.** See Should-fix #5. ~30s + Claude startup per cycle, indefinitely until MAX_TOTAL_ITERATIONS=50 supervisor cap. At 50 iters × ~1 minute floor = ~50 minutes ceiling, but each idle cycle still spawns a Claude session that reads decisions.md fully, so it's not free.

The MAX_TOTAL_ITERATIONS=50 cap saves the day eventually but burns ~50 idle cycles to get there. Recommend supervisor-side exponential backoff or TL-written idle marker.

### Q5. Phase 6 hack-remediation revert

**Real, fixable.** See Blocker #2. The TL has access to `files_changed` from the agent's return, but it's capped at 10 entries. For larger fixes, partial revert leaves the tree contaminated. Use a pre-dispatch git ref + blanket `git checkout <ref> -- .` instead.

### Q6. STATUS.md update timing enforcement

**Easy to miss; status.sh saves us partly.** See Should-fix #6. Update cadence stated once at line 150, never repeated at any phase boundary. The user has `status.sh` as a strong backup but STATUS.md is the canonical narrative — staleness hurts trust.

### Q7. STATUS.md template completeness

**Mostly fillable.** Most fields map directly to disk state. Two ambiguities:
- "Supervisor iteration: <N> (per worklog/supervisor.log)" — TL has to grep supervisor.log for restart-event count. Format isn't specified anywhere; supervisor.log is free-text. Could be flaky.
- "Demo A salmon" / "Demo B oncall" — see Q14. The mapping from CP1/2/3 results to A/B verdicts isn't defined. Agent will have to invent it.

Otherwise the template is concrete enough. Hacks table maps to grep over decisions.md (status.sh already does this); workstream table needs Q13's fix to be complete; recent decisions is a tail of `decisions.md`.

### Q8. Workstream-status-extraction in status.sh

**Real contract gap.** See Should-fix #8. Trivial fix: tell workstream leads to start SUMMARY.md with a `**Status:** <value>` line. Without this, status.sh's status column is effectively dead; user gets less info than they think.

### Q9. STATUS.md cadence vs Phase 6 inner loop

**Acceptable but sub-optimal.** Each Phase 6 iteration is plausibly 5–15 min (read decisions.md, dispatch hack-remediation, agent reads its files + runs make + integration + checkpoint = could easily be 10 min). Updating STATUS.md once per iteration means user sees fresh state every 5–15 min when checking phone.

If there were sub-iteration updates (mid-iter "dispatched remediation for DEC-23, awaiting return"), the user could distinguish "TL is alive and working" from "TL is hung". Not a blocker but worth a one-line addition: "Mid-iteration: when dispatching hack-remediation, pre-update STATUS.md's Phase 6 section with 'currently attempting DEC-NN'."

### Q10. Phase 6 priority logic

**Safe given step 5, but wording is brittle.** See Should-fix #9. The framing "DECs blocking demo paths that ARE currently passing" is correct (clean fix → revert if break → no harm). Step 5's revert is the safety net. But the sentence reads weirdly — clarify by explicitly tying it to the revert path.

### Q11. Idempotency on resume / DEC duplication

**Real but rare.** See Should-fix #10. The DUPLICATION risk is low because TL's max-DEC allocation reads from disk every append. The DROP risk is real: if TL crashes between processing a workstream-lead return and appending its bubbled decisions, the decisions are lost (they only existed in the tool-call return value). Workstream leads SHOULD also write their decisions to SUMMARY.md, but the resume protocol doesn't reconcile SUMMARY.md decisions against decisions.md.

### Q12. Coordination subagent file changes on hack-workaround failure

**Real bug.** See Blocker #3. Hack-workaround mode in Appendix I doesn't instruct the agent to leave files untouched on failure. Hack-remediation does (line 1316). Asymmetry. Repeated failed hack-workaround attempts pile dirty edits on top of dirty edits.

### Q13. 17-WS table coherence

**Real risk.** See Should-fix #7. Template ends with `| ...   | ...` literal. Tired agent at iter 30 of Phase 6 copies template, replaces example rows for WS-00..WS-03, leaves `...` for the rest. User sees "5-row" workstream table.

### Q14. Demo A/B vs CP1/2/3

**Genuinely ambiguous.** Appendix K asks for both:
- `| CP1 | <pass|fail|never> | ...` (a row in the demo readiness table)
- `**Demo A salmon end-to-end:** <ok | degraded | broken | not-yet-tested>`
- `**Demo B oncall end-to-end:** <ok | degraded | broken | not-yet-tested>`

But the prompt never defines the relationship between Demo A/B and CP1/2/3. CHECKPOINTS.md describes CPs but doesn't mention demos by salmon/oncall name. The end-of-turn summary template (line 613) also asks for "Demo A salmon" / "Demo B oncall" status separately from CP1/2/3 lines.

Options: (a) the user's plan.md / prd.md has the mapping (didn't grep); the prompt should cite where to find it. (b) the mapping is "Demo A = CP1 + CP2 + CP3 of one product flow; Demo B = subset" — should be stated. (c) both demos share the CP gates and "salmon" / "oncall" are the two end-to-end product stories; verdicts are derived from CP results plus demo-specific manual interpretation.

**Fix:** add to Appendix K above the demo-readiness table: "Demo A and B are the two end-to-end product flows defined in prd.md §<X>. Derivation rule: Demo X = `ok` if all CPs it gates passed; `degraded` if any gating CP is `complete-hacked`; `broken` if any gating CP failed; `not-yet-tested` if any gating CP has never been verified." OR: "If you can't unambiguously map Demo A/B to CPs from prd.md, write 'see prd.md §X for definition' and leave verdict blank. Do not invent verdicts."

### Q15. STOP-file race

**Acceptable for hackathon, document the limitation.** See Should-fix #11. Subagents don't check STOP, so a graceful-stop window is "next phase boundary" which can be many minutes during Phase 1.2. Cost: a few minutes of wasted compute. If the user wants instant stop they Ctrl-C the supervisor; the prompt should explicitly say so.

---

## Summary of recommended edits (by file location in prompt)

- **Phase 0 (lines 217–278)**: add steps 9 and 10 to write `worklog/current-phase.json` and `STATUS.md`. Add idempotency guards to step 4 (decisions.md exists?) and possibly step 3 (dirs exist? — `mkdir -p` is already idempotent).
- **Phase 2 step 2c hack failure path (lines 392–400)**: add "before dispatching the second attempt, revert the first attempt's `files_changed` via `git checkout`."
- **Phase 6 step 3 priority bullet 1 (line 504)**: rephrase for clarity.
- **Phase 6 step 5 (lines 528–534)**: replace ad-hoc `git checkout` of changed files with pre-dispatch ref + blanket revert.
- **Resume protocol (lines 56–95)**: add explicit handling for parallel-batch in-flight detection.
- **Appendix A SUMMARY.md spec (line 704 area)**: require `**Status:** <value>` first line.
- **Appendix I hack-workaround (lines 1265–1296)**: add "on failure, return `files_changed` so TL can revert."
- **Appendix K (lines 1362–1433)**: spell out all 17 WS rows; define Demo A/B → CP mapping.
- **Supervisor `team-lead-supervisor.py`**: add idle-cycle backoff (track consecutive nothing-to-do exits via a sentinel file written by TL).
