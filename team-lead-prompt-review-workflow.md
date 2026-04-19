# Implementation team lead prompt — workflow / parallelism / checkpoint isolation review

## Verdict

**needs-revision** — the prompt has the right shape, but several mechanics are
under-specified or wrong in ways that will surface as real bugs the first time
the orchestration runs concurrently. The checkpoint isolation script in
particular has multiple defects. Most are 1–2 line fixes; one (the
HEAD-vs-uncommitted-work issue) is a design-level question the author has to
make a call on, not patch over.

---

## Critical defects

These will cause concrete failures in actual operation. Fix before running.

### C1. `run-checkpoint.sh` snapshots `HEAD`, but the team lead never commits

The script in Appendix D does `git worktree add --detach "$wt" HEAD`. That
creates a tree at the *committed* HEAD. Nothing in the prompt instructs the
team lead, workstream leads, or impl agents to commit. So:

- At Phase 0 end, HEAD = whatever was checked in before the run started.
- Workstream agents edit files in the main working tree but never commit.
- A user-fired `./scripts/run-checkpoint.sh CP1` checks out HEAD into a
  worktree that contains *none of the work the agents have done*. The
  checkpoint then runs against pre-implementation code and fails (or worse,
  silently passes against stale stubs).

This is the central correctness defect of the checkpoint design. Either:

**(a)** Have the team lead commit on a fixed cadence (end of each phase,
or after each workstream lead returns) — explicit instruction needed,
including commit-message convention so the user can read the worklog of
commits. Or:

**(b)** Change the script to snapshot the *working tree* including
uncommitted changes. Concretely:

```bash
# before worktree add, stash-and-pop the working tree onto a temp commit
tmp_commit=$(git -C "$main_tree" stash create -u || true)
ref="${tmp_commit:-HEAD}"
git -C "$main_tree" worktree add --detach "$wt" "$ref"
```

`git stash create` builds a commit object for current state without
touching the working copy or the stash list — exactly the "snapshot
including uncommitted" the user expects. It also handles untracked files
with `-u`. (Note: `stash create` won't include files that aren't tracked
*and* haven't been added; ideally the team lead also runs `git add -N` on
new files at the start of each phase, or the script does `git add -A` to
an index in a temp work-area.)

Recommendation: pick **(b)** plus the `git add -N` ritual. (a) is brittle
in a hackathon — agents will forget.

### C2. `worklog/checkpoints/CP<N>-<ts>.md` collisions are real

`ts=$(date +%Y%m%dT%H%M%S)` has 1-second resolution. Phase 4 dispatches
"demo verifiers in parallel (CP1, CP2, CP3 each get one)" — different CPs,
so different filenames, fine. But the script also runs when the *user*
fires it during Phase 4, against the same CP. Two simultaneous CP1 runs
within the same wall-clock second collide on:

- `cactus-hackathon-cp-CP1-<ts>` worktree directory (`git worktree add`
  will fail loudly — that's recoverable).
- `worklog/checkpoints/CP1-<ts>.md` result file (last writer wins —
  silent corruption).

Phase 4's demo verifier writes to `CP<N>-final-<ts>.md` (different
filename, per Appendix F) — but the script in Appendix D writes
`CP<N>-<ts>.md`. The Phase 4 verifier "uses scripts/run-checkpoint.sh
internally," and run-checkpoint.sh hardcodes `${cp}-${ts}.md`. So the
Phase 4 final-vs-non-final naming distinction in Appendix F is *not
honored by the script* — the demo verifier ends up writing the
non-`final` filename. Two issues, one fix:

```bash
ts=$(date +%Y%m%dT%H%M%S)-$$            # add PID for uniqueness
suffix="${RUN_SUFFIX:-}"                # caller can pass "-final"
result="$main_tree/worklog/checkpoints/${cp}${suffix}-${ts}.md"
wt="$(dirname "$main_tree")/cactus-hackathon-cp-${cp}${suffix}-${ts}"
```

Phase 4 demo verifier calls `RUN_SUFFIX=-final ./scripts/run-checkpoint.sh CP1`.
PID disambiguates concurrent same-second invocations.

### C3. `make checkpoint-cpN` targets do not exist in the test plan

The script in Appendix D runs `make checkpoint-$(echo "$cp" | tr A-Z a-z)`.
The infra plan (`test-plan-design-infra.md`) does *not* define `make
checkpoint-cp1` etc. — it defines per-CP test commands like `pytest -m
"acceptance and cp1"`, `playwright test tests/e2e/cp1.spec.ts`, and
`maestro test tests/maestro/cp1_call_flow.yaml` (lines 474–476 of the
infra doc). The script will hit the prompt's "write a stub Makefile
target that prints 'checkpoint not yet wired'" path on every run unless
someone retro-adds the targets.

The "stub" fallback isn't safe-by-default: a user runs CP1 expecting a
real verification, gets back a worklog saying "checkpoint not yet wired"
with exit 0, and reasonably concludes "huh, working on it" rather than
"the wiring is broken." Worse: nothing in the prompt assigns ownership
of *creating* those Makefile targets. The infra doc owns the test
*commands*; no workstream lead owns "produce a Makefile that wraps them."

Fix: in Phase 0, the team lead writes the actual `Makefile` targets, not
a stub. They're a dispatch shim:

```make
checkpoint-cp1:
	pytest -m "acceptance and cp1"
	pnpm --filter desktop exec playwright test tests/e2e/cp1.spec.ts
	maestro test tests/maestro/cp1_call_flow.yaml
checkpoint-cp2: ...
checkpoint-cp3: ...
```

— since the team lead is allowed to write `scripts/run-checkpoint.sh`
and `CHECKPOINTS.md`, add a sibling `Makefile` (or `scripts/checkpoint-cpN.sh`)
to its Phase-0 deliverables. The current "let test infra workstream fill
them in" punt fails because no workstream owns the test-infra Makefile.

### C4. No global iteration ceiling — escalation ping-pong is unbounded

Workstream lead has a 3-iteration cap before escalating. Team lead
resolves and re-dispatches → workstream lead's iteration counter resets
to 0 → 3 more iterations → escalates again → team lead resolves →
infinite loop. Nothing in Phase 2 limits how many times the same
workstream can re-escalate.

Failure mode: a bad mock contract (or an irreducibly cross-WS bug) gets
re-resolved with cosmetic decisions for 6+ rounds while the user thinks
implementation is progressing.

Fix: add to Phase 2:

> Track a per-workstream escalation counter. After 2 escalations on the
> *same root cause* (judged by you from worklog inspection), do not
> re-resolve unilaterally — write the issue to `decisions.md` as
> `awaiting-user` and surface it in your end-of-turn summary regardless
> of the loop's continuation.

And: add a global wall-clock or escalation-count budget (e.g., "if total
escalations across all workstreams exceeds 12, halt Phase 2 and produce
a partial FINAL-REPORT").

### C5. Within-batch impl-agent worklog filenames can collide

`impl-<TASK>-<TS>.md`. Workstream lead in Phase B dispatches "implementation
agents for your sequenced tasks (parallel where the work decomposes)." If
two agents in the same batch share a `<TASK>` slug (e.g., both labeled
`impl-batch-1`) and start in the same second, they overwrite each other.
Even with distinct TASK slugs, nothing forces uniqueness — the workstream
lead is a single subagent invocation, but that invocation can dispatch
N parallel impl agents and the prompt doesn't tell it to assign unique
TASK slugs.

Fix: Appendix B should require `impl-<WS-ID>-<TASK-SLUG>-<SEQ>-<TS>.md`
where SEQ is assigned by the workstream lead at dispatch time (1, 2, 3,
...) and TASK-SLUG must be `[a-z0-9-]+`. State this explicitly in
Appendix A under "Phase B" and in Appendix B's worklog instruction. The
"single-writer discipline" sidebar at the bottom of Appendix F says
"two agents NEVER write the same file" but doesn't operationalize how.

### C6. Phase 3 routing is hand-waved

Phase 3 says: "Integration failures route back to the responsible
workstream lead(s)" — plural — but gives the team lead zero guidance on
how to identify ownership when a failure spans multiple workstreams
(which is the *whole point* of integration tests). Concretely: a salmon
end-to-end failure could be in WS-06 (STT), WS-07 (proxy), WS-09
(dispatcher), or WS-01 (event log) — and the verification agent's
worklog gives a "suggested owner" but only one.

Fix: add to Phase 3:

> When an integration test fails, read the verification agent's
> "Failures" section (Appendix C output). For each failure with a
> `suggested_owner`, dispatch a *triage* coordination subagent (one,
> not per-WS) with: failure description, all impl/verif worklogs from
> the candidate workstreams, the contract surfaces between them. Triage
> agent returns: `{root_cause_workstream: <WS-ID>, contract_change_needed: bool, fix_recipe: <text>}`.
> Then re-dispatch the named workstream lead with the triage finding
> as new context. If `contract_change_needed`, treat as cross-cutting
> (Phase 2 step 4).

Without this, the team lead either (a) re-dispatches all candidate WS
leads in parallel — risking duplicate fixes that conflict — or (b)
freezes on the routing decision.

---

## Soft concerns

Won't break the run, but worth fixing.

### S1. "Coordination subagent" is mentioned but not specified

Phase 2 step 2 and step 4 reference a "coordination subagent
(general-purpose)" but no Appendix template exists for it. What does it
read? What does it return? Is it allowed to write production code? The
team lead will improvise its prompt each time, which means inconsistent
behavior across coordination invocations. Add an Appendix G template.

### S2. Workstream lead's mocks-publish step blocks downstream parallelism

Per Appendix A Phase A, each workstream lead's *first* dispatch is a
single impl agent that publishes mocks. Phase 1.1 says "WS-01 through
WS-16 in one parallel batch" — fine, all 16 leads start in parallel. But
WS-06's lead is named as a dependency for WS-08 (shared Cactus runtime)
and WS-09 (staged buffer) per `workstreams.md` line 19–20. WS-08 and
WS-09's leads start at the same wall-clock moment as WS-06's lead, but
WS-06's mocks (`src/lib/staging.fixtures.ts`, `salmon.jsonl`) only land
after WS-06's mocks-publish impl agent returns.

So there's a several-minute window where WS-08 and WS-09 leads are
*reading their dep contracts* but the mock files don't exist on disk
yet. If their first impl agent dispatches before WS-06's mocks land,
that agent fails to find imports.

The prompt does not address this. Two reasonable fixes:

(a) Workstream leads dispatch their Phase A mocks impl agent and *wait
synchronously* for it to return before dispatching any Phase B impl
agents. Then in Phase B's first batch, an impl agent inspects whether
declared deps' mock fixtures exist on disk; if not, blocks and returns.
Workstream lead re-dispatches after a short wait.

(b) Sequence Phase 1 as: 1.1a — all 16 leads dispatched, but each is
told "your only job right now is Phase A: publish mocks; return when
mocks are on disk." 1.1b — re-dispatch all 16 with "your mocks are
landed; mocks for your deps are landed; do Phase B+C now." This is two
serialized batches but each is fully parallel internally.

(b) is cleaner; (a) is more dynamic but gives more room for races.
Either way, the current text leaves it accidental whether downstream
work can find upstream mocks.

For the WS-08 trace specifically: WS-08 depends on WS-00 + WS-06 +
WS-09 mocks. WS-00 mocks (`packages/api-types/fixtures/events.json`)
exist after Step 1.0. WS-06 mocks (`src/lib/staging.fixtures.ts`,
`salmon.jsonl` day 1) and WS-09 mocks
(`@cactus/dispatcher/test-utils`) only exist after their respective
Phase A finishes, which happens *concurrently with WS-08's Phase A*.
WS-08 cannot reliably start its real impl until both have returned —
nothing in the prompt enforces that wait.

### S3. User can't actually fire a checkpoint while team lead is "busy thinking"

The prompt says CP runs are "user-triggered, non-blocking." Operationally
the user is running a Claude Code session; while the team lead's session
is mid-tool-call, the user cannot type a shell command into the same
terminal. The user *can* run `./scripts/run-checkpoint.sh CP1` in a
**separate** terminal — that's the actual mechanism. The prompt should
say so explicitly in `CHECKPOINTS.md` and in the Phase 0 user summary
("open a separate terminal; run `./scripts/run-checkpoint.sh CP1`; the
team lead session keeps running undisturbed"). Currently the user has
to infer this. Combined with C1 (HEAD lag), the user might run CP early
expecting fresh state and get nothing.

### S4. Workstream lead context bloat from N impl-agent returns

Each impl agent returns a structured value with `worklog_path`,
`files_changed: [<paths>]`, and `blocker`. Files-changed lists for a
broad impl batch can be 10–50 paths; with N=4 parallel agents, the
workstream lead's context absorbs ~hundreds of lines per batch,
multiplied across iterations. After 3 iterations × 2 batches the WS
lead is processing real volume. Probably fine for hackathon scale, but
worth tightening: Appendix B could say "list at most 10 files; if more,
say `+N more` and reference the worklog." Same for verif failures
listing — cap at 5 in the structured return.

### S5. WS-08 single-writer claim for Cactus runtime is informal

`workstreams.md` line 294 notes WS-08 "shares the same Cactus runtime
instance" with WS-06 — described as "not a contract — shared-process
coupling." This is a place where two impl agents (one in WS-06, one in
WS-08), both editing the iOS app's Cactus init code, can race on the
same file. Single-file ownership isn't enforced by the team-lead
prompt; the workstream lead boundary is by R-ID, not file. Fix: add a
note in Phase 0 to scan for files owned by multiple workstreams (cross
the WS table against existing source paths) and surface those as
shared-edit risks the user should know about up front.

### S6. Decisions-flow assumes fast aggregation

Phase 1.2 says "as workstream leads return, append every decision they
bubbled up to `decisions.md`." With 16 leads possibly returning in
roughly the same window, the team lead has to serialize 16 returns'
worth of decisions while also triaging escalations. This is fine
(team lead is a single thread, no concurrency issue), but the prompt
should note: process *all* returns first into a batched DEC append,
*then* triage. Otherwise the team lead context-switches and
under-records.

### S7. Worklog directory layout assumes mkdir-p safety

Phase 0 creates `worklog/`, `worklog/checkpoints/`. Workstream leads
create `worklog/<WS-ID>/`. Nothing in Appendix A tells the WS lead to
`mkdir -p worklog/<WS-ID>/` before its impl agents try to write there.
First impl agent in each WS will fail on missing dir — recoverable but
noisy. Add to Appendix A: "Before dispatching your first impl agent,
ensure `worklog/<WS-ID>/` exists."

---

## Per-question findings

## Q1 — Race conditions on file writes

**`decisions.md`**: single-writer claim holds *if* workstream leads
strictly return decisions in their structured return value and never
write to the file. The prompt is clear about this in Constraints and in
Appendix A's "Decisions you make" section. Sound.

**Worklog naming**: weak. `impl-<TASK>-<TS>.md` collides under two
parallel agents in the same workstream sharing a TASK slug or starting
in the same second. See **C5**. The closing note in Appendix F ("two
agents NEVER write the same file") is asserted, not enforced.
`verif-<SEQ>-<TS>.md` is safer because SEQ is an explicit ordinal — but
SEQ is assigned by whom? Not specified; presumed by the workstream
lead. Make it explicit.

Across-workstream collisions: paths are namespaced by `<WS-ID>` which
is fine. Cross-cutting coordination subagent (Phase 2) — no path
specified for *its* worklog. Add one.

## Q2 — Mocks-first parallelism actually unblocks 16 in parallel?

**Partially.** WS-00 → all-16 fan-out is correct as an entry point. But
within the 16-batch, Phase A mocks-publish is racing with downstream
consumption. WS-08's lead can't safely start Phase B until WS-06's and
WS-09's Phase A mocks land. The prompt doesn't structure that wait. See
**S2**.

For the WS-08 trace specifically: it depends on WS-00 (mocks land
after Step 1.0 — safe) + WS-06 (mocks land after WS-06's Phase A
impl agent returns — racing) + WS-09 (mocks land after WS-09's Phase A
returns — racing). WS-08's Phase A only publishes WS-08's own mocks,
which aren't blocked on the others, so WS-08's Phase A is safe. WS-08's
Phase B is not — its first impl agent will try to import WS-09's
`createMockDispatcher` and WS-06's `staging.fixtures.ts`, which may
not exist yet. The hole is real.

Recommended fix in S2: serialize Phase A across all 16 (one parallel
batch), then start Phase B/C across all 16 (a second parallel batch).
Adds one round-trip delay but eliminates the race.

## Q3 — Checkpoint isolation correctness

**(a) Missing make targets**: the "stub Makefile" fallback isn't safe.
See **C3**. The infra doc defines test commands but not a `make
checkpoint-cpN` wrapper, and no workstream owns making one. Fix:
team lead writes the Makefile in Phase 0.

**(b) Uncommitted edits**: not captured. `git worktree add HEAD` checks
out the committed tree only. See **C1** — central defect.

**(c) Worktree's own `worklog/`**: the script writes results to
`$main_tree/worklog/checkpoints/...`, which is the *main* tree's
`worklog` (correctly resolved via `$main_tree`, not the worktree).
Sound. The worktree itself has its own `worklog/` (a copy of HEAD's
state of that dir at snapshot time) that goes unused — fine.

**(d) Concurrent CP1+CP1 collisions**: real. See **C2**. `git worktree
add` will reject the duplicate dir name; the result file gets
silently overwritten. Add PID + suffix.

**Bonus: trap-on-EXIT cleanup**: the script removes the worktree on
exit. If the user hits Ctrl-C, bash's EXIT trap fires (good). If the
process is SIGKILLed, the worktree leaks — `git worktree prune` would
be needed. Worth a note in CHECKPOINTS.md.

## Q4 — Escalation loop convergence

No global limit. Per-WS counter resets on re-dispatch. Open
ping-pong risk. See **C4**.

## Q5 — Phase 3 integration test routing

Hand-waved. See **C6**. Verification agents do tag a `suggested_owner`
in their structured return (Appendix C, "failures: [{... suggested_fix}]"
— but actually `suggested_owner` is in the *worklog* "Failures" section,
not the structured return), which is half a routing signal. Team lead
needs explicit triage logic for cross-WS failures.

Note: Appendix C's structured return doesn't include `suggested_owner`
in the failures array — just `test, root_cause, suggested_fix`. So the
team lead has to read the worklog to find ownership. Add `suggested_owner`
to the structured return.

## Q6 — Phase 4 demo + user-triggered checkpoints colliding

Yes, they collide. Two mechanisms:

1. Same-second invocation of the same CP overwrites
   `worklog/checkpoints/CP<N>-<ts>.md` and fails to create the
   second worktree dir.
2. The Phase 4 demo verifier writes to `CP<N>-final-<ts>.md` per
   Appendix F's directory layout, but `run-checkpoint.sh` writes
   `CP<N>-<ts>.md` (no `-final` suffix). So the layout document
   contradicts the script. See **C2** for the unified fix.

The user-triggered run during Phase 4 is a real scenario (user gets
impatient, fires CP1 to see status while Phase 4 is running its own
CP1 verifier). Need PID + suffix.

## Q7 — The "uncommitted changes" problem

Hole confirmed. See **C1**. The whole point of the "snapshot at
invocation time" promise is undermined if the snapshot is *committed*
state and nobody commits. Either (a) commit-on-cadence rituals (fragile)
or (b) `git stash create` to capture working tree (clean). Without one
of these, every user-triggered checkpoint runs against pre-implementation
HEAD code and reports failure for reasons unrelated to the actual work.
This will surprise the user the first time they fire CP1.

## Q8 — Workstream lead being a single sequential agent

Acceptable for hackathon. Within-WS parallelism is "impl agents within
a batch in parallel" (Appendix A constraint), which matches the typical
WS shape. One thing accidentally serialized: Phase A (mocks) is
"dispatch ONE implementation agent." For workstreams with multiple
distinct mock surfaces (WS-06 has `staging.fixtures.ts` AND
`salmon.jsonl`; WS-04 has both fixture JSON and msw handlers), one
agent serializes work that could be two parallel agents. Trivial,
mostly. Worth noting "dispatch one or more impl agents in parallel for
mock-publish if the mocks are independent."

The bigger structural concern is S2 — Phase A across workstreams is
racing with Phase B across workstreams.

## Q9 — Coordination subagent

Underspecified. See **S1**. Mentioned twice in Phase 2; no template
exists. Will be improvised inconsistently. Add Appendix G with: input
context (escalation worklog path, candidate WS-IDs, contract surfaces,
relevant decisions), output schema (root cause, recommended fix,
files to touch, blast radius), constraints (read-only OR allowed to
edit specific paths — say which).

## Q10 — Subagent return shape size

Mostly OK but loose at the edges. See **S4**. Impl agent's
`files_changed: ["<paths>"]` is unbounded. Verif agent's `failures: [...]`
is unbounded. Cap each at ~10 entries with overflow → "see worklog."

The structured returns themselves are otherwise tight. The 16-WS-leads
return into team lead context is the bigger pressure: 16 returns of
modest size (200-500 tokens each) is manageable; team lead should
process them as a batch (S6) rather than streaming one-at-a-time.

## Q11 — Phase ordering vs user-triggered CP runs

Real UX gap. See **S3**. The user can fire `./scripts/run-checkpoint.sh CP1`
in a separate terminal at any time — that's the actual non-blocking
mechanism. The prompt implies this but never says it explicitly. Add
to CHECKPOINTS.md and Phase 0's user summary: "from a different
terminal, run `./scripts/run-checkpoint.sh CP1` — the team lead's
session continues uninterrupted." Combined with C1 (HEAD lag), the
first time the user does this, results will be misleading.
