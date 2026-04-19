# Test plan — Workstream WS-11 Cloud direct-API tools + OAuth

## Workstream summary

WS-11 owns the **direct-API half** of PRD R-10 plus the server-side OAuth plumbing for Google user-scoped APIs:

- **Three direct-API tools** under `cloud_server/tools/direct/`, one file per tool:
  - `log_purchase_to_sheet(item, qty, unit_price)` — Google Sheets API via **service account** (no per-user token).
  - `add_to_google_tasks(title, notes?)` — Google Tasks API via per-user refresh token.
  - `create_google_calendar_event(title, start, end, attendees?)` — Google Calendar API via per-user refresh token.
- **Shared tool-invoke router** at `POST /tools/{tool_name}/invoke` with body `{call_id, user_id, args, conversation_context}` → `ToolResultPayload`. WS-11 **owns the router**; WS-12 registers its LLM-reasoning handler via `register_handler(name, handler)`.
- **OAuth endpoints** `GET /oauth/google/start?user_id=X` and `GET /oauth/google/callback` that write `user_google_tokens(user_id, refresh_token, scopes)` into WS-04's SQLite. `google-auth`'s `Credentials.from_authorized_user_info` + `.refresh()` mints per-invocation access tokens.
- **Day-1 OAuth pre-consent ritual** — a one-time manual browser flow on the demo machine to seed Alice + Bob refresh tokens. This is a **human setup task**, explicitly **not** a test.

Upstream: WS-00 (all Pydantic/Zod payload shapes including `ToolResultPayload`), WS-04 (SQLite schema and `user_google_tokens` table).
Downstream consumers of the router: WS-09 (dispatcher POSTs on commit), WS-14 (iOS in-call render), WS-15 (desktop in-call render), WS-13 (tool catalog metadata).

Non-negotiable constraints:
1. **No browser consent flow in tests.** OAuth code exchange is exercised via `responses` library (or `vcr.py` cassettes) mocking Google's `https://oauth2.googleapis.com/token` endpoint. Sheets/Tasks/Calendar client calls are mocked in unit + contract layers, real only in a separately-marked `slow` acceptance test against a demo Sheet.
2. **Regression bidirectional coupling.** When WS-00 changes `ToolResultPayload` shape, WS-11 tests fail (wrong mapped fields). When WS-11 changes `POST /tools/{tool_name}/invoke` request body shape, WS-09/WS-14/WS-15 consumer tests fail (contract-recorded producer JSON vs consumer Zod parse).

---

## Unit tests

File: `cloud_server/tests/test_tools_direct_unit.py`, `cloud_server/tests/test_oauth_unit.py`.
Pure Python. No network. No Google imports unless monkeypatched. pytest markers: none (default-run).

### 1. Pydantic args models — one test class per tool

```
test_tools_direct_unit.py
  TestLogPurchaseToSheetArgs
    - test_valid_args_parse
    - test_item_required
    - test_qty_positive_float
    - test_unit_price_positive_float
    - test_rejects_extra_fields_if_strict
  TestAddToGoogleTasksArgs
    - test_valid_minimal (title only)
    - test_valid_with_notes
    - test_title_required
    - test_title_non_empty
  TestCreateGoogleCalendarEventArgs
    - test_valid_args_parse
    - test_start_end_rfc3339
    - test_end_must_be_after_start
    - test_attendees_optional_list_of_emails
    - test_attendee_email_validated
```

Each args model lives in `cloud_server/tools/direct/<tool>.py:<ToolName>Args(BaseModel)`. Tests hit the model directly — no FastAPI, no router. Every `ValidationError` assertion pins one specific constraint.

### 2. Google API response → `ToolResultPayload` mapping

For each tool, unit-test the pure mapper function (separate from the handler) that takes a raw Google API response dict and returns `ToolResultPayload`:

```
test_tools_direct_unit.py
  TestSheetsResponseMapping
    - test_append_success_maps_to_ok
      # Given sheets.values.append raw response
      #   {"spreadsheetId":"S","updates":{"updatedRange":"Sheet1!A42:D42","updatedRows":1}}
      # Assert result.status == "ok"
      # Assert result.result == {"row": 42, "range": "Sheet1!A42:D42"}
      # Assert result.summary == "Logged salmon x 15 @ $7 to row 42"
    - test_append_zero_rows_maps_to_error
    - test_malformed_response_maps_to_error_with_summary
  TestTasksResponseMapping
    - test_insert_success_maps_to_ok
    - test_tasks_api_error_body_maps_to_error
  TestCalendarResponseMapping
    - test_insert_success_maps_to_ok (htmlLink preserved in result)
    - test_attendees_echoed_in_summary
    - test_409_conflict_maps_to_error
```

Mappers are `def map_sheets_append(resp: dict, args: LogPurchaseToSheetArgs) -> ToolResultPayload:` etc. Keeping mapping pure (no I/O, no exceptions) keeps this layer trivially testable and **is the layer that breaks when WS-00 changes `ToolResultPayload`**.

### 3. OAuth callback token-exchange logic (Google mocked)

File: `cloud_server/tests/test_oauth_unit.py`. Uses the `responses` library to mock `https://oauth2.googleapis.com/token`.

```
test_oauth_unit.py
  TestOAuthStateToken
    - test_start_endpoint_builds_redirect_with_state
    - test_start_endpoint_state_includes_user_id_hmac
    - test_callback_rejects_missing_state
    - test_callback_rejects_tampered_state
  TestCodeExchange
    - test_valid_code_exchange_persists_refresh_token
      # responses.add POST oauth2.googleapis.com/token
      #   returning {"access_token":"AT","refresh_token":"RT","expires_in":3599,"scope":"...tasks .../calendar.events"}
      # Invoke handle_oauth_callback(code="abc", state=<valid>, db=fake_db)
      # Assert fake_db.user_google_tokens["alice"].refresh_token == "RT"
      # Assert scopes stored == sorted unique scope list
    - test_exchange_5xx_raises_OAuthExchangeError
    - test_exchange_invalid_grant_raises_OAuthExchangeError
    - test_rotates_existing_refresh_token (re-consent overwrites row)
  TestRefreshMint
    - test_mint_access_token_from_stored_refresh
      # responses.add POST oauth2.googleapis.com/token grant_type=refresh_token
      #   returning {"access_token":"AT2","expires_in":3599}
      # Assert mint_google_access_token(user_id="alice", db) returns "AT2"
    - test_mint_propagates_invalid_grant_as_ReauthRequired
      # Maps Google's "invalid_grant" (happens at day 7 in Testing mode) to a
      # domain ReauthRequired exception so tool handlers can surface the right
      # ToolResultPayload(status="error", summary="re-consent required") upstream.
```

Fake `db` is a tiny in-memory dict-backed stand-in implementing the `UserGoogleTokensRepo` protocol — does **not** hit SQLite. SQLite integration is covered in WS-11 × WS-04 integration tests below.

---

## Contract tests

Contract tests live in two places:
- **Producer side** (`cloud_server/tests/contract/`) runs inside WS-11 and asserts request/response byte shapes of endpoints WS-11 emits.
- **Consumer side** contracts are authored by WS-09/WS-14/WS-15 and **pulled into WS-11's regression suite** via a `pnpm --filter '...' test:contract` step that replays consumer-side recorded fixtures against the real WS-11 router.

### Producer contract: `POST /tools/{tool_name}/invoke`

File: `cloud_server/tests/contract/test_tools_invoke_contract.py`. Uses `fastapi.testclient.TestClient` + `responses` library around Google clients.

```
TestInvokeBodyShape
  - test_request_body_requires_call_id_user_id_args
    # POST with missing user_id → 422 with pydantic error
  - test_request_body_rejects_unknown_tool
    # POST /tools/nonsense/invoke → 404
  - test_request_body_conversation_context_optional
  - test_response_is_ToolResultPayload_shape
    # Assert JSON keys exactly == {"staging_id","status","result","summary"}
    # Assert status ∈ {"ok","error"}
TestRouterDispatch
  - test_log_purchase_to_sheet_routes_to_direct_handler
  - test_add_to_google_tasks_routes_to_direct_handler
  - test_create_google_calendar_event_routes_to_direct_handler
  - test_debug_oncall_issue_routes_to_registered_WS12_handler
    # WS-12 handler registered via register_handler(); stubbed in this test
    # — proves router surface WS-11 owns doesn't forget WS-12's registration.
TestInvokeFixtureRoundTrip
  - test_request_fixture_parses_as_pydantic
    # Load packages/api-types/fixtures/tools-invoke-request.json
    # Parse as ToolInvokeRequest(BaseModel) — fails if WS-00 changed shape.
  - test_response_fixture_parses_as_pydantic
    # Load fixture; parse as ToolResultPayload — fails if WS-00 changed shape.
```

### Producer contract: OAuth start/callback

File: `cloud_server/tests/contract/test_oauth_contract.py`.

```
TestOAuthStartEndpoint
  - test_start_redirects_to_google_with_required_params
    # Assert redirect URL host == accounts.google.com
    # Assert query has client_id, redirect_uri, response_type=code,
    #        access_type=offline, prompt=consent, scope (space-sep), state.
  - test_start_requires_user_id
TestOAuthCallbackEndpoint
  - test_callback_persists_token_and_redirects_to_dashboard
    # responses-mocked token exchange; DB row created; 302 to /dashboard.
  - test_callback_invalid_code_returns_400_with_error_page
  - test_callback_missing_state_returns_400
```

### Consumer-side contracts (pulled in for regression)

WS-09, WS-14, WS-15 ship consumer-side Pact-style fixture files under `packages/api-types/fixtures/tools-invoke-consumer/*.json` — one per consumer describing the **exact JSON body they send** and the **exact JSON body they expect back**. WS-11's regression adds:

```
cloud_server/tests/contract/test_consumer_fixtures.py
  - test_ws09_dispatcher_request_fixture_accepted_by_router
  - test_ws14_in_call_request_fixture_accepted_by_router
  - test_ws15_desktop_request_fixture_accepted_by_router
  - test_response_fixture_matches_what_ws09_parses
    # Call router with stubbed Google clients → capture response JSON →
    # parse through WS-09's Zod schema (run via node subprocess `node -e`
    # importing packages/api-types). If WS-11 ever renames `status` →
    # `state`, this breaks with the consumer's Zod refusal.
```

This is the **regression hook in the WS-11 → WS-09/14/15 direction** specified in the task brief.

---

## Mock contract

### Day-1 stub: `POST /tools/{tool_name}/invoke` returning canned shape

File: **`cloud_server/tools/stub.py`** (ships day 1 alongside WS-11 branch-opener).

```python
# cloud_server/tools/stub.py
from fastapi import APIRouter, Request
from cloud_server.events.schemas import ToolResultPayload

router = APIRouter()

@router.post("/tools/{tool_name}/invoke")
async def stub_invoke(tool_name: str, req: Request) -> dict:
    body = await req.json()
    return {
        "staging_id": body.get("staging_id", "stub00000000"),
        "status": "ok",
        "result": {"mocked": True, "tool": tool_name},
        "summary": "stub",
    }
```

Mounted in `create_app` behind `if settings.USE_TOOL_STUBS: app.include_router(stub_router)` so CI and downstream dev loops can flip one env var to bypass real Google calls.

### Usage matrix

- **WS-09 (dispatcher)** — commit path calls `fetch(POST /tools/{tool_name}/invoke)`; during WS-09 dev the stub satisfies `ToolResultPayload` Zod parse so the dispatcher can wire commit→result UI before Sheets/Tasks/Calendar handlers exist.
- **WS-14 (iOS in-call)** — same stub; the in-call tool panel "lights up" committed cards with `summary: "stub"` so UI integration against mock dispatcher (`createMockDispatcher`) plus real cloud stub route is exercisable end-to-end.
- **WS-15 (desktop in-call)** — same stub; listed as a CP3 dependency in `workstreams.md` WS-15 acceptance.

### Stub contract invariants

A single pytest verifies the stub itself never drifts from `ToolResultPayload`:

```
cloud_server/tests/test_tool_stub_contract.py
  - test_stub_returns_ToolResultPayload_shape
  - test_stub_echoes_staging_id_from_request
```

If WS-00 changes `ToolResultPayload`, this fails loudly on day 1 — the same day the WS-00 change lands. This is the **regression hook in the WS-00 → WS-11 direction**.

---

## Integration tests

pytest marker `integration`. Network mocked via `responses`; SQLite is real (tmp file).

### WS-11 × WS-04 (user_google_tokens table)

File: `cloud_server/tests/integration/test_user_google_tokens_integration.py`.

WS-04 owns the SQLite schema; WS-11 adds one migration for `user_google_tokens(user_id TEXT PRIMARY KEY REFERENCES users(id), refresh_token TEXT NOT NULL, scopes TEXT NOT NULL, updated_at TEXT NOT NULL)`. These tests exercise the real tables:

```
TestOAuthCallbackPersistence
  - test_callback_writes_row_to_real_sqlite
    # Seed users table with Alice. responses-mock token exchange.
    # GET /oauth/google/callback?code=X&state=<valid for alice>.
    # Assert row exists in user_google_tokens where user_id='alice'.
  - test_callback_upsert_rotates_refresh_token
  - test_callback_rejects_unknown_user_id
TestMintAccessTokenFromDb
  - test_mint_uses_stored_refresh_token_for_user
  - test_mint_for_unknown_user_raises_ReauthRequired
  - test_mint_after_invalid_grant_does_not_clear_row
    # Design choice: keep the stale row; surface ReauthRequired so ops can
    # re-run the consent flow. Test guards against silent deletion.
```

### WS-11 × WS-00 (schema coupling)

File: `cloud_server/tests/integration/test_schema_coupling.py`.

```
TestToolResultPayloadProduction
  - test_log_purchase_handler_emits_parsable_ToolResultPayload
    # Call the handler end-to-end through TestClient with responses-mocked
    # Google; capture response JSON; re-parse as the ToolResultPayload
    # Pydantic model imported from WS-00's cloud_server/events/schemas.py.
    # If WS-00 renames a field, this fails — and this is exactly the
    # regression hook demanded by the brief.
  - test_add_to_google_tasks_handler_emits_parsable_ToolResultPayload
  - test_create_calendar_event_handler_emits_parsable_ToolResultPayload
TestStagingIdPropagation
  - test_staging_id_echoed_from_request_to_result
    # Input body.staging_id == output staging_id — the dashboard relies on
    # this to correlate staged↔result (R-27).
```

### WS-11 × WS-04 × WS-01 (full router with stubs)

One higher-level integration test that spins up the real FastAPI app against an **in-memory** `InMemoryEventLog` (WS-01 stub from day 0.5) and **responses**-mocked Google, then POSTs `/tools/log_purchase_to_sheet/invoke` with a realistic call_id/user_id and asserts:

- Returned JSON parses as `ToolResultPayload`.
- The `users.db` SQLite has no unexpected rows (direct-API tools MUST NOT write to the event log — WS-09 dispatcher owns that emission).

File: `cloud_server/tests/integration/test_tools_invoke_e2e.py`.

```
  - test_invoke_log_purchase_happy_path_mocked_google
  - test_invoke_add_tasks_mints_access_token_from_db
  - test_invoke_create_calendar_mints_access_token_from_db
  - test_invoke_tool_without_consented_user_returns_error_payload
    # user_id not in user_google_tokens → ToolResultPayload(
    #   status="error", summary="google consent missing for user bob")
  - test_invoke_after_google_500_returns_error_payload
    # responses returns 500 → handler must not 500; it must return a
    # ToolResultPayload(status="error") so the dispatcher's fetch parses
    # normally. This guards consumer (WS-09) contract compatibility on
    # the error path.
```

---

## Acceptance test

### Tier 1 — Autonomous OAuth round-trip (default regression)

File: **`cloud_server/tests/test_oauth_flow.py`**. Marker: none (runs in default `pytest`).

This is the brief's named `test_oauth_flow.py` acceptance test. It drives the **entire** OAuth state machine with Google fully mocked by `responses` cassettes stored under `cloud_server/tests/cassettes/oauth/`:

```
test_oauth_flow.py
  - test_full_consent_to_first_call_roundtrip
    # 1. GET /oauth/google/start?user_id=alice → capture redirect URL + state.
    # 2. responses.add POST oauth2.googleapis.com/token →
    #    {refresh_token:"RT_alice", access_token:"AT1", expires_in:3599,
    #     scope:"...tasks .../calendar.events"}
    # 3. GET /oauth/google/callback?code=abc&state=<captured>.
    # 4. responses.add POST oauth2.googleapis.com/token (grant_type=refresh_token)
    #    → {access_token:"AT2", expires_in:3599}
    # 5. responses.add POST tasks.googleapis.com/tasks/v1/lists/@default/tasks
    #    → Tasks API success body.
    # 6. POST /tools/add_to_google_tasks/invoke with user_id=alice.
    # 7. Assert response is ToolResultPayload(status="ok", ...).
    # 8. Assert the outbound Tasks request carried Authorization: Bearer AT2
    #    (i.e. the refresh→access mint path actually ran).
  - test_refresh_token_expired_returns_reauth_required_payload
    # Same flow, but step 4 mocks {"error":"invalid_grant"}; assert
    # the invoke response is ToolResultPayload(
    #   status="error", summary=~"re-consent required for alice")
    # — this is the 7-day-Testing-mode expiry documented in PRD §8.
  - test_service_account_sheets_write_does_not_consult_user_tokens
    # Confirms log_purchase_to_sheet bypasses user_google_tokens entirely.
```

Run: `pytest cloud_server/tests/test_oauth_flow.py -v`

### Tier 2 — Real Sheets smoke (separately marked, NOT in regression)

File: `cloud_server/tests/test_sheets_real_slow.py`. Marker: **`slow`**. Explicit `pytest.mark.slow` + `pytest.mark.skipif(not os.getenv("CACTUS_DEMO_SHEET_ID"), reason="demo sheet not configured")`.

```
test_sheets_real_slow.py
  - test_log_purchase_appends_real_row_to_demo_sheet
    # Requires: CACTUS_DEMO_SHEET_ID env + service-account JSON at
    # CACTUS_DEMO_SERVICE_ACCOUNT_JSON. No responses-mocking; real HTTPS.
    # 1. Call the handler with item="test-salmon-<uuid>",qty=1,price=1.
    # 2. Read the Sheet back via the Sheets API.
    # 3. Assert the row is present.
    # 4. (Teardown best-effort) delete or mark the test row.
  - test_create_calendar_event_real_slow
    # Marker: slow + requires CACTUS_DEMO_REFRESH_TOKEN_ALICE pre-seeded
    # on the demo machine. Creates an event on Alice's Calendar, reads it
    # back by eventId, deletes it.
```

Run (opt-in): `pytest cloud_server/tests/test_sheets_real_slow.py -m slow -v`
Run (nothing in default): `pytest` (slow is excluded by default — see Regression hooks).

### Both commands documented

```
# Default (autonomous, fast, no real Google):
pytest cloud_server/tests/test_oauth_flow.py -v

# Real demo-Sheet acceptance (manual opt-in; requires demo-machine env):
pytest cloud_server/tests/test_sheets_real_slow.py -m slow -v
```

---

## Regression hooks

### Default regression command (excludes `slow`)

`pytest.ini`:

```ini
[pytest]
addopts = -m "not slow"
markers =
    integration: WS × WS integration tests (mocked network, real sqlite)
    slow: real Google API calls; requires demo machine credentials
```

So `pytest` at the repo root runs everything except the real-Sheets + real-Calendar tests. CI runs the default command. Humans on the demo machine opt in to `slow` manually the day before demo.

### Bidirectional breakage guarantees

1. **WS-00 changes `ToolResultPayload` → WS-11 tests fail.** Enforced by:
   - `test_tools_invoke_contract.py::test_response_is_ToolResultPayload_shape` — parses router response through the WS-00-authored Pydantic model. Field rename = `ValidationError`.
   - `test_schema_coupling.py::test_*_handler_emits_parsable_ToolResultPayload` — same parse, one per direct-API tool.
   - `test_tool_stub_contract.py` — stub drift caught day 1.
   - Unit-level `TestSheetsResponseMapping` / `TestTasksResponseMapping` / `TestCalendarResponseMapping` — mappers construct `ToolResultPayload` instances directly; field rename breaks the constructor call.

2. **WS-11 changes `POST /tools/{tool_name}/invoke` body shape → WS-09/14/15 consumer tests fail.** Enforced by:
   - `test_consumer_fixtures.py::test_ws09_dispatcher_request_fixture_accepted_by_router` — replays the exact JSON WS-09 records as its outbound request; if WS-11 adds a required field or renames one, the router returns 422, the test fails, and WS-11's PR is blocked until consumers (WS-09/14/15) land companion updates.
   - Symmetrically `test_response_fixture_matches_what_ws09_parses` — captures WS-11's response and runs WS-09's Zod schema against it via a `node -e` subprocess import of `@cactus/api-types`. Zod refusal = CI red.
   - Every WS-09/14/15 own test suite (mocked) asserts against `packages/api-types/fixtures/tools-invoke-response.json` — if WS-11 ever updates this fixture unilaterally, those consumer suites also break.

### CI wiring

- **PR CI on WS-11 branch** runs: unit + contract + integration + acceptance Tier 1. `slow` excluded. Consumer fixture tests run with Python pytest and a Node `tsx` subprocess (requires pnpm install).
- **PR CI on WS-00 branch** additionally runs WS-11's `test_schema_coupling.py` suite to detect breakage before WS-00 merges.
- **PR CI on WS-09/14/15 branches** runs each consumer's own contract tests against the WS-11 stub (`CACTUS_USE_TOOL_STUBS=1`), so consumer work unblocks without waiting on real Google.

### Fixture directory layout

```
packages/api-types/fixtures/
  tools-invoke-request.json        # WS-11 produces; WS-09/14/15 consume
  tools-invoke-response.json       # WS-11 produces; WS-09/14/15 consume
  tools-invoke-consumer/
    ws09.request.json              # WS-09 produces; WS-11 regression consumes
    ws14.request.json              # WS-14 produces; WS-11 regression consumes
    ws15.request.json              # WS-15 produces; WS-11 regression consumes
cloud_server/tests/cassettes/
  oauth/                           # responses library cassettes for token exchange
    token_exchange_alice.yaml
    refresh_alice.yaml
    refresh_alice_invalid_grant.yaml
```

---

## Autonomy notes

### The day-1 OAuth pre-consent is NOT a test

The day-1 pre-consent deliverable (`workstreams.md` WS-11 scope) — running `/oauth/google/start` for Alice + Bob Gmails on the **demo machine** so refresh tokens land in the demo SQLite — is a **human setup ritual**, not an automated test. It requires:

- A real browser.
- Real Google consent clicks by a human.
- Writes to the demo machine's persistent SQLite, not a test tmp path.

This ritual happens **once at project setup** and **again on demo-day morning** if the last consent was more than 7 days before demo (Testing-mode refresh-token expiry per PRD §8). Neither firing is invoked by `pytest`. No test in this plan clicks through `accounts.google.com`; every test mocks the token endpoint with `responses` cassettes.

### Pre-baked refresh tokens in tests — location and rotation

Refresh tokens used by tests are **fake strings** recorded in `responses` cassettes (`cloud_server/tests/cassettes/oauth/*.yaml`) — they are never real tokens. For `test_oauth_flow.py` the refresh token value is `"RT_alice_test_fixture_not_real"` and the mocked Google endpoint returns it verbatim; nothing in the test suite ever authenticates to real Google.

For the **`slow`-marked real tests** (Tier 2 acceptance):

- **Location:** environment variables on the demo machine, **not** committed to the repo:
  - `CACTUS_DEMO_SHEET_ID` — demo Sheet ID.
  - `CACTUS_DEMO_SERVICE_ACCOUNT_JSON` — absolute path to the service-account JSON key (Sheets path; the key itself is `.gitignore`d and lives under `~/.cactus-demo/service-account.json`).
  - `CACTUS_DEMO_REFRESH_TOKEN_ALICE` / `CACTUS_DEMO_REFRESH_TOKEN_BOB` — per-user refresh tokens minted by the day-1 pre-consent ritual. These point at entries in the demo machine's SQLite `user_google_tokens` table; the env var only names which user_id to pull from.
- **Rotation (human task at setup, NOT during test runs):**
  1. When tokens expire (>7 days in Testing mode) the `slow` tests fail with `ReauthRequired` — this is a **signal to re-run the ritual**, not a test bug.
  2. Human opens a browser on the demo machine, visits `http://localhost:8000/oauth/google/start?user_id=alice`, completes consent, repeats for Bob.
  3. New refresh tokens land in the demo SQLite `user_google_tokens` table.
  4. Re-run `pytest -m slow` — should now pass.
  5. Service-account JSON key never rotates unless compromised; if rotated, drop new JSON at `~/.cactus-demo/service-account.json` and re-share the demo Sheet with the new service-account email (same 10-second share step as first-time setup).

- **Explicit non-goal:** no test should ever call `GoogleSignin`-equivalent consent UIs, `input()`-prompt the runner, shell out to `open https://accounts.google.com/...`, or otherwise require a human during the test run. Tests either mock (Tier 1, always) or assume pre-seeded state on the demo machine (Tier 2, `slow`-gated, opt-in).

### Autonomy audit checklist

For the WS-11 suite to count as "autonomous":

- [ ] `pytest` at repo root exits 0 with no network egress to `accounts.google.com`, `oauth2.googleapis.com`, `sheets.googleapis.com`, `tasks.googleapis.com`, `www.googleapis.com`. Verified by running under `ALLOW_NET=0` or equivalent (e.g. `pytest-socket` with `--disable-socket --allow-unix-socket`).
- [ ] `pytest -m slow` is **off by default** (enforced by `pytest.ini`'s `addopts = -m "not slow"`).
- [ ] No test prints a URL and waits for a human to visit it.
- [ ] No test reads from real environment credentials outside the `slow` marker.
- [ ] Cassettes under `cloud_server/tests/cassettes/` contain no real tokens (CI grep for `ya29.` and real-format `1//0` refresh-token prefixes as a pre-commit hook).
