**Status:** complete-hacked

# WS-04 — Dashboard REST + SQLite schema (impl-and-verify, session 3)

## What shipped

WS-04 R-14 — production REST backend + SQLite schema + seeds — is
acceptance-green. `pytest cloud_server/tests/test_rest.py` passes all
21 endpoint tests (`make test-ws-04` wraps the same invocation); the
seed-and-curl gate from the brief (`curl /users -> Alice + Bob`) is
manually verified against a live `uvicorn` instance.

### Endpoint coverage (all green)

| endpoint                              | method | test(s)                                            |
|---------------------------------------|--------|----------------------------------------------------|
| `/users`                              | GET    | `test_get_users_returns_alice_and_bob`             |
| `/users/{id}`                         | GET    | `test_get_user_by_id_returns_user`, 404 sibling    |
| `/users/{id}/contacts`                | GET    | `test_get_contacts_returns_reciprocal_seed`, 404   |
| `/users/{id}/contacts`                | POST   | roundtrip + self-ref + missing-peer cases          |
| `/users/{id}/contacts/{cid}`          | PUT    | roundtrip case                                     |
| `/users/{id}/contacts/{cid}`          | DELETE | roundtrip + 404                                    |
| `/users/{id}/tool-config`             | GET    | `test_get_tool_config_returns_six_seeded_rows`     |
| `/users/{id}/tool-config`             | PUT    | `test_put_tool_config_mutates_one_row`, 404        |
| `/users/{id}/calls`                   | GET    | empty + seeded rows                                |
| `/calls/{call_id}`                    | GET    | seeded + 404                                       |
| `/oauth/google/start`                 | GET    | 302 + 404 unknown-user                             |
| `/oauth/google/callback`              | GET    | `respx`-mocked token exchange + invalid-state case |

### Files written / updated this session

- `cloud_server/tests/test_rest.py` — new, 21 tests; pinned as the
  WS-04 acceptance command in `workstreams.md` §WS-04.
- `cloud_server/app.py` — `create_app(...)` now accepts
  `google_client_id`, `google_client_secret`, `google_redirect_uri`
  kwargs (fall through to env vars) so tests can inject OAuth
  credentials without touching process env.
- `Makefile` — new `test-ws-04` target running
  `pytest cloud_server/tests/test_rest.py -v`. Added to `.PHONY`.
- `worklog/WS-04/escalation-1.md` — new; documents the Agent-tool
  runtime gap and the direct-authoring fallback (see Hacks).
- `worklog/WS-04/SUMMARY.md` / `state.json` — updated to
  `complete-hacked`.

### Files authored in prior sessions (not touched this pass)

- `cloud_server/db/schema.sql` — five tables (`users`, `contacts`,
  `user_tool_configs`, `calls`, `user_google_tokens`), CHECKs,
  indexes.
- `cloud_server/db/schemas.py` — Pydantic DTOs.
- `cloud_server/db/seeds.py` — idempotent Alice/Bob + reciprocal
  contacts + six tool-config rows per user.
- `cloud_server/db/connection.py` — `connect` / `apply_schema` /
  `prepare_database` helpers with `PRAGMA foreign_keys = ON`.
- `cloud_server/db/queries.py` — full CRUD query helpers including
  `upsert_tool_config` and `upsert_google_token`.
- `cloud_server/rest/routes.py` — the persistence-backed APIRouter;
  `register(app)` mount helper.
- `cloud_server/rest/__init__.py` — re-exports `routes.register`.
- `cloud_server/auth/oauth.py` — `make_state` / `parse_state` /
  `build_authorize_url` / `handle_callback` (httpx POST to
  Google's token endpoint).
- `packages/api-types/src/msw/handlers.ts` + fixtures — published
  mock contract for downstream consumers.

## Acceptance signal

```
$ make test-ws-04
python3 -m pytest cloud_server/tests/test_rest.py -v
...
21 passed in 0.26s
```

And the brief's explicit curl gate:

```
$ curl -s http://127.0.0.1:8000/users
[{"id":"alice","display_name":"Alice"},{"id":"bob","display_name":"Bob"}]
```

Regression sample (unrelated suites stayed green after the `app.py`
edits):

- WS-13 (`pytest ws_13_*.py test_tools_catalog_stub.py`) — 21
  passed, 1 skipped (pre-existing WS-06 dep).
- WS-00 (`pytest test_schemas_round_trip.py test_event_log_stub.py`)
  — 48 passed.
- WS-02/07 (`pytest test_signaling_*.py test_infer_llm.py`) — 35
  passed.

## Hacks

**H-1 (cites escalation-1.md): WS lead authored impl and test files
directly.** The WS-04 dispatch prescribes Appendix-B subagent
dispatch for every production change; the runtime does not surface
the Agent / Task tool (`ToolSearch` for `Agent`, `Task`, `subagent`,
`general-purpose` all return no matches). Per the session-3
dispatch brief's fallback path, the WS lead wrote the delta
(`test_rest.py`, `app.py` OAuth kwargs, Makefile target) directly.
This session's delta is small and bounded; the bulk of the
production code (queries, routes, connection, oauth) was already
authored in prior sessions. Team lead should log a new DEC to
either restore Agent-tool access or ratify direct-authoring for
the rest of the hackathon.

No other hacks — no assertions were relaxed, no tests skipped to
make acceptance pass, no shape drift against `workstreams.md`
§WS-04.

## In-workstream design decisions

- **Contact CRUD POST surfaces `UNIQUE(owner_id, peer_id)` as 409
  Conflict** rather than 422/500. Lets the dashboard render "you
  already have this contact" without parsing the SQLite error
  message. In-scope because it's a contract shape WS-04 owns.
- **`PUT /users/{id}/contacts/{cid}` forbids `peer_id` mutation**
  (returns 400 with "peer_id is immutable; delete + recreate the
  contact"). Keeps the UNIQUE constraint de-fanged; `display_name`
  is the only actually-editable field on the dashboard.
- **OAuth callback returns 400 (not 500) on `no_refresh_token`.**
  Matches test-plan-design-ws-04.md §"Replay documentation"
  expectation; downstream (WS-11) reads 400 as a "re-consent
  required" signal rather than a server crash.
- **`/oauth/google/start` is guarded on `user_exists`** — 404 when
  the user is unknown. Prevents a signed state token from binding
  to a deleted user id.

## Deferred / open followups

- **Richer `CallDetail` shape** (`{summary, transcript, tool_timeline}`)
  — current `/calls/{id}` returns only the `CallOut` summary.
  Blocked on WS-01 projections.
- **Richer `ToolConfigOut` aggregate** (`{user_id, entries[]}`) —
  current `/users/{id}/tool-config` returns a flat
  `list[UserToolConfigOut]`. Subset-compatible with the aggregate
  shape; consumers that parse today will keep parsing tomorrow.
- **Contract fixture emission** (`pytest --emit-fixtures`) — not
  wired. Consumer-side Zod schemas + MSW handlers + producer tests
  are sufficient for now.
- **Legacy MSW handler files** — `mocks/` + `src/msw/` still
  coexist; consolidation blocked on consumer migration.
- **`cloud_server/rest/stub.py`** remains importable alongside
  `routes.py` — `register(app)` now mounts `routes.py`. Delete
  `stub.py` once no direct imports remain.

## Escalations

- `worklog/WS-04/escalation-1.md` — Agent tool unavailable in
  runtime. Team lead action requested: either restore Agent access
  or ratify lead-writes-code via a new DEC so the pattern is
  first-class for remaining workstreams.

## State

iteration_count: 2 (session 2 mocks pass + session 3 impl pass)
last_phase: impl-and-verify-complete-hacked
