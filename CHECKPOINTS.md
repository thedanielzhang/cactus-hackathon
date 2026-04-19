# Checkpoint runs

This file tells the user how to verify CP1 / CP2 / CP3 against the
current state of the repo at any time, without disturbing the team
lead's implementation work.

## How to run

In a SEPARATE terminal (the team-lead Claude session keeps running
undisturbed), from the repo root:

```bash
./scripts/run-checkpoint.sh CP1   # or CP2, CP3
```

Results land in `worklog/checkpoints/CP<N>-<TS>-<PID>.md`. The script:

- Captures your current working tree (including uncommitted +
  untracked files) into a temp commit.
- Creates a temp git worktree from that snapshot.
- Runs `make checkpoint-cp<N>` in the worktree (pytest +
  Playwright + Maestro).
- Removes the worktree on exit (cleanup runs even if the script
  is interrupted, except SIGKILL — recover with
  `git worktree prune`).

## What each CP verifies

- **CP1 — "It calls."** Two clients can place + accept a P2P call,
  audio flows both ways, hang-up tears down cleanly. Workstreams
  required: WS-00, WS-01, WS-02, WS-03, WS-04 (contacts), WS-14
  (header+contacts screen), WS-15 (desktop call shell), WS-16
  (contacts page).

- **CP2 — "It understands."** CP1 plus live transcripts on both
  sides; agent stages tool calls visibly; topic labels update.
  Workstreams required: above + WS-05, WS-06, WS-07, WS-09.

- **CP3 — "It acts."** CP2 plus topic-boundary commit fires (or
  discards) staged calls; local + cloud tools execute; dashboard
  call view shows transcript + tool timeline. Workstreams
  required: above + WS-08, WS-10, WS-11, WS-12, WS-13.

## When to expect each CP to plausibly pass

Watch the team lead's end-of-turn summaries. When the workstreams
required for a CP are all `complete` or `complete-hacked`, that CP
is worth running. Earlier runs WILL fail and that's fine — they
tell you exactly which workstream is
not yet ready.

## Reading results

Each result file at `worklog/checkpoints/CP<N>-<TS>-<PID>.md` has:
- snapshot ref + whether working tree was captured
- the `make` output verbatim
- the exit code

Exit code 0 means the checkpoint passed. Anything else: read the
output for which command failed.

## Concurrent runs

Safe. Each invocation gets its own `<TS>-<PID>` so no two runs
collide on filename or worktree path.

## Run started: 2026-04-19
