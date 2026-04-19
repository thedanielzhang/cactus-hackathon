#!/usr/bin/env python3
"""Team lead supervisor.

Wraps the implementation team lead Claude Code session in a respawn
loop so the orchestration cannot crash unrecoverably. Restarts the
team lead on every exit (clean or crash) until either:
  - ./STOP exists at the start of the next iteration (user signal), OR
  - MAX_CONSECUTIVE_FAILURES are hit in a row (structural bug;
    gives up rather than infinite-loop), OR
  - MAX_WALL_CLOCK_HOURS elapsed.

The team lead's prompt at ./implementation-team-lead-prompt.md is
~64 KB. We pass it as a CLI positional argument (NOT stdin — Claude
Code issue #7263 silently truncates stdin >7 KB and returns rc=0
with empty output). macOS ARG_MAX is 1 MB so 64 KB fits comfortably.

The team lead's "Resume protocol" reads state from disk on every
restart, so this supervisor doesn't need to pass any context other
than the prompt itself plus a small "SUPERVISOR NOTE" prefix.

Usage:
    python3 scripts/team-lead-supervisor.py

To stop gracefully (after current iteration completes):
    touch STOP

To kill immediately (also kills any in-flight team lead session):
    Ctrl-C the supervisor

Configuration via env vars:
    CLAUDE_BIN                  default: "claude"
    CLAUDE_MODEL                default: "claude-opus-4-7"
    CLAUDE_MAX_TURNS            default: 300
    MAX_CONSECUTIVE_FAILURES    default: 5
    MAX_TOTAL_ITERATIONS        default: 200
    MAX_WALL_CLOCK_HOURS        default: 10
    POST_CLEAN_BACKOFF_SEC      default: 30
    IDLE_BACKOFF_SEC_LIST       default: "60,300,1800"  (escalating
                                backoff for consecutive nothing-to-do exits)
    POST_FAILURE_BACKOFF_SEC    default: "10,30,60,120,300"
"""

from __future__ import annotations

import atexit
import os
import signal
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
PROMPT_FILE = REPO / "implementation-team-lead-prompt.md"
STOP_FILE = REPO / "STOP"
WORKLOG_DIR = REPO / "worklog"
SUPERVISOR_DIR = WORKLOG_DIR / ".supervisor"
LOG_FILE = SUPERVISOR_DIR / "run.log"
IDLE_MARKER = SUPERVISOR_DIR / "phase6-idle-marker"

CLAUDE_BIN = os.environ.get("CLAUDE_BIN", "claude")
CLAUDE_MODEL = os.environ.get("CLAUDE_MODEL", "claude-opus-4-7")
CLAUDE_MAX_TURNS = int(os.environ.get("CLAUDE_MAX_TURNS", "300"))
MAX_CONSECUTIVE_FAILURES = int(os.environ.get("MAX_CONSECUTIVE_FAILURES", "5"))
MAX_TOTAL_ITERATIONS = int(os.environ.get("MAX_TOTAL_ITERATIONS", "200"))
MAX_WALL_CLOCK_HOURS = float(os.environ.get("MAX_WALL_CLOCK_HOURS", "10"))
POST_CLEAN_BACKOFF_SEC = int(os.environ.get("POST_CLEAN_BACKOFF_SEC", "30"))
IDLE_BACKOFF = [
    int(s) for s in os.environ.get(
        "IDLE_BACKOFF_SEC_LIST", "60,300,1800"
    ).split(",")
]
BACKOFF_FAILURE = [
    int(s) for s in os.environ.get(
        "POST_FAILURE_BACKOFF_SEC", "10,30,60,120,300"
    ).split(",")
]

# Env vars passed through to claude for overnight reliability.
CLAUDE_ENV_OVERRIDES = {
    "CLAUDE_ENABLE_STREAM_WATCHDOG": "1",
    "CLAUDE_STREAM_IDLE_TIMEOUT_MS": "300000",
    "BASH_MAX_TIMEOUT_MS": "1800000",
    "CLAUDE_CODE_MAX_RETRIES": "15",
}

_current_proc: subprocess.Popen | None = None


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def log(msg: str) -> None:
    line = f"{now_iso()}  {msg}"
    print(line, flush=True)
    SUPERVISOR_DIR.mkdir(parents=True, exist_ok=True)
    with LOG_FILE.open("a") as f:
        f.write(line + "\n")


def stop_requested() -> bool:
    return STOP_FILE.exists()


def cleanup_child() -> None:
    """Best-effort terminate child claude process on supervisor exit."""
    global _current_proc
    if _current_proc is None:
        return
    if _current_proc.poll() is not None:
        return
    try:
        log(f"Cleanup: terminating child claude (pid {_current_proc.pid})")
        _current_proc.terminate()
        try:
            _current_proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            log("Child did not exit within 10s; killing.")
            _current_proc.kill()
    except Exception as e:
        log(f"Cleanup error: {e}")


def handle_signal(signum: int, frame) -> None:
    log(f"Received signal {signum}; cleaning up and exiting.")
    cleanup_child()
    sys.exit(128 + signum)


def build_prompt(iteration: int) -> str:
    if not PROMPT_FILE.exists():
        log(f"FATAL: prompt file not found at {PROMPT_FILE}")
        sys.exit(2)
    base = PROMPT_FILE.read_text()
    if iteration == 0:
        prefix = (
            "SUPERVISOR NOTE — iteration 0. First spawn this run. "
            "Apply the Resume protocol; if no prior state on disk, "
            "this is a FRESH START — proceed to Phase 0.\n\n"
        )
    else:
        prefix = (
            f"SUPERVISOR NOTE — iteration {iteration}. The prior "
            f"session has exited. Apply the Resume protocol; "
            f"reconstruct state from disk and continue.\n\n"
        )
    return prefix + base


def consecutive_idle_count() -> int:
    """Read the supervisor's idle marker counter (resets on real work)."""
    if not IDLE_MARKER.exists():
        return 0
    try:
        return int(IDLE_MARKER.read_text().strip())
    except Exception:
        return 0


def write_idle_count(n: int) -> None:
    SUPERVISOR_DIR.mkdir(parents=True, exist_ok=True)
    IDLE_MARKER.write_text(str(n))


def detect_idle_exit() -> bool:
    """Heuristic: did the team lead exit because Phase 6 found nothing
    to do? Look for a fresh idle sentinel the team lead writes."""
    sentinel = WORKLOG_DIR / "phase6-idle-this-iter"
    if sentinel.exists():
        try:
            sentinel.unlink()
        except Exception:
            pass
        return True
    return False


def spawn_team_lead(iteration: int) -> int:
    global _current_proc
    prompt = build_prompt(iteration)
    log(
        f"Spawning team lead (iter {iteration}, model {CLAUDE_MODEL}, "
        f"bin {CLAUDE_BIN}, max-turns {CLAUDE_MAX_TURNS})"
    )
    cmd = [
        CLAUDE_BIN,
        "--print",
        "--dangerously-skip-permissions",
        "--model", CLAUDE_MODEL,
        "--max-turns", str(CLAUDE_MAX_TURNS),
        "--",
        prompt,  # positional arg — avoids stdin truncation bug #7263
    ]
    env = os.environ.copy()
    env.update(CLAUDE_ENV_OVERRIDES)
    try:
        _current_proc = subprocess.Popen(
            cmd,
            stdout=sys.stdout,
            stderr=sys.stderr,
            cwd=str(REPO),
            env=env,
        )
        rc = _current_proc.wait()
        return rc
    except FileNotFoundError:
        log(
            f"FATAL: claude binary not found at '{CLAUDE_BIN}'. "
            "Set CLAUDE_BIN env var or install Claude Code."
        )
        sys.exit(2)
    except KeyboardInterrupt:
        cleanup_child()
        sys.exit(130)
    finally:
        _current_proc = None


def main() -> None:
    signal.signal(signal.SIGTERM, handle_signal)
    signal.signal(signal.SIGINT, handle_signal)
    atexit.register(cleanup_child)

    log("=" * 60)
    log(
        f"Supervisor start. Repo={REPO}. STOP file={STOP_FILE}. "
        f"Model={CLAUDE_MODEL}. Max-turns={CLAUDE_MAX_TURNS}. "
        f"Max consecutive failures={MAX_CONSECUTIVE_FAILURES}. "
        f"Max total iterations={MAX_TOTAL_ITERATIONS}. "
        f"Max wall-clock hours={MAX_WALL_CLOCK_HOURS}."
    )
    log("To stop gracefully: `touch STOP` from any terminal.")

    start_ts = time.monotonic()
    iteration = 0
    consecutive_failures = 0

    while True:
        if stop_requested():
            log("STOP file present at iteration start; exiting.")
            sys.exit(0)
        if iteration >= MAX_TOTAL_ITERATIONS:
            log(
                f"Hit MAX_TOTAL_ITERATIONS ({MAX_TOTAL_ITERATIONS}); "
                "stopping. Raise via env var if intended."
            )
            sys.exit(0)
        wall_hours = (time.monotonic() - start_ts) / 3600
        if wall_hours >= MAX_WALL_CLOCK_HOURS:
            log(
                f"Hit MAX_WALL_CLOCK_HOURS ({MAX_WALL_CLOCK_HOURS}h) "
                f"after {wall_hours:.1f}h; stopping."
            )
            sys.exit(0)

        rc = spawn_team_lead(iteration)
        log(f"Team lead iter {iteration} exited rc={rc}")

        if rc == 0:
            consecutive_failures = 0
            if stop_requested():
                log("STOP file present after clean exit; exiting.")
                sys.exit(0)
            if detect_idle_exit():
                idle_n = consecutive_idle_count() + 1
                write_idle_count(idle_n)
                backoff_idx = min(idle_n - 1, len(IDLE_BACKOFF) - 1)
                backoff = IDLE_BACKOFF[backoff_idx]
                log(
                    f"Phase 6 idle exit (consecutive idle {idle_n}); "
                    f"backing off {backoff}s before restart."
                )
                time.sleep(backoff)
            else:
                write_idle_count(0)  # real work happened; reset
                log(
                    f"Clean exit; backing off {POST_CLEAN_BACKOFF_SEC}s "
                    "before restart."
                )
                time.sleep(POST_CLEAN_BACKOFF_SEC)
        else:
            consecutive_failures += 1
            if consecutive_failures >= MAX_CONSECUTIVE_FAILURES:
                log(
                    f"Hit MAX_CONSECUTIVE_FAILURES "
                    f"({MAX_CONSECUTIVE_FAILURES}); stopping. "
                    "Investigate worklog/.supervisor/run.log + "
                    "FINAL-REPORT.md."
                )
                sys.exit(2)
            backoff = BACKOFF_FAILURE[
                min(consecutive_failures - 1, len(BACKOFF_FAILURE) - 1)
            ]
            log(
                f"Backing off {backoff}s before restart "
                f"(consecutive failures = {consecutive_failures})."
            )
            time.sleep(backoff)

        iteration += 1


if __name__ == "__main__":
    main()
