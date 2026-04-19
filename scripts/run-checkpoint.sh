#!/usr/bin/env bash
# Usage: ./scripts/run-checkpoint.sh CP1|CP2|CP3
# Optional env: RUN_SUFFIX (defaults empty; Phase 4 demo verifier
# sets it to "-final").
#
# Snapshots the working tree (including uncommitted + untracked) into
# a temp git worktree, runs the named checkpoint's tests there, writes
# results to worklog/checkpoints/CP<N>[<SUFFIX>]-<TS>-<PID>.md in the
# main tree. Removes the worktree on exit.
set -euo pipefail

cp="${1:?usage: $0 CP1|CP2|CP3}"
case "$cp" in CP1|CP2|CP3) ;; *) echo "invalid: $cp"; exit 2;; esac

# Pre-flight
git rev-parse --is-inside-work-tree >/dev/null 2>&1 \
  || { echo "not a git repo — run 'git init' first"; exit 3; }
command -v make >/dev/null \
  || { echo "make not installed"; exit 4; }

ts=$(date +%Y%m%dT%H%M%S)
pid=$$
suffix="${RUN_SUFFIX:-}"
main_tree=$(git rev-parse --show-toplevel)
wt="$(dirname "$main_tree")/cactus-hackathon-cp-${cp}${suffix}-${ts}-${pid}"
result="$main_tree/worklog/checkpoints/${cp}${suffix}-${ts}-${pid}.md"
mkdir -p "$(dirname "$result")"

# Snapshot the working tree. `git stash create -u` does NOT do what
# we want — it only captures the INDEX, so untracked files (the bulk
# of an in-progress run: Makefile, decisions.md, cloud_server/,
# packages/, apps/, etc.) are missing from the worktree. Result was
# every checkpoint failing with "no rule to make target checkpoint-cpN".
# Fix: create the worktree at HEAD (skeleton) then rsync the actual
# working-tree state on top. Excludes .git (worktree owns its own)
# and worklog/ (dynamic; we don't want mid-run state in the snapshot).
git -C "$main_tree" worktree add --detach "$wt" HEAD >/dev/null
trap 'git -C "$main_tree" worktree remove --force "$wt" 2>/dev/null \
      || true; git -C "$main_tree" worktree prune 2>/dev/null || true' EXIT

snapshot=working-tree-via-rsync
rsync -a --delete \
  --exclude='.git' \
  --exclude='worklog' \
  "$main_tree/" "$wt/" >/dev/null 2>&1

target="checkpoint-$(echo "$cp" | tr '[:upper:]' '[:lower:]')"

{
  echo "# Checkpoint $cp run @ ${ts} (pid ${pid}, suffix=\"${suffix}\")"
  echo
  echo "- Snapshot ref: $(git -C "$wt" rev-parse HEAD)"
  echo "- Working tree captured: $([ -n "$snapshot" ] && echo yes \
        || echo "no (HEAD only)")"
  echo
  echo "## Output"
  echo
  echo '```'
  set +e
  ( cd "$wt" && make "$target" ) 2>&1
  rc=$?
  set -e
  echo '```'
  echo
  echo "## Exit code: ${rc}"
} > "$result"

echo "Result: $result (exit ${rc})"
exit "$rc"
