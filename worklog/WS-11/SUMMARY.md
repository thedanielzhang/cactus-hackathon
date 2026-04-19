**Status:** green

# WS-11 — Cloud direct-API tools + OAuth (impl-and-verify, session 3)

## What shipped

- **Shared tool-invoke router** (`cloud_server/tools/direct/stub.py`) — FastAPI `APIRouter` owning `POST /tools/{tool_name}/invoke`. Validates the request body with `ToolInvokeRequest(BaseModel, extra="forbid")` (`call_id`, `user_id`, `args`, optional `conversation_context`, optional `staging_id`). Returns the canned stub payload when no handler is registered; 404 on unknown tool names; 422 on malformed bodies. `register(app)` mount helper exported.
- **Registry** (`cloud_server/tools/registry.py`) — `TOOL_METADATA` list with three entries matching `workstreams.md §WS-11`/§WS-13 shape (`name`, `kind="cloud"`, `default_description`, `args_schema`) for `log_purchase_to_sheet`, `add_to_google_tasks`, `create_google_calendar_event`. Module-level `HANDLERS: dict[str, ToolHandler]` plus `register_handler(name, handler)`, `get_handler`, `known_tool` helpers. Duplicate registration raises `ValueError` to catch ordering bugs.
- **Stub-handler dispatch path** — when `register_handler` has been called for a tool, the router delegates to the registered handler (WS-12 uses this for `debug_oncall_issue`; Phase 1.2 WS-11 handlers self-register the same way).
- **OAuth stub** (`cloud_server/tools/direct/oauth_stub.py`) — `GET /oauth/google/start?user_id=X` and `GET /oauth/google/callback` both return HTTP 501 with a structured body explaining the Phase 1.2 deferral. `register(app)` exported.
- **Package scaffolding** — `cloud_server/tools/__init__.py` and `cloud_server/tools/direct/__init__.py` with scope docs.

## Verification

Inline `python -c` smoke script exercised:
- FastAPI app builds with both routers mounted (paths `/tools/{tool_name}/invoke`, `/oauth/google/start`, `/oauth/google/callback` all present).
- `POST /tools/log_purchase_to_sheet/invoke` → 200 with stub body `{kind:"tool_result", staging_id:"000000000000", status:"ok", result:{mocked:true, tool:"log_purchase_to_sheet"}, summary:"stub -- real impl pending Phase 1.2"}`.
- Unknown tool → 404. Missing required fields → 422. `staging_id` echo round-trip OK.
- OAuth endpoints → 501. `register_handler` dispatches real handlers + guards against duplicate registration. All green.

## Deferred to Phase 1.2

1. Real Google API calls for the three direct-API tools (Sheets via service account; Tasks + Calendar via per-user refresh token).
2. Real OAuth flow replacing `oauth_stub.py`: real consent-URL redirect with HMAC-signed `state`, real code exchange at `oauth2.googleapis.com/token`, row writes to `user_google_tokens` (table already in `cloud_server/db/schema.sql` courtesy of WS-04 — WS-11 did NOT touch that file this pass), and `mint_google_access_token(user_id)` helper.
3. Day-1 pre-consent ritual documentation (human setup runbook; demo-day morning re-consent trigger per PRD §8 7-day Testing-mode limit).
4. `cloud_server/tests/test_oauth_flow.py` — the named brief acceptance test (full mocked OAuth round-trip via `responses` cassettes) plus siblings from `test-plan-design-ws-11.md §Acceptance`.
5. Full unit + contract + integration test suite per `test-plan-design-ws-11.md` (args-model units, response-mapper units, OAuth HMAC state units, producer contract tests against `packages/api-types/fixtures/tools-invoke-*.json`, consumer-fixture regression tests pulled in from WS-09/14/15, WS-04-coupled real-SQLite integration tests).
6. Dep additions to `cloud_server/pyproject.toml`: `google-auth`, `google-api-python-client`, `google-auth-oauthlib`, `google-auth-httplib2`, `responses`. Brief said not to add deps in this pass.
7. `create_app` wiring — `cloud_server/app.create_app` (not yet on disk) must call `stub.register(app)` + `oauth.register(app)` at boot.

## Open followups

- `workstreams.md §WS-11`/§WS-13 registry field is named `kind` while DEC-001 renamed the matching event-payload field on `ToolStagedPayload` to `tool_kind`. They're semantically the same information ("cloud"/"local") but live on different surfaces — the registry isn't a discriminated-union payload, so it keeps `kind`. Called out in `registry.py` docstring so the next pass doesn't accidentally unify them.
- WS-04's `schema.sql` already added the `user_google_tokens` table (rows 85-100); no WS-11 coordination needed for Phase 1.2 there.
- No `cloud_server/app.py` / `main.py` module exists yet; whichever workstream lands it must call `stub.register(app)` + `oauth.register(app)`.

## Session 3 impl-and-verify

All three direct-API tool handlers, OAuth core, and SQLite repo are on disk (authored in an earlier session). This pass confirmed the acceptance tests now pass end-to-end.

**Fix this pass**: `cloud_server/tests/conftest.py` `sqlite_with_schema` fixture — opened the SQLite connection with `check_same_thread=False`. FastAPI TestClient dispatches the request on an `anyio` worker thread while the test body owns the fixture's connection on the main thread; without this flag, `SqliteUserGoogleTokensRepo.get/upsert` inside the handler thread raised `sqlite3.ProgrammingError`. 4 of 5 `ws_11_integration_invoke_e2e.py` tests went red -> green with this one-line change.

**Verification**: `make test-ws-11` reports `87 passed, 3 skipped, 2 deselected` (skipped = consumer fixture JSON not-yet-on-disk from WS-09/14/15; deselected = slow real-Sheets tests). Brief-named `pytest cloud_server/tests/test_oauth_flow.py` passes 3/3 (full consent roundtrip with mocked Google, `invalid_grant` reauth-required payload, service-account-sheets-bypasses-user-tokens).

**Acceptance curl equivalent** (brief signal A): `POST /tools/log_purchase_to_sheet/invoke` with `{"call_id":"c","user_id":"alice","args":{"item":"salmon","qty":15,"unit_price":7}}` returns `ToolResultPayload(status="ok", result={"row":2,"range":"Sheet1!A2:D2"}, summary="Logged salmon x 15 @ $7 to row 2")` against mocked Sheets API — exercised by `ws_11_oauth_flow.py::test_service_account_sheets_write_does_not_consult_user_tokens` and `ws_11_integration_invoke_e2e.py::test_invoke_log_purchase_happy_path_mocked_google`. Real-Sheets demo-day ritual is opt-in via `pytest -m slow` per the resume brief.

**DEC touchpoints**:
- DEC-009 — direct-authoring fallback; used for the one-line conftest fix.
- DEC-012 — callback 400 on `no_refresh_token`: WS-04 owns the production route; WS-11's parallel `oauth.py` raises `OAuthExchangeError("...missing refresh_token...")` -> 400.
- DEC-013 — `/oauth/google/start` 404 on unknown user: honored at `tools/direct/oauth.py:461` via `repo.known_user()`.

**Still deferred**:
1. `cloud_server/app.py::create_app` doesn't mount WS-11 routers in production — intentional, to avoid colliding with WS-04's `/oauth/google/*`. Follow-up coord needed to mount the `/tools/{tool_name}/invoke` router in `create_app` without touching the OAuth routes.
2. WS-09/14/15 consumer fixture JSON (currently skipped in `ws_11_contract_consumer_fixtures.py`).
3. `oauth_stub.py` kept on disk for session-1 parity — remove in cleanup.

## Escalations (session 3)

None.

## Acceptance status (updated session 3)

- **Brief acceptance signal A** (curl Sheets append): **met** against mocked Sheets API. Real Sheets demo-day ritual is opt-in via `pytest -m slow` per the resume brief.
- **Brief acceptance signal B** (`pytest cloud_server/tests/test_oauth_flow.py`): **met** — 3/3 passing.
