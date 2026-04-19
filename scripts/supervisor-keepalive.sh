#!/usr/bin/env bash
# OS-level keep-alive wrapper for the team-lead supervisor.
# Restarts the Python supervisor on any exit (crash, OOM, signal)
# until ./STOP appears.
#
# Use this INSTEAD of running team-lead-supervisor.py directly:
#   ./scripts/supervisor-keepalive.sh
#
# To stop:
#   touch STOP   (graceful — supervisor finishes current iter, exits, wrapper sees STOP, exits)
#   Ctrl-C       (kills the wrapper; supervisor + child claude die via signal cascade)
#
# Logs to worklog/.supervisor/keepalive.log

set -uo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo"

stop_file="$repo/STOP"
log_dir="$repo/worklog/.supervisor"
mkdir -p "$log_dir"
log="$log_dir/keepalive.log"

ts() { date -u +"%Y-%m-%dT%H:%M:%SZ"; }
say() { echo "$(ts)  [keepalive] $1" | tee -a "$log"; }

trap 'say "received signal; killing supervisor and exiting"; \
      kill -TERM $sup_pid 2>/dev/null; wait $sup_pid 2>/dev/null; exit 130' INT TERM

say "============================================================"
say "Keepalive wrapper start. Repo=$repo. STOP=$stop_file."

attempt=0
while true; do
  if [ -f "$stop_file" ]; then
    say "STOP file present; exiting wrapper."
    exit 0
  fi
  attempt=$((attempt + 1))
  say "Spawning supervisor attempt $attempt"
  python3 scripts/team-lead-supervisor.py &
  sup_pid=$!
  wait $sup_pid
  rc=$?
  say "Supervisor exited rc=$rc"
  if [ -f "$stop_file" ]; then
    say "STOP present after supervisor exit; not restarting."
    exit 0
  fi
  # Don't thrash: 60s backoff between supervisor restarts.
  say "Backing off 60s before restarting supervisor."
  sleep 60
done
