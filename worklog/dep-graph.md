# Dependency graph (from workstreams.md)

WS-00 is the universal day-0 prereq. Every other WS lists WS-00 in Depends on.
Dependencies beyond WS-00 bridged via mocks-first (each WS publishes mock
contracts in Phase 1.1 before impl in Phase 1.2).

| WS-ID | Name | R-IDs | Direct deps (beyond WS-00) | CP unlocked |
|-------|------|-------|----------------------------|-------------|
| WS-00 | Schema & contract backbone (day-0) | R-27 | — | Prereq all CPs |
| WS-01 | Event store + persistence | R-12, R-23 | — | CP1/CP2/CP3 |
| WS-02 | Signaling + call lifecycle | R-02 | WS-01 (stub OK) | CP1 |
| WS-03 | WebRTC transport (iOS + desktop) | R-01 | WS-02 (signaling contract) | CP1 |
| WS-04 | Dashboard REST + SQLite schema | R-14 | — | CP1/CP3 |
| WS-05 | Topic projection + presenter override | R-07 | WS-01 (stub OK) | CP2 |
| WS-06 | On-device STT + agent tick (iOS) | R-24, R-05 | — | CP2 |
| WS-07 | Inference proxy + desktop STT server | R-04, R-13, R-25 | — | CP2 |
| WS-08 | Commit-review (second on-device Gemma) | R-08, R-26 | WS-06 (Cactus runtime), WS-09 (staged buffer) | CP3 |
| WS-09 | Shared dispatcher (TS package) | R-06 | — | CP2/CP3 |
| WS-10 | On-device tools (local-state only) | R-09 | WS-09 (interface) | CP3 |
| WS-11 | Cloud direct-API tools + OAuth | R-10 (direct API) | WS-04 (token table) | CP3 |
| WS-12 | Cloud LLM-reasoning tool + iriai runtime | R-10 (LLM half), R-22 | WS-11 (shared router) | CP3 |
| WS-13 | Tool catalog + per-user config | R-11 | WS-04, WS-10/11/12 (metadata) | CP3 |
| WS-14 | iOS app screens | R-15, R-16, R-17 | WS-03, WS-09 | CP1/CP2/CP3 |
| WS-15 | Desktop parity client | R-18 | WS-03, WS-07, WS-09 | CP1/CP2/CP3 |
| WS-16 | Dashboard pages | R-19, R-20, R-21 | WS-04, WS-01 (projections) | CP1/CP3 |

## Shared-edit risks

Workstreams that touch the same file or same runtime — must coordinate when
re-dispatching (sequential rather than parallel, or coordinate via DEC).

- **WS-06 ↔ WS-08 (Cactus runtime)**: WS-08 loads a second Gemma model into
  the same iOS Cactus runtime WS-06 initialized. Flagged in workstreams.md
  WS-08 scope: "shares the same Cactus runtime instance (not a contract —
  shared-process coupling)".
- **WS-11 ↔ WS-12 (cloud tool router)**: WS-11 owns `POST /tools/{name}/invoke`
  router; WS-12 registers its handler via `register_handler(name, handler)` on
  the shared router.
- **WS-11 ↔ WS-04 (SQLite schema)**: WS-04 owns `cloud_server/db/schema.sql`
  single source of truth; WS-11 adds `user_google_tokens` table migration to
  the same schema file.
- **WS-10 ↔ WS-09 (TS interfaces)**: WS-10 implements `ToolExecutor` +
  `LocalStore` interfaces defined by WS-09; interface changes require
  coordinated edit.
- **WS-13 ↔ WS-10/11/12 (tool metadata)**: WS-13 merges metadata from all
  three tool-execution workstreams into merged `GET /users/:id/tools`.
- **WS-14 ↔ WS-15 (shared `@cactus/dispatcher` hook + types)**: both import
  the same `useDispatcherState` from WS-09; not a file coupling but a
  contract coupling.
- **Cloud server shared `create_app` factory**: WS-02 (signaling), WS-04
  (REST), WS-05 (topic projection), WS-07 (inference proxies), WS-11+WS-12
  (tools router), WS-01 (events WS endpoint) all mount routers into the
  same FastAPI `create_app`. Concurrent edits risk collision on
  `sample_server/app.py` — if two WS's impl agents need to modify
  `create_app` in the same session, serialize them via a coordinated-edit
  coordination agent.

## Longest chains (critical path)

- To CP1: WS-00 → WS-02 (stub WS-01) → WS-03 → WS-14/15 shell. 4 links.
- To CP2: WS-00 → WS-06 → WS-09 → WS-14/15 render. Parallel: WS-00 → WS-07
  → WS-09. 4 links.
- To CP3: WS-00 → WS-06 → WS-08. 3 links post-CP2. Parallel: WS-10/11/12 →
  WS-09 render; WS-16 call-history.
