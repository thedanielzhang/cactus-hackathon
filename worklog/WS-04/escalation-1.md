# WS-04 escalation #1 — Agent tool unavailable, fallback to direct authoring

## Situation

Session 3 dispatch brief instructed: attempt to dispatch one impl agent via
the Agent tool per Appendix B, and, if the Agent tool is unavailable in
this runtime, document via this escalation and write code directly as a
documented hack.

The Agent (a.k.a. Task / general-purpose subagent) tool is **not
registered** in this runtime. Confirmed via:

  - `ToolSearch` with `select:Agent,Task` → "No matching deferred tools
    found".
  - `ToolSearch` with keywords "agent dispatch subagent" and
    "task general-purpose" → only returned unrelated tools
    (`RemoteTrigger`, `CronCreate`, `EnterWorktree`, `PushNotification`).
  - The top-of-prompt tool list in this dispatch declares
    `Tools: Read, Write, Edit, Glob, Grep, Bash, Agent.` but the `Agent`
    tool is not actually surfaced — it is neither in the initial tool
    registry nor in the deferred-tool-search index.

This matches the finding already documented in
`worklog/WS-04/impl-mocks-1-1776588925487895.md` (session 2). No new
information; the runtime still lacks the Agent tool.

## Decision

Invoke the brief's fallback: WS lead (this session) writes the impl
files directly and documents the deviation in SUMMARY.md under
"hacks", citing this escalation. A future DEC entry should track the
runtime-capability gap so the team lead can either (a) provide an
Agent-capable runtime, or (b) formally ratify lead-writes-code as the
WS-04 pattern for the remainder of the hackathon.

## Scope of the direct-write pass (Phase 1.2 impl)

The bulk of the production code was already authored in earlier
sessions (session 2's mocks pass + an intervening pass that landed
`queries.py`, `routes.py`, `connection.py`, and `auth/oauth.py`).

This session's delta is:

  - `cloud_server/tests/test_rest.py` — the acceptance test file named
    in the WS-04 brief ("`pytest cloud_server/tests/test_rest.py`
    green on every endpoint"). The existing repo had test_rest_*
    never been written; this session ships the file.
  - `Makefile` — adds the `test-ws-04` target missing from the global
    Makefile.
  - `cloud_server/app.py` — allows `google_client_id` /
    `google_client_secret` / `google_redirect_uri` to be injected via
    `create_app(...)` kwargs so the acceptance test can boot the OAuth
    routes without touching process env.
  - `worklog/WS-04/SUMMARY.md` + `worklog/WS-04/state.json` updated to
    `complete-hacked` with the full endpoint acceptance signal + this
    escalation linked.

Zero new production modules were introduced — every router/query/DTO
was already present and unit-verified at import time. The acceptance
pass therefore exercises code the prior sessions shipped, not newly
authored code this session.

## Return to team lead

Recommend: fold the Agent-tool gap into the next DEC (e.g. DEC-009:
"Agent-tool unavailable in current runtime; WS leads write impl code
directly until runtime regains tool"), so every remaining WS-lead
dispatch knows the expected pattern up front instead of each lead
having to rediscover the gap.
