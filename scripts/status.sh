#!/usr/bin/env bash
# Aggregated live status of the team lead implementation run.
# Reads raw state files; works even if STATUS.md is stale or missing.
# No-op safe early in the run when most state files don't exist yet.
#
# Usage:
#   ./scripts/status.sh           # default: full aggregate
#   ./scripts/status.sh --short   # one-screen summary

set -uo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo"

# macOS ships bash 3.2; globstar requires bash 4+. We use `find`
# instead of `**` patterns to stay compatible.

short=false
if [ "${1:-}" = "--short" ]; then short=true; fi

bold=$(printf '\033[1m'); dim=$(printf '\033[2m'); reset=$(printf '\033[0m')

hr() { printf '%s\n' "------------------------------------------------------------"; }
hdr() { printf '\n%s%s%s\n' "$bold" "$1" "$reset"; }

now_utc() { date -u +"%Y-%m-%dT%H:%M:%SZ"; }

read_json_field() {
  # read_json_field <file> <key>  (top-level keys only; no jq dep)
  local f="$1" k="$2"
  [ -f "$f" ] || { echo "(missing)"; return; }
  python3 -c "
import json,sys
try:
  d=json.load(open('$f'))
  v=d.get('$k','')
  print(v if v != '' else '(unset)')
except Exception as e:
  print(f'(parse error: {e})')
" 2>/dev/null || echo "(parse error)"
}

count_files() {
  # count_files <glob>
  ls -1 $1 2>/dev/null | wc -l | tr -d ' '
}

latest_file() {
  # latest_file <glob>
  ls -1t $1 2>/dev/null | head -n 1
}

hdr "Cactus hackathon — live status @ $(now_utc)"
hr

# Supervisor process
hdr "Supervisor"
if pgrep -f "team-lead-supervisor.py" >/dev/null 2>&1; then
  pids=$(pgrep -f "team-lead-supervisor.py" | tr '\n' ' ')
  echo "  Running. PID(s): $pids"
else
  echo "  ${dim}Not running.${reset} Start: python3 scripts/team-lead-supervisor.py"
fi

# STOP
if [ -f "STOP" ]; then
  echo "  ${bold}STOP file present${reset} (supervisor will exit at next iteration)."
else
  echo "  STOP file absent."
fi

# Current phase
hdr "Phase"
phase_file="worklog/current-phase.json"
if [ -f "$phase_file" ]; then
  echo "  Phase:     $(read_json_field "$phase_file" phase)"
  echo "  Sub-phase: $(read_json_field "$phase_file" sub_phase)"
  echo "  Updated:   $(read_json_field "$phase_file" timestamp_last_update)"
  echo "  Last:      $(read_json_field "$phase_file" last_action_summary)"
else
  echo "  ${dim}No current-phase.json yet (Phase 0 not reached).${reset}"
fi

# Workstreams
hdr "Workstreams (17)"
printf "  %-6s %-22s %-6s %-22s %s\n" "WS-ID" "Status" "Iter" "Last activity" "Notes"
for n in $(seq -w 0 16); do
  ws="WS-$n"
  state="worklog/$ws/state.json"
  summary="worklog/$ws/SUMMARY.md"
  status="(not-started)"
  iter="-"
  last="-"
  notes=""
  if [ -f "$state" ]; then
    iter=$(read_json_field "$state" iteration_count)
    last_phase=$(read_json_field "$state" last_phase)
    last_ts=$(read_json_field "$state" last_dispatch_ts)
    last="${last_ts:0:19}"
    notes="phase=$last_phase"
  fi
  if [ -f "$summary" ]; then
    # Try to extract status from SUMMARY.md if it has a "**Status:**" line.
    s=$(grep -m1 -E '^\*\*Status:\*\*' "$summary" 2>/dev/null | sed 's/.*Status:\*\* *//')
    [ -n "$s" ] && status="$s"
  elif [ -f "$state" ]; then
    status="(in-flight)"
  fi
  # Count escalations + impl/verif worklogs
  esc=$(count_files "worklog/$ws/escalation-*.md")
  impl=$(count_files "worklog/$ws/impl-*.md")
  ver=$(count_files "worklog/$ws/verif-*.md")
  if [ "$esc" -gt 0 ] || [ "$impl" -gt 0 ] || [ "$ver" -gt 0 ]; then
    notes="$notes; impl=$impl verif=$ver esc=$esc"
  fi
  printf "  %-6s %-22s %-6s %-22s %s\n" "$ws" "$status" "$iter" "$last" "$notes"
done

# Checkpoints
hdr "Checkpoints"
for cp in CP1 CP2 CP3; do
  latest=$(latest_file "worklog/checkpoints/${cp}*-*.md")
  if [ -n "$latest" ]; then
    rc_line=$(grep -m1 -E '^## Exit code:' "$latest" 2>/dev/null | head -n1)
    rc_val=$(echo "$rc_line" | sed -E 's/.*Exit code: *([0-9]+).*/\1/')
    if [ "$rc_val" = "0" ]; then
      verdict="${bold}PASS${reset}"
    elif [ -n "$rc_val" ]; then
      verdict="FAIL (rc=$rc_val)"
    else
      verdict="(running or interrupted)"
    fi
    bn=$(basename "$latest")
    echo "  $cp  $verdict  ($bn)"
  else
    echo "  $cp  ${dim}never run${reset}"
  fi
done

# Decisions
hdr "Recent decisions (last 10)"
if [ -f "decisions.md" ]; then
  grep -E '^## DEC-' decisions.md | tail -n 10 | sed 's/^## /  /'
  total=$(grep -cE '^## DEC-' decisions.md)
  hacks=$(grep -cE '^- \*\*Status:\*\* hack' decisions.md)
  superseded=$(grep -cE '^- \*\*Status:\*\* superseded' decisions.md)
  echo "  ${dim}Total: $total | hack: $hacks | superseded: $superseded${reset}"
else
  echo "  ${dim}No decisions.md yet.${reset}"
fi

# Hacks (active)
hdr "Active hacks (status: hack, not superseded)"
if [ -f "decisions.md" ]; then
  python3 - <<'PY' 2>/dev/null
import re
try:
  text = open("decisions.md").read()
except FileNotFoundError:
  exit()
entries = re.split(r'\n(?=## DEC-)', text)
active = []
for e in entries:
  m = re.match(r'## (DEC-\d+) — (.+)', e)
  if not m: continue
  num, summary = m.group(1), m.group(2).strip()
  status_m = re.search(r'\*\*Status:\*\* *(\w+)', e)
  if status_m and status_m.group(1) == "hack":
    affects_m = re.search(r'\*\*Affects:\*\* *\[?([^\]\n]+)\]?', e)
    affects = affects_m.group(1).strip() if affects_m else "?"
    active.append((num, summary, affects))
if not active:
  print("  None.")
else:
  for num, summary, affects in active[-10:]:
    print(f"  {num}  {summary[:60]}  [affects: {affects}]")
PY
else
  echo "  (no decisions.md)"
fi

# Recent activity
if [ "$short" != "true" ]; then
  hdr "Recent worklog activity (last 10 files)"
  if [ -d worklog ]; then
    find worklog -name '*.md' -type f 2>/dev/null \
      | xargs ls -1t 2>/dev/null | head -n 10 | sed 's|^|  |'
  fi

  hdr "Supervisor log tail (last 15 lines)"
  if [ -f "worklog/.supervisor/run.log" ]; then
    tail -n 15 worklog/.supervisor/run.log | sed 's|^|  |'
  else
    echo "  ${dim}No supervisor log yet.${reset}"
  fi
fi

hr
echo "Quick links:"
echo "  STATUS.md         — team lead's narrative snapshot"
echo "  FINAL-REPORT.md   — full report (when present)"
echo "  decisions.md      — every DEC"
echo "  ./scripts/run-checkpoint.sh CP1   — verify CP1 in isolated worktree"
echo "  touch STOP        — graceful supervisor shutdown after current iteration"
