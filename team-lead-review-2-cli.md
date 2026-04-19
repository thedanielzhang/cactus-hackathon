# Team-lead supervisor & status pre-flight review (CLI axis)

## Verdict
**blocker** — the supervisor will almost certainly hang or silently no-op on every iteration because it pipes a 64 KB prompt to `claude -p` via stdin, which hits a known headless-mode bug (issue #7263) where stdin >~7 KB returns empty stdout with exit code 0. With rc=0, the supervisor will treat each empty no-op as a "clean exit," sleep 30 s, respawn, and burn through `MAX_TOTAL_ITERATIONS=50` in roughly 25 minutes producing zero work. There are also several smaller issues; details below.

## Blockers

1. **64 KB prompt over stdin will silently truncate to empty output (rc=0).**
   `implementation-team-lead-prompt.md` is **64,134 bytes / 1,456 lines**. GitHub issue [anthropics/claude-code#7263](https://github.com/anthropics/claude-code/issues/7263) documents that headless mode (`-p`) with stdin input ≥ ~7 KB returns empty stdout, exit code 0, no stderr — even with `--verbose`. The bug was closed "not planned" in Sept 2025; not fixed as of the current docs. The supervisor's prompt is ~9× over the failure threshold. Combined with the rc=0 misclassification, the supervisor will think every iteration succeeded cleanly, never trip the failure backoff, never trip `MAX_CONSECUTIVE_FAILURES`, and will just churn until `MAX_TOTAL_ITERATIONS` or wall-clock exhaustion.
   **Fix:** Pass the prompt via the CLI positional arg (`claude -p "$prompt"`), or — better for a 64 KB prompt — write it to a temp file and use `--append-system-prompt-file` (or `--system-prompt-file`) with a tiny CLI prompt like `"Begin."`. The `--append-system-prompt-file` path is what the docs recommend for large prompts and avoids both stdin bug and ARG_MAX risk.

2. **The supervisor never sets `--max-turns` (or `--max-budget-usd`).**
   In headless `-p` mode, with no `--max-turns`, the model can loop indefinitely on a single invocation. Combined with the prompt being a long-running orchestration ("respawn until done"), one runaway iteration could burn hours of API budget before the supervisor regains control. Even a loose cap (e.g. `--max-turns 200`) provides a safety net AND gives the supervisor a reliable non-zero exit code to react to (the docs explicitly say "Exits with an error when the limit is reached"). Without this you are trusting the model to self-terminate, which defeats the supervisor's purpose.

3. **`run-checkpoint.sh` does not exist** at `/Users/danielzhang/src/cactus-hackathon/scripts/run-checkpoint.sh`. The status script's footer instructs the user to run it (`./scripts/run-checkpoint.sh CP1`), and the team-lead prompt presumably calls it for CP1/CP2/CP3 verification. If the team lead actually invokes it during the run, every checkpoint will fail. (You said it's reference / not under review, but it's not present in the repo at all — flagging in case that's a copy-paste/move oversight.)

## Should-fix

4. **Prefer `--bare` for scripted long-running runs.** The docs explicitly recommend `--bare` for SDK/scripted calls; it skips auto-discovery of hooks/skills/plugins/MCP/CLAUDE.md, reducing nondeterminism and startup cost across 50 iterations. Without it, every iteration re-loads anything in `~/.claude` or local `.claude/`, which is a portability and reproducibility hazard for an overnight run.

5. **No environment-variable hardening for overnight reliability.** Documented vars worth setting:
   - `BASH_MAX_TIMEOUT_MS` (default 600 s) — bump to 1800000 (30 min) if any test/install step legitimately runs long, otherwise the model can't choose a long-enough bash timeout.
   - `API_TIMEOUT_MS` (default 600 s) — leave unless you see timeouts.
   - `CLAUDE_CODE_MAX_RETRIES` (default 10) — fine; bump to 15 for overnight if you expect Anthropic API blips.
   - `CLAUDE_ENABLE_STREAM_WATCHDOG=1` + `CLAUDE_STREAM_IDLE_TIMEOUT_MS=300000` — actively prevents the silent hang failure mode where the supervisor sits forever on `proc.communicate()` with no progress.
   - `CLAUDE_CODE_DISABLE_1M_CONTEXT=1` if you DO NOT want 1M context (it's auto-on for Max/Team Opus per docs and may cost more); LEAVE unset if you want it.
   None of these are strictly required, but the watchdog is the most useful — it converts hangs into rc≠0 which the supervisor's failure-backoff logic actually handles.

6. **No SIGTERM / SIGHUP handler.** The supervisor only catches `KeyboardInterrupt` inside `spawn_team_lead`. If the user `kill`s the supervisor (or the terminal closes / SSH drops / system sleep), the child Claude process is orphaned and will keep running detached. Add a top-level `signal.signal(signal.SIGTERM, ...)` and `signal.signal(signal.SIGINT, ...)` handler that terminates the child and exits, OR register an `atexit` hook that calls `proc.terminate()`. Also: `KeyboardInterrupt` while sleeping in `time.sleep(backoff)` is not handled — Ctrl-C during the 30 s/300 s backoff will raise into the bare `while True`, print a traceback, and exit ungracefully.

7. **`SUPERVISOR NOTE` prefix may distract the team lead's Resume protocol.** The prompt prefix is benign textually (the team lead is told to read state from disk regardless), but the iteration counter in the prefix is the supervisor's count, NOT the iteration count the team lead's own state tracks. If the team lead is logging the iteration number anywhere using "this is iteration N" semantics, the two counters will diverge and confuse post-mortem. Cosmetic; not a blocker.

8. **`subprocess.Popen(stdout=sys.stdout, stderr=sys.stderr)` + `communicate(input=...)` has a buffering pitfall.** Inheriting parent stdout/stderr is fine and avoids deadlock (no need to drain pipes from the parent). `communicate(input=...)` writes the full input then closes stdin — also fine. The combination works. BUT: because `text=True` is set and the parent stdout is a TTY, you'll get line-buffered behavior; no deadlock risk, just possibly delayed log lines if Claude buffers internally. Not a blocker. (If this becomes the active failure mode after fixing #1, switch to capturing stdout and forwarding it line-by-line instead.)

9. **Race condition risk on `worklog/supervisor.log`.** The team lead's prompt likely tells it to write to `worklog/` for various artifacts. If it ever writes to or rotates `supervisor.log` directly (concatenation, truncation, etc.), interleaved writes from supervisor + team lead can corrupt that file. Mitigations: rename to `worklog/supervisor-meta.log` or put it in `worklog/.supervisor/` to make the namespace separation explicit, AND add a line to the team lead prompt forbidding writes to that exact path. (You should grep the prompt for `supervisor.log` to confirm — I did not.)

10. **`MAX_TOTAL_ITERATIONS=50` math is fragile for an 8-h run.** Your 10-min/iter assumption × 50 = 500 min = 8.3 h is sane only if every iteration is genuinely 10 min. With `POST_CLEAN_BACKOFF_SEC=30`, that's 25 s/iter overhead, fine. But: if Claude exits in 30 s (e.g. due to the stdin bug, or because state says "done"), 50 iters × 30 s = 25 min and you're done before midnight. Consider basing termination on wall-clock or on a sentinel file the team lead writes ("done.flag") rather than iteration count. Not a blocker.

11. **`POST_CLEAN_BACKOFF_SEC=30` is too short if the supervisor is misclassifying empty stdout as success** (see blocker #1). After fixing #1 it's reasonable. After fix, consider also that 30 s between clean exits is short enough to thrash if the team lead repeatedly exits early — bump to 120 s if you want gentler.

## CLI findings

Verified against official docs:

- **`--print` / `-p`**: BOTH valid. Per [CLI reference](https://code.claude.com/docs/en/cli-reference), `-p, --print` "Print response without interactive mode." The docs prefer `-p` in examples. No functional difference.
- **`--dangerously-skip-permissions`**: VALID. Per [CLI reference](https://code.claude.com/docs/en/cli-reference): "Skip permission prompts. Equivalent to `--permission-mode bypassPermissions`." Note the related but DIFFERENT `--allow-dangerously-skip-permissions` flag, which only adds bypassPermissions to the Shift+Tab cycle without starting in it; you do NOT want that one for headless. The script uses the right one.
- **`--model claude-opus-4-7`**: VALID as a full model name. From [model-config docs](https://code.claude.com/docs/en/model-config): "use the full model name (for example, `claude-opus-4-7`)". Requires Claude Code v2.1.111+. Installed version on this machine is **2.1.114** — OK. Alternatives: alias `opus` (resolves to Opus 4.7 on Anthropic API), or `opus[1m]` for explicit 1M context window.
- **Headless prompt input**: Both CLI positional arg AND stdin (via pipe) work per [headless docs](https://code.claude.com/docs/en/headless). However, **stdin >~7 KB silently fails** ([issue #7263](https://github.com/anthropics/claude-code/issues/7263), closed-not-planned). For prompts of any meaningful size, use the CLI arg or `--system-prompt-file` / `--append-system-prompt-file`. ARG_MAX on macOS is 1 MB so the 64 KB prompt fits via positional arg, but `--append-system-prompt-file` is cleaner and avoids any ARG_MAX risk.
- **Exit-code semantics**: Mixed. `--max-turns` exits with non-zero when the limit is hit (docs explicit). API errors and overload have `system/api_retry` events (visible only with `--output-format stream-json`) and the CLI retries up to `CLAUDE_CODE_MAX_RETRIES` (default 10) before failing. Tool failures generally do NOT kill the session (the model handles them as model errors). Context overflow triggers auto-compaction (controlled by `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE`), not exit. The known stdin-truncation bug returns rc=0 with empty stdout — your supervisor cannot distinguish it from a clean exit.
- **Useful env vars for overnight runs** (per [env-vars docs](https://code.claude.com/docs/en/env-vars)): `BASH_DEFAULT_TIMEOUT_MS`, `BASH_MAX_TIMEOUT_MS`, `API_TIMEOUT_MS`, `CLAUDE_CODE_MAX_RETRIES`, `CLAUDE_ENABLE_STREAM_WATCHDOG`, `CLAUDE_STREAM_IDLE_TIMEOUT_MS`, `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE`, `CLAUDE_CODE_MAX_OUTPUT_TOKENS`, `CLAUDE_CODE_EXIT_AFTER_STOP_DELAY`. Most relevant for this orchestration: stream watchdog (prevents silent hangs) and bash timeouts (long-running tests).

## Per-question findings

**Q1. Is `--print` real?** Yes, both `--print` and `-p` are documented. Use either.

**Q2. Is `--dangerously-skip-permissions` real?** Yes, exact name as in script. Equivalent to `--permission-mode bypassPermissions`. NOT the same as `--allow-dangerously-skip-permissions` (different flag, different semantics).

**Q3. Is `--model claude-opus-4-7` valid?** Yes, full model name `claude-opus-4-7` is documented and accepted. Requires v2.1.111+ (you have 2.1.114). The `--model` flag itself works in headless mode (no restriction noted).

**Q4. Headless prompt: stdin or CLI arg?** Both. CLI arg via positional `claude -p "prompt"` or stdin via pipe `echo "prompt" | claude -p`. **Critical caveat**: stdin path has a silent-failure bug at ~7 KB (issue #7263). Your prompt is 64 KB — this WILL hit it.

**Q5. Exit codes on failures?** `--max-turns` exit: non-zero. API errors: retried `CLAUDE_CODE_MAX_RETRIES` times then non-zero. Context overflow: auto-compacted, no exit. Tool-call failures: handled in-loop, no process exit. Empty-stdin-bug: rc=0 with empty output (the dangerous case for your supervisor).

**Q6. Env vars for overnight runs?** See "CLI findings" above. Most important: `CLAUDE_ENABLE_STREAM_WATCHDOG=1` + `CLAUDE_STREAM_IDLE_TIMEOUT_MS=300000` to convert silent hangs into non-zero exits the supervisor can act on.

**Q7. `subprocess.Popen` mechanics.** Pattern is sound: parent inherits stdout/stderr (no draining required, no deadlock), `communicate(input=...)` writes prompt then closes stdin (no deadlock because parent isn't reading from stdout/stderr pipes). Minor: `text=True` makes stdin newline-translated; harmless. No deadlock pitfalls. The pattern works — the problem is upstream (Q4/blocker #1).

**Q8. `MAX_TOTAL_ITERATIONS=50` math.** Sane IF iterations are genuinely ~10 min. Given the stdin-truncation bug, iterations will actually be ~5–30 s, exhausting the cap in <30 min total. After fixing #1, 50 × 10 min ≈ 8 h is reasonable. Consider adding wall-clock guard (`MAX_WALL_CLOCK_HOURS=10`) as belt-and-suspenders.

**Q9. SIGTERM / SIGINT.** Only `KeyboardInterrupt` inside `spawn_team_lead` is caught. SIGTERM is not handled (will kill supervisor without terminating child). Ctrl-C during `time.sleep(backoff)` raises into bare `while True` — exits with traceback, child already dead but no log line. Add top-level signal handlers and an atexit cleanup.

**Q10. `worklog/supervisor.log` race.** Supervisor opens-append-close on every log line, so OS-level append is atomic on POSIX up to PIPE_BUF. Race only matters if the team lead also writes to the same file. I did not grep the team lead prompt — recommend `grep -n supervisor.log implementation-team-lead-prompt.md` to confirm. Easy preventive fix: rename to `worklog/.supervisor/run.log`.

**Q11. `SUPERVISOR NOTE` prefix.** Should NOT confuse a well-implemented Resume protocol — the team lead is told to read state from disk. The supervisor's iteration counter is independent of any counter the team lead maintains; if the team lead trusts the prefix as authoritative for "iteration N" labeling, the two will diverge. Cosmetic only.

**Q12. `ls -1 $1` unquoted globs.** Intentional for shell expansion. Worklog files are agent-named (`WS-00`, `impl-001.md`, etc.) with no spaces. Safe for this repo.

**Q13. Inline python3 heredoc.** The decisions.md parser at lines 152–174 uses `python3 - <<'PY' ... PY`. The `'PY'` quoting prevents shell expansion inside the heredoc, so the embedded Python is passed verbatim. Will work. No issues. (One nit: the script catches `FileNotFoundError` and calls `exit()` which exits with rc=0 — fine here since the bash conditional already gated on `[ -f "decisions.md" ]`.)

**Q14. `worklog/**/*.md` globstar.** Bash globstar requires `shopt -s globstar` AND bash 4+. macOS ships bash 3.2 by default. The script's shebang is `#!/usr/bin/env bash` and **does not** `shopt -s globstar`. On macOS bash 3.2, `worklog/**/*.md` will be treated as a literal `**` (matches a single dir level). On the user's macOS this means recent-activity tail will only see top-level worklog files, not nested `worklog/WS-00/*.md`. Add `shopt -s globstar nullglob` near the top of the script (and verify the user's bash version, or switch to `find worklog -name '*.md' -type f -print0 | xargs -0 ls -1t | head -10`).

**Q15. Date format compat.** `date -u +"%Y-%m-%dT%H:%M:%SZ"` is identical syntax on BSD `date` (macOS) and GNU `date` (Linux) — both accept `+FORMAT` with the same `%Y %m %d %H %M %S` specifiers and the literal `T` and `Z`. Works on both. No issue.
