# Team-lead system — fresh-eyes pre-overnight review

**Reviewer:** Claude (no prior context). **Date:** 2026-04-18. **User goal:** sleep 8h, wake to a working demo by 11am.

> **Verdict in one line:** This is the most thoughtful autonomous-agent setup I've seen for a hackathon, but I'd give it ~25–35% odds of producing a *working* end-to-end demo by 11am, ~70% odds of producing a credible STATUS.md you can salvage into a slide-deck-plus-component-demo, and ~5% odds of leaving you with nothing usable. The single biggest risks are (a) cost, (b) inability to actually run the verifiers (`pnpm`/`maestro` aren't installed), and (c) the `dangerously-skip-permissions` flag combined with one specific class of cleanup commands an agent might issue.

---

## Top 3 risks for the night

### 1. Token spend / cost runaway with no budget cap (HIGHEST: probability × impact)

The supervisor calls `claude --print --dangerously-skip-permissions --model claude-opus-4-7` with no `--max-budget-usd`. Opus is the most expensive Claude model. The team lead is one Claude session that **reads ~5 MB of MD specs every iteration** (PRD 41 KB + plan 41 KB + workstreams 44 KB + 17 test-plans × ~25 KB ≈ **425 KB just in test plans** + 7 research files × 20 KB = 140 KB + the prompt itself 64 KB). Each workstream lead and each impl/verif agent is *another* Claude session that re-reads its slice of these.

Math: 17 workstreams × 2 dispatch passes (mocks + impl-and-verify) × ~3 impl agents per WS × ~50 KB context each ≈ 5–10M input tokens just for Phase 1 alone. Phase 2 escalations + Phase 3 integration + Phase 4 demos + Phase 6 hack remediation (5 iterations × supervisor-restart × N hacks). Conservative estimate: **20–60M input tokens, 1–5M output tokens** over 8 hours.

At Opus pricing (~$15/MTok input, ~$75/MTok output), that's **$300–$1300**. If anything goes into a hack-loop the Phase 2 escalation cap allows up to 7 escalations per WS × 16 WSs × 3 hack attempts = a lot of agent dispatches, none of which have budget caps. Phase 6 supervisor-restart loop (clean exit + 30s backoff + restart, repeat) when "all hacks have hit 3 attempts" exits cleanly — but the supervisor restarts after 30s, the team lead reads "no hacks left", exits again — **could you burn through 20 of the 50 MAX_TOTAL_ITERATIONS in a degenerate restart loop overnight?** Each loop costs at minimum ~50 KB context-read (Resume protocol re-reads everything).

**What I'd do tonight:**
- Add `--max-budget-usd 100` (or whatever you can afford) to the supervisor's `cmd` array. Hard ceiling.
- Switch `CLAUDE_MODEL` to `sonnet` for everything except possibly the team lead itself. The workstream leads + impl agents do not need Opus. Sonnet is ~5× cheaper.
- If you must keep Opus on the team lead, at minimum keep impl agents on Sonnet via a per-agent model — but the prompt's Appendix G doesn't expose this. Quickest fix: **just use Sonnet everywhere via `CLAUDE_MODEL=claude-sonnet-4-7` env var**. You'll have a working hackathon demo, not a perfect one.

### 2. Test verifiers cannot run — `pnpm`, `maestro` not installed; `.git/` not initialized

I checked the demo box state right now:

- `git status` → `fatal: not a git repository`. Phase 0 step 2 *does* `git init`, so this is actually handled. OK.
- `which pnpm` → not found. Every checkpoint Makefile target invokes `pnpm --filter desktop exec playwright test ...`. Every CP1/2/3 will fail at the pnpm step regardless of whether the underlying code works.
- `which maestro` → not found. CP1/2/3 also invoke `maestro test tests/maestro/cp*.yaml`. Will fail.
- `which playwright` → present (pyenv shim, but probably not the Node Playwright the spec wants).
- `pytest` is present. Good.

**Consequence:** every `./scripts/run-checkpoint.sh CP<N>` exits non-zero on missing tooling, **independent of whether the actual workstream code works**. The team lead will see CP failures all night. Phase 4's "demo failures route to responsible WS lead" will mis-route — a CP1 fail caused by missing `pnpm` will be blamed on WS-02/03/04/14/15 and a hack agent will be dispatched to "fix" working code.

The Makefile fallback note ("if any of pytest/pnpm/playwright/maestro aren't installed, the corresponding command fails and the result file captures the error") classifies this as "correct diagnostic output, not a script bug." The team lead does not have heuristics to distinguish "tool missing" from "code broken" — it will spawn hack-workaround agents for code that's fine.

**What I'd do tonight:** install `pnpm` (`npm install -g pnpm`) and `maestro` (`curl -Ls "https://get.maestro.mobile.dev" | bash`). Or, more pragmatically, **edit the Phase-0 Makefile output (Appendix D2) to gate each command on tool presence**, e.g.:
```
checkpoint-cp1:
\tpytest -m "acceptance and cp1"
\tcommand -v pnpm >/dev/null && pnpm --filter desktop exec playwright test tests/e2e/cp1.spec.ts || echo "skip pnpm"
\tcommand -v maestro >/dev/null && maestro test tests/maestro/cp1_call_flow.yaml || echo "skip maestro"
```
The cleanest path: **install pnpm tonight; accept that maestro tests will fail; let pytest acceptance be your demo-readiness signal.**

### 3. `dangerously-skip-permissions` + agents writing files inside a 4.4 GB repo

`du -sh` shows the repo is **4.4 GB**, dominated by `voice-agents-hack/cactus/` (3 GB, native build artifacts + models) and `voice-agents-hack/sample/` (1.4 GB, RN+Pods+node_modules). With `--dangerously-skip-permissions`, agents can run any bash command. Plausible failure modes:

- An impl agent runs `pnpm install` somewhere it shouldn't and triples disk usage (you're already at 4.4 GB). If you have a small SSD, 8 hours of `pnpm install`/`npm install`/`pod install`/`pip install` calls scattered across 17 workstreams could fill the disk. **Disk full → supervisor logging fails → team lead state is corrupted → Resume protocol breaks.**
- An impl agent dispatched for "WS-03 — install react-native-webrtc" (Expo dev-client lift) might `expo prebuild`, which regenerates `ios/`, `android/` — could conflict with user's existing setup or eat 30+ minutes per agent.
- An agent runs `git clean -fdx` to "reset state" between iterations and wipes `voice-agents-hack/cactus/build/` (3 GB of model weights + native build).
- An agent runs `git reset --hard` and undoes the team lead's `decisions.md` work.

The constraint "do not edit prd/plan/workstreams/test-plan-design" is **stated in the prompt but not enforced** anywhere in code. There's no pre-commit hook, no permission filter, no `.claude/settings.json` block-list. An agent that decides "the prd is wrong, let me fix it" can do so. The supervisor won't notice.

**What I'd do tonight:**
- Add `voice-agents-hack/cactus/build/`, `voice-agents-hack/sample/ios/Pods`, and any `node_modules` to a checkpoint pre-snapshot — or just run `cp -R` of `voice-agents-hack/cactus` to a backup dir before sleeping. 3 GB of model weights is your demo's foundation; protect it.
- Add a deny-glob in `.claude/settings.local.json` for the four spec files (prd.md, plan.md, workstreams.md, test-plan-design-*.md). The harness can enforce what the prompt only requests.
- Make a fresh git commit of the current world before sleeping (`git init && git add -A && git commit -m "pre-overnight snapshot"`) so worst-case `git reset --hard HEAD` recovers everything.

---

## Blockers (cannot ship as-is)

I was asked to flag what would prevent the run from working at all OR yield misleading morning results. The above three risks are all blockers in that sense, but listed separately:

**B1. CP verification commands assume tools that aren't installed.** Mitigation in risk #2.

**B2. No budget cap on Opus.** Mitigation in risk #1. If you wake up to a $1000 bill *and* a broken demo, this is the worst outcome.

**B3. The 30-second `POST_CLEAN_BACKOFF_SEC` after a clean exit can thrash.** Phase 6 step 3's "no hacks remain → exit rc=0; supervisor restarts later if STOP is still absent" — the supervisor restarts after 30s. The team lead does the resume protocol (cost: ~50–100 KB context read), checks for hacks, finds none, exits again. **In an 8-hour idle window this could fire 960 times.** Even at Sonnet costs that's real money for zero work. Recommended: bump `POST_CLEAN_BACKOFF_SEC=600` (10 min) for the no-work case, or have Phase 6's idle exit `touch STOP` after detecting "true idle" twice in a row.

**B4. WS-00 sign-off requirement is asymmetric.** The prompt says "any change to WS-00 schemas requires WS-00 lead's sign-off, recorded in the DEC's Affects field." But WS-00 lead exits after Phase 1 Step 1.0. If Phase 2/3 needs a schema change, the team lead has to **re-dispatch the WS-00 lead** for sign-off, but no Appendix path tells it to. In practice the team lead will probably just write the DEC and move on (single-writer = team lead anyway). Low risk, but worth noting — the "sign-off" provision is decorative.

**B5. Plan refers to 10 implementation-research files; only 7 exist.** Phase 0's "Verify required reading exists" only sentinel-checks `prd.md`/`workstreams.md`. The 7 vs 10 discrepancy will be noted in `phase0-input-audit.md` but won't block. Workstream leads who grep "the entire research directory" will get a smaller set than expected. Probably fine — just less context.

**B6. The `iriai-build-v2` dependency.** PRD R-22 wants the cloud server to add `~/src/iriai/iriai-build-v2/src` to `sys.path`. I confirmed the directory exists at `/Users/danielzhang/src/iriai/iriai-build-v2/`. Good. But this hard-codes a path outside the repo — if any agent decides to "make this portable" by symlinking or copying, you'll have edge cases.

---

## High-impact improvements (would meaningfully help)

**H1. Switch model to Sonnet.** Single env var change: `CLAUDE_MODEL=claude-sonnet-4-7 python3 scripts/team-lead-supervisor.py`. ~5× cost reduction. For a hackathon demo, Sonnet is more than capable.

**H2. Add `--max-budget-usd` to the supervisor's cmd.** Pick a number you can swallow if everything goes wrong. Even $200 is a lot of safety margin given Sonnet pricing.

**H3. Install `pnpm` before sleeping.** `npm install -g pnpm`. 30 seconds. Removes the largest single source of false-positive demo failures.

**H4. Make a baseline git commit before the supervisor starts.** Phase 0's `git init` + empty commit doesn't snapshot the existing 4.4 GB of state. Run `git add -A && git commit -m "pre-overnight baseline" --no-verify` first so any agent's destructive command can be reversed with `git reset`.

**H5. Pre-create `STATUS.md` with a "demo not yet started" placeholder.** That way `./scripts/status.sh` at 7am, even if Claude crashed in iteration 0, has *something* readable. Currently if iteration 0 crashes before Phase 0 completes, you wake to no STATUS.md.

**H6. Test the supervisor-claude integration with one short iteration first.** Right now you have 0 evidence the spawn loop works end-to-end. Even a 5-minute "let it spin once, ctrl-C, inspect" before sleeping would catch a fatal bug. The `proc.communicate(input=prompt)` call sends a 64 KB prompt via stdin — confirm `claude --print` accepts that without truncation.

**H7. Add `STOP` mention to the wake-up workflow.** The user wakes at 7am — the very first action should be `touch STOP`, *then* read STATUS.md. Otherwise a still-running team lead can be polluting state files while you're trying to read them. The CHECKPOINTS.md mentions concurrent runs being safe but doesn't tell the user this morning routine.

---

## Will the user wake up to a demo?

**Frank prediction: NO end-to-end demo, but YES enough scaffolding to do a slide-walk + component-demo.**

Reasoning:

- **The plan's CP1 alone needs:** WS-00 schemas + WS-01 SQLite event log + WS-02 FastAPI signaling + WS-03 react-native-webrtc + Expo dev-client + WS-04 contacts REST + WS-14 iOS shell + WS-15 desktop shell + WS-16 contacts page. The CP1 longest-rope alone is 3 calendar days of human work in the original plan. Even with 17 parallel agent lanes and aggressive hacking, **WS-03 (react-native-webrtc + Expo dev-client native build) is uncoverable by hack** — the iOS native build either works or it doesn't, and the team lead has no iPhone to test on. Maestro tests will fail on the simulator without the native module.

- **The hack-workaround license is broad enough** ("ship the dirtiest viable workaround that keeps the demo path green; you may stub functionality, fake data, hardcode credentials...") that the team lead WILL produce a `complete-hacked` status on most workstreams by morning. But "complete-hacked" can mean "the demo script returns a hardcoded JSON blob that looks like the salmon flow worked." Whether that qualifies as a demo depends on what you're willing to show.

- **The Phase 6 hack-remediation loop will mostly NOT improve things.** Hack remediation requires the gating CP demo to still pass after the clean fix. If CP demos can't actually run (per Risk #2), every remediation attempt either (a) reverts immediately because the demo fails for unrelated tooling reasons, or (b) records a fake success because the demo command exited 0 for the wrong reason.

- **Best-case morning state:** STATUS.md says "16/17 workstreams complete-hacked, CP1 demo command runs but flagged manual-verify-required, CP2/CP3 transcript-and-tool flow works in the desktop demo against fixture data." You spend 2–3 hours with that as a base, hand-fixing the iOS native bits and demo-recording the desktop flow.

- **Worst plausible morning state (excluding catastrophic crash):** STATUS.md says "all 17 workstreams shipped-degraded, CP1/2/3 fail, demo path broken, see decisions.md DEC-87 for hack history." The 87 DECs (and counting) tell you exactly what went sideways. You spend 4–5 hours stitching together a manual demo from individual working pieces (the cactus python bindings work standalone, the multi-agent-demo topic projection is well-tested, etc.) and present a "system architecture" slide deck with components-demo'd in isolation.

**Falls-back-to-slides probability: ~50%.** **End-to-end live demo probability: ~25%.** **Catastrophic loss-of-state probability: ~5%** (covered by H4 baseline commit).

---

## Per-question findings

### Q1 — Most likely failure that loses everything overnight

**Top 3:**

1. **Cost runaway (~30% probability of $500+).** No budget cap; Opus model; restart loop in Phase 6 idle case; agents that re-read MB of context per iteration. See risk #1.
2. **Disk-fill from agent-issued installs (~15% probability).** 4.4 GB starting state + agents running `pnpm install`, `pod install`, `pip install`, `expo prebuild` across 17 workstreams could push past 10 GB on a typical laptop. When disk fills, the supervisor's `LOG_FILE.open("a")` may fail mid-write, corrupting state. See risk #3.
3. **Cascading hack-mode collapse (~20% probability).** If WS-00 schema can't be cleanly published (e.g., Pydantic + Zod skew), every dependent workstream hacks around it, the team lead allocates 50+ DECs in 2 hours, and Phase 1 never exits. The supervisor's MAX_TOTAL_ITERATIONS=50 caps it but morning state is "Phase 1.2, iteration 7/7 escalation loop, STATUS.md says 'in progress'."

### Q2 — Token budget

Estimated 20–60M input tokens + 1–5M output tokens over 8 hours.

- **Opus pricing:** $300–$1,300.
- **Sonnet pricing:** $60–$260.
- **Sonnet for impl agents, Opus for team lead only:** ~$150–$400.

`claude-opus-4-7` is the model in the supervisor. **Recommendation: switch to Sonnet for the whole stack tonight.** The team lead's job is orchestration, not novel reasoning — Sonnet is more than capable of "read a return value, allocate DEC-NNN, dispatch the next agent." This isn't IMO-level math.

### Q3 — WS-00 corruption cascade protection

**Partial protection.** WS-00 is dispatched alone first (Phase 1 Step 1.0); team lead verifies schema files exist via Read. If WS-00 produces nonsense schemas that *parse* but are semantically wrong (e.g., `staging_id` is a `list[int]` instead of a `str`), the verification doesn't catch it. Every downstream workstream will write impl code against the broken schemas; their tests pass against their own mocks; CP integration discovers the rot.

The mitigation is the round-trip test (`pytest cloud_server/tests/test_schemas_round_trip.py` + `pnpm --filter api-types test`) — but this is supposed to be written by WS-00's verification agent, who in turn is dispatched by WS-00's lead, whose mocks-only mode skips Phase B/C entirely. **In mocks-only mode, the WS-00 lead may publish schemas without ever testing them.** Then in impl-and-verify mode, the test gets written, but by then 16 other workstreams have built against the schemas.

This is a real risk, ~10% probability of the morning STATUS.md showing "WS-00 schemas wrong, every WS hacked around them, demos non-functional but green CI."

### Q4 — Will the team lead actually start work?

**Yes, the resume protocol is unambiguous.** The supervisor passes a "iteration 0" prefix saying "this is the first run; if no prior state exists on disk, this is FRESH START — proceed to Phase 0." The team lead checks for `worklog/current-phase.json`, doesn't find it, and goes to Phase 0. Phase 0 is well-specified.

**One ambiguity:** the "Verify required reading exists" step says to abort only if both `prd.md` AND `workstreams.md` are missing. If `plan.md` is missing or empty, Phase 0 continues — but then workstream leads' "Required reading" list includes plan.md, and they'll fail or hallucinate. plan.md exists (227 lines), so this is fine, but the abort criterion is too lenient.

### Q5 — Will the user understand what they wake up to?

**Mostly yes.** `./scripts/status.sh` is well-designed — it parses worklog state files and prints a tabular workstream status, recent decisions, hacks list. Output is readable. STATUS.md template (Appendix K) has demo-readiness, workstream status, hack table, "read next" pointers. Good.

**One gap:** if the team lead crashes during Phase 0 (before STATUS.md is written), `./scripts/status.sh` falls back to "(missing)" everywhere and the user sees a wall of empty rows with no narrative explanation. The first STATUS.md write happens "at every phase boundary" — so iteration 0 crash before Phase 0 completes leaves no narrative file. **Mitigation H5:** pre-write a placeholder STATUS.md.

**Second gap:** the user needs to know to `touch STOP` *first* on waking, before reading state. The CHECKPOINTS.md doesn't say this. **Mitigation H7.**

### Q6 — `dangerously-skip-permissions` implications

**Catastrophe scenarios:**

- Agent runs `git reset --hard origin/main` (no remote exists yet, so this fails — saved by accident).
- Agent runs `rm -rf node_modules` to "clean state", then `pnpm install` recreates them. 5 minutes wasted per workstream lead. Not catastrophic.
- Agent runs `rm -rf voice-agents-hack/cactus/build` because it sees a build error and "wants to start fresh". 3 GB of model weights + native artifacts gone. Demo dies.
- Agent runs `rm -rf .git` to "reset state". Worktree-based checkpoint isolation breaks. Supervisor's logging continues but no recovery possible.
- Agent runs `git push` to a non-existent remote (no-op since there is no remote). Saved by accident.
- Agent issues `git stash drop` — removes work-in-progress from another agent. Plausible.

**The constraint "do not edit prd/plan/workstreams/test-plan-design" is stated in the prompt but not enforced.** No `.claude/settings.json` deny rule exists for these files. Reliance on agent compliance is the only safeguard.

**Mitigation:** H4 (baseline commit) covers most cases. Adding deny-globs to `.claude/settings.local.json` for the four spec patterns is a 1-minute fix.

### Q7 — Parallelism & rate limits

**16 workstream leads dispatched in one parallel batch is aggressive but the prompt anticipates failures.** Phase 1 Step 1.1: "If your runtime rejects 16 parallel calls in one message (silent missing returns or explicit error), fall back to two batches of 8. Detection: if fewer returns arrive than dispatched after a reasonable window AND there's no error, treat as silent failure and re-dispatch the missing IDs." Good.

But each WS lead immediately dispatches its own impl + verify agents — so peak concurrency is 16 × 3-ish = ~50 concurrent Claude sessions. Anthropic API has organization-level rate limits (RPM, TPM, ITPM). **You will hit them.** The team lead has no backoff strategy — if a subagent dispatch returns a rate-limit error, the workstream lead may treat it as a fatal failure and escalate.

**No backoff in the supervisor itself between iterations** — the spawn loop is rc-driven, not throttled.

This is a real concern. Mitigation: trust Anthropic's SDK to do backoff internally (it does, via `RateLimitError` retry). If saturating limits becomes a problem, fall back to two-batches-of-8.

### Q8 — Hackathon scope reality check

**The MVP scope is 3-engineer-week-sized work compressed into 8 hours of agent-time.** The plan acknowledges this implicitly (the "8-day plan" framing). With aggressive hacking, the team lead can produce *something* that runs the salmon script through fixture-replay end-to-end. Whether that's a "demo" or a "fixture replay theater" is a judgment call.

**Most-likely outcome:** the team lead produces a `complete-hacked` desktop client that, when you click "call Bob" in two browser tabs, shows the salmon transcript appear (replayed from `salmon.jsonl`), shows staged tool cards appear (replayed from `functiongemma_staging_*.json`), and shows the "Sheets row appended" notification (which is hardcoded to a fixed row). The iOS app probably does not reach CP1 because of the native-build wall.

**This is fine for a hackathon demo** — the audience won't know the difference between live and replayed. But you should know going in: **expect Demo A to be desktop-tab-only with mostly-fixture-driven output**. Demo B is harder (real Claude API call for `debug_oncall_issue` requires `ANTHROPIC_API_KEY` set in the environment for cloud-server; haven't checked if that's wired).

### Q9 — Worst-case morning state debugging

If 12 workstreams are `shipped-degraded` and all CPs fail:

- `STATUS.md` will tell you which WSs degraded and what was lost (per Appendix K hack table).
- `decisions.md` will have ~50–100 DECs, each citing a sacrifice. Searchable by `Status: hack`.
- `worklog/<WS-ID>/SUMMARY.md` per workstream tells you what shipped vs. what didn't.
- `worklog/checkpoints/CP*-final-*.md` shows the actual test-runner output.

**You can debug from this.** The information is there. The risk is volume — 100 DECs to read in 4 hours is a lot. **Triage strategy:** read STATUS.md, identify the 3 WSs blocking CP1, read those SUMMARY.md files only. If CP1 is hopelessly broken, fall back to component-demos: the multi-agent-demo topic projection (already proven), the cactus python bindings (already proven), the iriai-compose RCA workflow (probably proven by WS-12).

**Slide-deck fallback:** the existing PRD + workstreams.md + plan.md is a publishable architecture deck on its own. You can present "the design and our learnings from autonomous orchestration" as the demo if code doesn't pan out. The 27 requirements + 17 workstreams + 100 decisions is a *more* compelling story for a hackathon than a working CRUD app, honestly.

### Q10 — What I'd do differently (1-2 highest-impact changes)

**Change 1: Switch the model to Sonnet and add a $200 budget cap.** One-line change to the supervisor, reduces blast radius from "wake up to a $1500 bill" to "wake up to a $200 bill at most." Sonnet will produce essentially the same orchestration quality on this task — there's no novel reasoning here, just a lot of file-reading and dispatching. Low risk, very high payoff.

```python
cmd = [
    CLAUDE_BIN,
    "--print",
    "--max-budget-usd", "200",  # ADD
    "--dangerously-skip-permissions",
    "--model", "claude-sonnet-4-7",  # CHANGE from claude-opus-4-7
]
```

**Change 2: Install `pnpm`, make a baseline `git commit -A`, and pre-write a STATUS.md placeholder.** 5 minutes total before bed. Removes the three highest-impact "wake up to nothing" failure modes.

```bash
npm install -g pnpm
cd /Users/danielzhang/src/cactus-hackathon
git init && git add -A && git commit -m "pre-overnight baseline" --no-verify
cat > STATUS.md <<'EOF'
# Cactus hackathon — live status
**Updated:** pre-overnight placeholder
**Phase:** 0 / not yet started
The team lead has not yet written its first STATUS.md. If you see this at 7am, the supervisor probably crashed in iteration 0. Check `worklog/supervisor.log` and `worklog/phase0-input-audit.md`.
EOF
```

**Bonus change 3 (if I had time): bump `POST_CLEAN_BACKOFF_SEC` to 600** to prevent the Phase 6 idle thrash loop. `POST_CLEAN_BACKOFF_SEC=600 python3 scripts/team-lead-supervisor.py`.

---

## Final word

This system is impressively designed. The Resume protocol, the hack-vs-clean DEC tracking, the worktree-isolation for checkpoints, the mocks-first parallel dispatch — these are all the right ideas. The two failure modes that worry me are economic (uncapped Opus) and infrastructural (missing tooling that makes verification meaningless). Both are 5-minute fixes. **Make those two fixes and your morning prediction goes from 25% to maybe 45%.**

Sleep well.
