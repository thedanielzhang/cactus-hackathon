# Test plan — Workstream WS-04 Dashboard REST + SQLite schema

## Workstream summary

**R-IDs covered:** R-14 (dashboard REST CRUD + SQLite) plus the per-user OAuth-plumbing endpoints (`/oauth/google/start`, `/oauth/google/callback`) that WS-11 depends on.

**Scope boundary:**
- Owns the single-source-of-truth SQLite schema at `cloud_server/db/schema.sql` (tables: `users`, `contacts`, `user_tool_configs`, `calls`, `user_google_tokens`).
- Owns and serves every REST endpoint listed in `workstreams.md:216` for the dashboard backend:
  - `GET /users` → `list[UserOut]`
  - `GET /users/{id}` → `UserOut`
  - `GET/POST/PUT/DELETE /users/{id}/contacts`
  - `GET /users/{id}/tool-config` / `PUT /users/{id}/tool-config` (raw config, not the merged view — that's WS-13)
  - `GET /users/{id}/calls`
  - `GET /calls/{id}` — delegates to WS-01 projections (`cloud_server.events.projections.build_call_summary` / `build_transcript` / `build_tool_timeline`).
  - `GET /oauth/google/start?user_id=` + `GET /oauth/google/callback`
- Seeds `users.db` with Alice + Bob rows plus the six tool-metadata rows (the *rows* — the live catalog join lives in WS-13).

**Upstream dependencies under test:**
- WS-00 pins the Zod / Pydantic twins for `UserOut`, `ContactOut`, `ToolConfigOut`, `CallSummary`, `CallDetail`. Any shape drift in WS-00 must fail WS-04 tests loudly (regression section below).
- WS-01 supplies the event log. For `GET /calls/{id}` integration tests, the real `PersistentEventLog` + projections are exercised (no stub); for the rest, a `:memory:` SQLite + empty event log is enough.

**Downstream consumers (why contract tests matter):** WS-11 (reads `user_google_tokens`), WS-13 (reads `user_tool_configs` + merges registry), WS-14 iOS contacts screen, WS-15 desktop contacts screen, WS-16 all three dashboard pages. Each of these develops against the MSW mock handlers WS-04 publishes — if the REST shape changes, MSW fixtures must change in lockstep, and the consumer parser contract tests below are the enforcement mechanism.

**Autonomy stance:** Every test in this plan runs to completion without any human in the loop. The only two places a human-in-the-loop is conceivable are (a) the Google OAuth consent redirect and (b) the service-account-protected Sheet write — both are excluded from WS-04 and mocked end-to-end here (see Autonomy notes).

---

## Unit tests

**Location:** `cloud_server/tests/unit/` (Python) and `packages/api-types/src/__tests__/` (TypeScript).

**Runtime:** pure `pytest` + `pytest-asyncio`, `:memory:` SQLite (`sqlite3.connect(":memory:")`), no network, no file system beyond `tempfile.TemporaryDirectory` for the few seed tests that need a file-backed DB to exercise `PRAGMA foreign_keys = ON`.

### U-1. Pydantic model validation (`test_models.py`)

Targets `cloud_server/api/models.py` — the Pydantic response/request models that WS-00 and WS-04 co-own:

- `UserOut(id: str, display_name: str)` — reject empty `id`, reject `display_name` longer than 80 chars.
- `ContactIn(display_name: str, peer_id: str)` — reject self-reference (`peer_id == owner_id` enforced at the router level but the model has a `peer_id` format check: alphanumeric + `-_`).
- `ContactOut(id: str, owner_id: str, peer_id: str, display_name: str)` — round-trips through `.model_dump()` / `.model_validate()` byte-identical.
- `ToolConfigEntry(tool_name: str, enabled: bool, trigger_override: str | None)` — `trigger_override` of empty string normalises to `None` via a `@field_validator`.
- `ToolConfigOut(user_id: str, entries: list[ToolConfigEntry])` — `entries` sorted by `tool_name` for determinism.
- `CallSummary(id, caller_id, callee_id, started_at: datetime, ended_at: datetime | None, status: Literal["ringing","connected","ended","failed"])` — rejects `ended_at < started_at`.
- `CallDetail` — asserts it nests the WS-01 projection types (`TranscriptPart`, `ToolTimelineEntry`) by field-name equality; an `isinstance`-of-`UtterancePayload` round-trip through the serialiser confirms WS-00 payload types are imported, not duplicated.

For every model, the test file invokes `Model.model_json_schema()` and snapshot-compares to `cloud_server/tests/snapshots/models.json`. **The snapshot is checked in; WS-00 changes that alter any schema fail this test by design** (see regression hooks).

### U-2. SQL query builders (`test_queries.py`)

Targets `cloud_server/db/queries.py` — the thin query-builder module that the router calls. Each builder is a pure function returning `(sql: str, params: tuple)`:

- `select_users()` → `"SELECT id, display_name FROM users ORDER BY id", ()`.
- `select_user(user_id)` — parameterised, no string interpolation of `user_id` (regex-assert `?` count == 1).
- `select_contacts(owner_id)` / `insert_contact(...)` / `update_contact(...)` / `delete_contact(...)`.
- `select_tool_config(user_id)` / `upsert_tool_config(user_id, entries)` — produces a single `INSERT ... ON CONFLICT(user_id, tool_name) DO UPDATE` per entry.
- `select_calls_for_user(user_id)` — joins `calls` on `caller_id = ? OR callee_id = ?`, `ORDER BY started_at DESC`.

Each builder runs end-to-end against `sqlite3.connect(":memory:")` with `schema.sql` applied, exercising real SQLite parse + execute (catches SQL syntax errors without needing the router).

### U-3. Seed logic (`test_seeds.py`)

Targets `cloud_server/db/seeds.py:seed_demo_data(conn)`:

- Seeded twice on the same connection: idempotent (no duplicate Alice/Bob rows, counts unchanged).
- Tool-metadata seed emits exactly six rows matching the six tool names from WS-10/11/12 (hardcoded list in `seeds.py` — the test asserts the set, not the order).
- Alice + Bob have opposite-direction `contacts` rows created (Alice → Bob, Bob → Alice) so CP1 demo is symmetric out of the box.

### U-4. OAuth state-param helpers (`test_oauth_state.py`)

Pure-function tests for the CSRF-style state parameter used by `/oauth/google/start` → `/oauth/google/callback`:

- `make_state(user_id: str) -> str` — 32 chars base64url, deterministic given seeded `secrets` (monkeypatch `secrets.token_urlsafe`).
- `parse_state(state: str) -> StateRecord` — rejects expired (`issued_at` older than 10 min), rejects unknown signature, returns `user_id` on success.
- Roundtrip: `parse_state(make_state("alice"))` → `{"user_id": "alice"}`.

No Google APIs touched. This unit-tests the *shape* of the state handoff; integration with real `google-auth-oauthlib` lives under Autonomy notes / contract tests.

---

## Contract tests

Every REST endpoint gets a **producer** test (Python) and a **consumer** test (TypeScript). Producer asserts FastAPI returns the exact shape declared in `cloud_server/api/models.py`. Consumer re-fetches the same response bytes and parses via the Zod schemas in `@cactus/api-types` — if either side of the contract drifts, both halves fail.

**Producer file:** `cloud_server/tests/contract/test_rest_contract.py` — uses `fastapi.testclient.TestClient(create_app(db_url=":memory:"))`. Each test ends with `ResponseModel.model_validate(resp.json())` (redundant with FastAPI's `response_model=` but catches dict-returning handlers).

**Consumer file:** `packages/api-types/src/__tests__/contract.test.ts` — uses `vitest` + stored JSON fixtures at `packages/api-types/fixtures/rest/*.json`. Python producer writes these fixtures on CI via a `pytest --emit-fixtures` flag; TS consumer parses them through the Zod schema. The parse is `.parse()` not `.safeParse()` so an added/removed/renamed field throws.

### C-1. `GET /users` (producer + consumer)

- **Producer:** seed Alice + Bob; assert `resp.status_code == 200`, `resp.json()` is a JSON array of length 2, each element `UserOut.model_validate` clean. Response model source: `cloud_server/api/models.py:UserOut` (pinned to the WS-00 `UserOut` Zod export via the regression snapshot — see U-1).
- **Consumer:** `UserOutListSchema.parse(fixture)` — `UserOutListSchema = z.array(UserOutSchema)` from `packages/api-types/src/users.ts` (WS-00 deliverable). Asserts Alice + Bob, asserts no extra fields (`z.object({...}).strict()`).

### C-2. `GET /users/{id}` (producer + consumer)

- **Producer:** seed Alice; `GET /users/alice` → 200 + `UserOut`; `GET /users/unknown` → 404 with body `{"detail": "user not found"}`.
- **Consumer:** parses both a success fixture and a 404 fixture via `z.discriminatedUnion` on HTTP status.

### C-3. `GET /users/{id}/contacts` (producer + consumer)

- **Producer:** seed Alice with two contacts (Bob, Charlie); `GET /users/alice/contacts` → 200 + `list[ContactOut]` length 2. Source: `cloud_server/api/models.py:ContactOut`.
- **Consumer:** `z.array(ContactOutSchema).parse(fixture)`.

### C-4. `POST /users/{id}/contacts` (producer + consumer)

- **Producer:** `POST /users/alice/contacts` body `{"display_name":"Dave","peer_id":"dave"}` → 201 + full `ContactOut` with server-generated `id`. `POST` with missing `peer_id` → 422 with FastAPI validation error shape.
- **Consumer:** request-body Zod (`ContactInSchema`) parses `{display_name, peer_id}`; response Zod parses 201 body.

### C-5. `PUT /users/{id}/contacts/{contact_id}` (producer + consumer)

- **Producer:** seed a contact, PUT new display_name → 200 + updated `ContactOut`. 404 if contact_id mismatches owner.
- **Consumer:** parses updated body through `ContactOutSchema`.

### C-6. `DELETE /users/{id}/contacts/{contact_id}` (producer + consumer)

- **Producer:** DELETE → 204 no body. Subsequent GET returns the remaining contacts minus the deleted one. Deleting unknown → 404.
- **Consumer:** 204 handling — Zod schema is `z.undefined()`.

### C-7. `GET /users/{id}/tool-config` (producer + consumer)

- **Producer:** seed two tool-config rows for Alice; GET → 200 + `ToolConfigOut` with `entries` sorted by `tool_name`. Source: `cloud_server/api/models.py:ToolConfigOut` (and WS-00 twin `ToolConfigOutSchema`).
- **Consumer:** `ToolConfigOutSchema.parse(fixture)` — field order of `entries` asserted via a separate test because Zod doesn't enforce order. **Note:** this is the *raw config* endpoint; the merged `GET /users/:id/tools` (catalog + overrides joined) is WS-13's and has its own contract test in that workstream's plan.

### C-8. `PUT /users/{id}/tool-config` (producer + consumer)

- **Producer:** PUT `{entries: [{tool_name: "log_purchase_to_sheet", enabled: false, trigger_override: "log to sheet"}]}` → 200 + echo of the persisted shape. Malformed body → 422.
- **Consumer:** request-body + response Zod both parse the same fixture.

### C-9. `GET /users/{id}/calls` (producer + consumer)

- **Producer:** seed two `calls` rows for Alice as caller; seed one where Alice is callee; GET → 200 + three `CallSummary` items, ordered by `started_at DESC`. Source: `cloud_server/api/models.py:CallSummary`.
- **Consumer:** `z.array(CallSummarySchema).parse(fixture)`.

### C-10. `GET /calls/{id}` (producer + consumer)

- **Producer:** seed a call; append a handful of WS-01 events (via `PersistentEventLog.append` — real, not mocked, since WS-01's module is an in-process import); GET → 200 + `CallDetail{summary: CallSummary, transcript: list[TranscriptPart], tool_timeline: list[ToolTimelineEntry]}`. Source: `cloud_server/api/models.py:CallDetail`; transcript/tool-timeline shapes come from WS-00 payload types + WS-01 projection outputs.
- **Consumer:** `CallDetailSchema.parse(fixture)`. This is the only endpoint whose consumer parse exercises the WS-00 event-payload Zod modules indirectly (via `CallDetailSchema`'s nested refs).

### C-11. `GET /oauth/google/start` + `GET /oauth/google/callback` (producer + consumer)

- **Producer (start):** `GET /oauth/google/start?user_id=alice` → 302 Location starting with `https://accounts.google.com/o/oauth2/v2/auth?` and including `state=...`, `client_id=...`, `scope=https://www.googleapis.com/auth/tasks+https://www.googleapis.com/auth/calendar.events`, `access_type=offline`, `prompt=consent`. Google endpoint URL NOT hit (asserted via the `responses` library — see Autonomy notes); this test just verifies the server's redirect URL builder (`cloud_server/auth/oauth.py:build_authorize_url`).
- **Producer (callback):** With `responses` activated to mock `https://oauth2.googleapis.com/token` (POST) returning `{"access_token":"a","refresh_token":"r","expires_in":3600,"scope":"...","token_type":"Bearer"}`, `GET /oauth/google/callback?state=<valid_state>&code=fake_code` → 200 + `{"ok": true, "user_id": "alice"}`. Row in `user_google_tokens` with `refresh_token == "r"`. Replay: the test calls `responses.calls[0]` and asserts POST body contained `code=fake_code`.
- **Consumer:** redirect URL is parsed via a small TS helper (`packages/api-types/src/oauth.ts:parseAuthorizeUrl`) and asserted for required query params. Callback success shape parses via `OAuthCallbackOkSchema`.

### C-12. Error-shape contract (producer + consumer)

One single cross-endpoint producer test asserts `HTTPException` body shape is always `{"detail": string}` (FastAPI default) and a consumer test parses that shape from 3 sample error fixtures. Keeps WS-14/15/16 error-handling predictable.

---

## Mock contract

WS-04 publishes MSW handlers at `packages/api-types/msw/rest.ts` for every endpoint above. The handlers return the exact same fixtures the consumer contract tests parse (`packages/api-types/fixtures/rest/*.json`), so a consumer that passes the contract test is guaranteed to work against the MSW mock.

**Concrete file tree:**

```
packages/api-types/
  fixtures/
    rest/
      users.list.json              # Alice + Bob
      users.alice.json             # single user
      users.unknown.404.json       # {"detail":"user not found"}
      users.alice.contacts.json    # [Bob, Charlie]
      users.alice.contacts.dave.201.json
      users.alice.tool-config.json # seeded six entries
      users.alice.calls.json       # three CallSummary
      calls.call_123.json          # CallDetail with 4 utterances + 2 tool events
      oauth.start.302.json         # {"location":"https://accounts.google.com/..."}
      oauth.callback.ok.json       # {"ok":true,"user_id":"alice"}
  msw/
    rest.ts                        # handlers export
    index.ts                       # re-exports handlers + setupServer helper
  src/
    users.ts                       # Zod: UserOut, ContactIn, ContactOut
    tool-config.ts                 # Zod: ToolConfigEntry, ToolConfigOut
    calls.ts                       # Zod: CallSummary, CallDetail
    oauth.ts                       # Zod: OAuthCallbackOk
```

**Example `users.list.json`:**

```json
[
  {"id": "alice", "display_name": "Alice"},
  {"id": "bob",   "display_name": "Bob"}
]
```

**Example `users.alice.contacts.json`:**

```json
[
  {"id": "c_01", "owner_id": "alice", "peer_id": "bob",     "display_name": "Bob"},
  {"id": "c_02", "owner_id": "alice", "peer_id": "charlie", "display_name": "Charlie"}
]
```

**Example `users.alice.tool-config.json`:**

```json
{
  "user_id": "alice",
  "entries": [
    {"tool_name": "add_to_google_tasks",         "enabled": true,  "trigger_override": null},
    {"tool_name": "check_local_inventory",       "enabled": true,  "trigger_override": null},
    {"tool_name": "create_google_calendar_event","enabled": true,  "trigger_override": null},
    {"tool_name": "debug_oncall_issue",          "enabled": false, "trigger_override": null},
    {"tool_name": "log_purchase_to_sheet",       "enabled": true,  "trigger_override": "when the user confirms a purchase"},
    {"tool_name": "update_local_todo",           "enabled": true,  "trigger_override": null}
  ]
}
```

**Example `calls.call_123.json` (abbreviated):**

```json
{
  "summary": {
    "id": "call_123",
    "caller_id": "alice",
    "callee_id": "bob",
    "started_at": "2026-04-19T12:00:00Z",
    "ended_at": "2026-04-19T12:03:00Z",
    "status": "ended"
  },
  "transcript": [
    {"speaker":"self","text":"Hey, I need salmon for tomorrow.","ts_started":"2026-04-19T12:00:02Z","ts_ended":"2026-04-19T12:00:04Z"},
    {"speaker":"peer","text":"How much?","ts_started":"2026-04-19T12:00:05Z","ts_ended":"2026-04-19T12:00:06Z"}
  ],
  "tool_timeline": [
    {"kind":"tool_staged","staging_id":"abc123def456","tool":"check_local_inventory","args":{"item":"salmon"},"rationale":"user asked","ts":"2026-04-19T12:00:07Z"},
    {"kind":"tool_committed","staging_id":"abc123def456","tool":"check_local_inventory","args":{"item":"salmon"},"ts":"2026-04-19T12:00:30Z"}
  ]
}
```

**MSW handler shape (rest.ts):**

```ts
import { http, HttpResponse } from "msw";
import usersList from "../fixtures/rest/users.list.json";
import aliceContacts from "../fixtures/rest/users.alice.contacts.json";
// ...

export const restHandlers = [
  http.get("*/users", () => HttpResponse.json(usersList)),
  http.get("*/users/alice", () => HttpResponse.json(usersList[0])),
  http.get("*/users/alice/contacts", () => HttpResponse.json(aliceContacts)),
  http.post("*/users/alice/contacts", async ({ request }) => {
    const body = await request.json();
    return HttpResponse.json(
      { id: "c_new", owner_id: "alice", ...body },
      { status: 201 }
    );
  }),
  http.get("*/users/alice/tool-config", () => HttpResponse.json(aliceToolConfig)),
  http.put("*/users/alice/tool-config", async ({ request }) => HttpResponse.json(await request.json())),
  http.get("*/users/alice/calls", () => HttpResponse.json(aliceCalls)),
  http.get("*/calls/:id", ({ params }) => HttpResponse.json(callsById[params.id as string] ?? null)),
  http.get("*/oauth/google/start", () =>
    HttpResponse.redirect("https://accounts.google.com/o/oauth2/v2/auth?state=fake&client_id=X&scope=...", 302)
  ),
  http.get("*/oauth/google/callback", () => HttpResponse.json({ ok: true, user_id: "alice" })),
];
```

**Consumer usage:**

- WS-14 (iOS): jest setup imports `setupServer(...restHandlers)` from `@cactus/api-types/msw`. Contacts-screen tests assert Alice's list renders Bob + Charlie.
- WS-15 (desktop): same — vitest `setupFiles` wire the same handlers.
- WS-16 (dashboard): storybook `msw-storybook-addon` loader + decorator uses `restHandlers` so every story renders without a backend.

**Fixture promotion rule:** every fixture under `packages/api-types/fixtures/rest/*.json` is a subset of what the producer tests emit. If WS-04 changes a handler, the producer test's new fixture output overwrites the JSON file via `pytest --emit-fixtures`, MSW handlers pick up the new JSON on next build, and consumer contract tests fail loudly if the shape is incompatible with the old Zod schema — forcing a coordinated update.

---

## Integration tests

**Location:** `cloud_server/tests/integration/test_rest_ws01.py`.

**What's real:** WS-04 REST code, WS-01 `PersistentEventLog`, WS-01 projections (`build_call_summary`, `build_transcript`, `build_tool_timeline`), SQLite (file-backed in a `tempfile.TemporaryDirectory`).

**What's mocked:** nothing. This is the end-to-end read path from event append to REST response.

### I-1. `GET /calls/{id}` rebuilds projection output matching REST response

1. Create `users.db` + WS-04 schema + WS-01 schema in one temp dir. Seed Alice, Bob, and a `calls` row `call_xyz`.
2. Append 4 `UtterancePayload` envelopes + 1 `ToolStagedPayload` + 1 `ToolCommittedPayload` + 1 `ToolResultPayload` via `PersistentEventLog.append` (real async write to SQLite).
3. `client.get("/calls/call_xyz")` → 200. Assert:
   - `body["summary"]` equals what `build_call_summary(call_id)` returns when called directly on the same conn.
   - `body["transcript"]` is byte-identical to `build_transcript(call_id)` — tested via `assert body["transcript"] == [t.model_dump(mode="json") for t in build_transcript(call_id)]`.
   - `body["tool_timeline"]` same contract, and every `tool_staged` entry's `staging_id` has a matching `tool_committed` entry (projection correctness asserted through the REST shape).
4. `pytest.mark.asyncio` scope because WS-01's append is async.

### I-2. Projection restart round-trip

1. Repeat I-1's setup. Hit `GET /calls/call_xyz`; snapshot body.
2. `app.shutdown()`; re-open the SQLite file in a new `create_app` instance.
3. Hit `GET /calls/call_xyz` again. Assert snapshot equality. Exercises WS-23's on-disk persistence through the REST seam.

### I-3. OAuth token write → subsequent WS-11 read contract

1. Mock Google token endpoint with `responses` (see Autonomy). Drive the callback: `client.get("/oauth/google/callback?state=<valid>&code=fake")`.
2. Assert row in `user_google_tokens` with the refresh token "r".
3. Call `cloud_server.tools.direct.oauth.get_credentials_for(user_id="alice")` — the helper WS-11 imports. Assert it reads the row WS-04 wrote and returns a `google.oauth2.credentials.Credentials` instance. This test lives in WS-04 (producer side of the internal module contract) and is mirrored by WS-11 in its own integration suite (consumer side).

**No WS-13 / WS-14 / WS-15 / WS-16 code is imported here.** Their integration with WS-04 is covered by MSW-backed tests inside those workstreams' own suites.

---

## Acceptance test

**Single command, autonomous, run on CI and on demo box:**

```bash
pytest cloud_server/tests/test_rest.py -v
```

`test_rest.py` is a smoke-level orchestrator that:

1. Creates a fresh `:memory:` SQLite, runs `schema.sql`, runs `seeds.py:seed_demo_data`.
2. Boots `create_app()` via `TestClient`.
3. Asserts `GET /users` returns Alice + Bob (byte-checked against `packages/api-types/fixtures/rest/users.list.json`).
4. Asserts `GET /users/alice/contacts` returns Bob (seed direction: Alice→Bob, Bob→Alice).
5. Asserts `POST /users/alice/contacts` creates Dave, then `GET` shows him, then `DELETE` removes him.
6. Asserts `PUT /users/alice/tool-config` mutates `log_purchase_to_sheet.enabled = false`, subsequent `GET` reflects it.
7. Asserts `GET /users/alice/calls` returns `[]` initially (no calls seeded), then after a synthetic `call_started`/`call_ended` append to WS-01, returns a single `CallSummary`.
8. Asserts `GET /oauth/google/start?user_id=alice` returns a 302 to `accounts.google.com/o/oauth2/v2/auth` with the state param round-trippable via `parse_state`.
9. With `responses` activated, drives the callback and asserts the `user_google_tokens` row.

The same file is the CP1 merge gate referenced in `workstreams.md:70` and the "Acceptance signal" at `workstreams.md:220`. Runs in under 5 seconds on a laptop.

**Seed verification via curl (manual spot-check, but still scripted):**

```bash
uvicorn cloud_server.app:create_app --factory --port 8000 &
SERVER_PID=$!
curl -s localhost:8000/users | jq '[.[].display_name]' # → ["Alice","Bob"]
kill $SERVER_PID
```

Wrapped into `scripts/smoke-rest.sh`; not required for CI but run as part of the demo dry-run.

---

## Regression hooks

Three independent hook mechanisms keep WS-04's tests firing when upstream or downstream shapes drift.

### RH-1. WS-00 schema drift → WS-04 tests fail loudly

**Mechanism:** every Pydantic model in `cloud_server/api/models.py` that maps to a WS-00 schema type imports that type directly from the shared `cloud_server.events.schemas` module (not re-declared inline). The U-1 snapshot-compare (`cloud_server/tests/snapshots/models.json`) is CI-gated: any shape change in `UserOut`, `ContactOut`, `ToolConfigEntry`, `CallSummary`, or the WS-00-owned payload types re-generates a diff that pytest rejects unless the dev passes `--snapshot-update`. The snapshot update is its own PR review step.

**TypeScript mirror:** `packages/api-types/src/__tests__/schema-snapshot.test.ts` runs `zodToJsonSchema(UserOutSchema)` and compares against `packages/api-types/snapshots/rest-schemas.json`. Fails on any shape delta. When WS-00 renames `display_name` → `displayName`, both halves fail the same minute.

**CI grep:** `scripts/no-inline-rest-shapes.sh` (analogous to WS-00's `no-inline-events.sh`) — greps for hand-rolled dict literals resembling REST response shapes outside `cloud_server/api/models.py`. Fails on match.

### RH-2. WS-04 SQLite column drift → downstream consumer contract tests fail

**Mechanism:** `cloud_server/db/schema.sql` is the canonical schema. A tiny test `cloud_server/tests/unit/test_schema_snapshot.py` hashes the schema file and compares against `cloud_server/tests/snapshots/schema.sha256`. Any column rename / type change / constraint change requires updating the snapshot — which forces the dev to eyeball whether WS-11 (`user_google_tokens` columns), WS-13 (`user_tool_configs` columns), or WS-16 (`calls` columns) need updates.

**Consumer-side gate:** WS-11's contract test `cloud_server/tests/contract/test_ws04_tokens_table.py` and WS-13's `test_ws04_tool_config_table.py` each import `schema.sql` and assert the specific columns they read (`refresh_token`, `scopes`, `user_id`, `tool_name`, `enabled`, `trigger_override`) still exist with expected types via `PRAGMA table_info(...)`. These tests live in the downstream workstreams' directories but are triggered by any WS-04 PR via the monorepo CI graph — if WS-04 renames `refresh_token` to `token`, WS-11's test fails on the same CI run.

**MSW fixture staleness gate:** `packages/api-types/src/__tests__/msw-fixtures.test.ts` iterates every file in `packages/api-types/fixtures/rest/` and parses each through the corresponding Zod schema. If WS-04 changes a response shape without updating fixtures, this test fails. WS-14/15/16 devs see the failure in their PR checks the moment the WS-04 change lands on main.

### RH-3. WS-01 projection shape drift → WS-04 integration tests fail

**Mechanism:** I-1 and I-2 import `cloud_server.events.projections.{build_call_summary, build_transcript, build_tool_timeline}` directly. Any signature or return-shape change in those functions breaks WS-04's integration file immediately — no mock layer between WS-04 and WS-01 projections.

### RH-4. OAuth flow regression

**Mechanism:** the `responses`-backed test `test_oauth_callback_writes_token` is parameterised over three "Google replies" fixtures: `happy_path.json`, `no_refresh_token.json`, `expired_code.json`. Any change to `cloud_server/auth/oauth.py:handle_callback` that silently stops writing `refresh_token` (a common bug when `prompt=consent` is dropped) fails `happy_path`. Any change that stops gracefully 400-ing on missing refresh token fails `no_refresh_token`.

---

## Autonomy notes

**The only human-interactive surface in WS-04 is the Google OAuth consent redirect.** The strategy below fully removes human clicks from the CI loop while keeping the live demo-day flow unchanged.

### OAuth mocking — `responses` library, not `vcr.py`

**Pick: `responses` (https://github.com/getsentry/responses).** Reasoning: WS-04's OAuth test surface is two endpoints (`/token` and `/revoke`); `responses` lets us declare the mocked reply inline in the test, which is more readable for two endpoints than `vcr.py`'s cassette files. `vcr.py` is better when the mocked payload graph is large and real-first-then-replay is convenient — not our case. (The rest of the project is free to use `vcr.py` for Sheets / Tasks / Calendar mocking if the cassette pattern fits them better; WS-04 isn't prescriptive about downstream.)

**Dev dependency:** add `responses = "^0.25"` under `[tool.poetry.group.test]` in `cloud_server/pyproject.toml`.

### Test-fixture refresh token

Hard-coded test fixture at `cloud_server/tests/fixtures/google_token_response.json`:

```json
{
  "access_token": "ya29.fake-access-token-for-tests",
  "expires_in": 3600,
  "refresh_token": "1//fake-refresh-token-for-tests",
  "scope": "https://www.googleapis.com/auth/tasks https://www.googleapis.com/auth/calendar.events",
  "token_type": "Bearer"
}
```

This is a fake token. Any real test that hits Google is run once manually (never on CI) and its tokens go into `.env.local`, which is gitignored.

### Exact replay mechanism — step-by-step

```python
# cloud_server/tests/contract/test_oauth_callback.py
import json, pytest, responses
from fastapi.testclient import TestClient
from cloud_server.app import create_app
from cloud_server.auth.oauth import make_state

GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
FIXTURE = json.load(open("cloud_server/tests/fixtures/google_token_response.json"))

@pytest.fixture
def client():
    app = create_app(db_url=":memory:", google_client_id="fake", google_client_secret="fake")
    with TestClient(app) as c:
        yield c

@responses.activate
def test_callback_writes_refresh_token(client, monkeypatch):
    # 1. Register the mock for Google's token exchange.
    responses.add(
        responses.POST,
        GOOGLE_TOKEN_URL,
        json=FIXTURE,
        status=200,
    )

    # 2. Mint a valid state param the server will accept.
    state = make_state("alice")

    # 3. Hit the callback. Server will internally POST to GOOGLE_TOKEN_URL
    #    with `code=fake_authorization_code` — `responses` intercepts.
    resp = client.get(f"/oauth/google/callback?state={state}&code=fake_authorization_code")
    assert resp.status_code == 200
    assert resp.json() == {"ok": True, "user_id": "alice"}

    # 4. Assert the POST Google saw.
    assert len(responses.calls) == 1
    token_call = responses.calls[0]
    assert "code=fake_authorization_code" in token_call.request.body
    assert "grant_type=authorization_code" in token_call.request.body

    # 5. Assert the SQLite row was written with the fixture's refresh_token.
    row = client.app.state.db.execute(
        "SELECT refresh_token, scopes FROM user_google_tokens WHERE user_id='alice'"
    ).fetchone()
    assert row[0] == "1//fake-refresh-token-for-tests"
    assert "tasks" in row[1] and "calendar.events" in row[1]
```

### Start-endpoint test (no human redirect)

```python
def test_start_returns_302_to_google(client):
    resp = client.get("/oauth/google/start?user_id=alice", follow_redirects=False)
    assert resp.status_code == 302
    loc = resp.headers["location"]
    assert loc.startswith("https://accounts.google.com/o/oauth2/v2/auth?")
    assert "state=" in loc
    assert "access_type=offline" in loc
    assert "prompt=consent" in loc
    # We NEVER follow the redirect in a test. The live consent click only
    # happens once, by a human, on the demo machine, documented in plan.md.
```

### What NOT to test autonomously

- Real consent redirect (Google blocks non-interactive bots anyway — reCAPTCHA).
- Real Sheets `values.append` (tested in WS-11 against mocked Google client — WS-04 doesn't own Sheets).
- 7-day refresh-token expiry in production (observed in the demo-day ritual documented in `plan.md`, not a CI concern).

### Replay documentation for team onboarding

Add one paragraph to `cloud_server/README.md`:

> **Running OAuth tests autonomously.** Every OAuth test mocks `https://oauth2.googleapis.com/token` with the `responses` library. No real consent flow is exercised on CI. To re-generate the token fixture against a live Google response (rarely needed): `python scripts/refresh_oauth_fixture.py --user alice` — this runs a one-off real consent flow on your dev box, captures the token JSON, scrubs access_token + id_token, writes `cloud_server/tests/fixtures/google_token_response.json`. Commit the refresh_token stub only if it's been manually scrubbed to a fake value.

### Determinism guarantees

- No test depends on wall-clock time beyond what `freezegun.freeze_time("2026-04-19T12:00:00Z")` (already used by WS-01) supplies.
- State param generation is monkeypatched in U-4 to a fixed value; in contract tests it's generated fresh but the test only asserts its round-trippability, not its exact value.
- SQLite is always `:memory:` or a fresh `tempfile.TemporaryDirectory` — no shared on-disk state between tests.
- `responses.activate` decorator scope matches the test function; no cross-test mock leakage.
- CI grep `scripts/no-network-in-tests.sh` fails the build if any test module imports `requests`/`httpx` without also importing `responses` or `pytest_httpx` — blocks a future dev accidentally hitting live Google in a test.
