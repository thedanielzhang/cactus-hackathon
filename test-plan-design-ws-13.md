# Test plan — Workstream WS-13 Tool catalog + per-user config

## Workstream summary

WS-13 implements R-11: the six-tool catalog (two local from WS-10, four cloud from WS-11+WS-12) and per-user config. It owns one REST endpoint — `GET /users/{id}/tools` — that joins six tool metadata rows from two registries (`apps/mobile/src/tools/manifest.ts` client-side, `cloud_server/tools/registry.py` server-side) against the `user_tool_configs(user_id, tool_name, enabled, trigger_override)` table owned by WS-04. Config mutations flow through WS-04's `PUT /users/:id/tool-config`; WS-13 only reads.

Response shape (pinned contract consumed by WS-06, WS-14, WS-15, WS-16):

```json
{ "tools": [
    {"name":"check_local_inventory","kind":"local","description":"...","args_schema":{...},"enabled":true},
    {"name":"log_purchase_to_sheet","kind":"cloud","description":"...","args_schema":{...},"enabled":true}
]}
```

Semantics: `description` is `trigger_override` when set, else `default_description`. `enabled` defaults to `true` when no `user_tool_configs` row exists. `kind` is `"local" | "cloud"`. `args_schema` is the JSON-Schema dict carried verbatim from the registry.

Two upstream coupling seams the tests enforce:
- **Upstream (producers):** WS-10/11/12 publish tool metadata (`name, kind, default_description, args_schema`) into the two registries. If they change the shape, WS-13's tests fail.
- **Downstream (consumers):** WS-06, WS-14, WS-15, WS-16 consume `GET /users/{id}/tools`. If WS-13 changes the response shape, their fixture tests fail.

Day-1 deliverable: a stub `GET /users/:id/tools` with hardcoded six-tool default set so WS-06/WS-14/WS-15/WS-16 unblock before WS-10/11/12 metadata lands.

All tests run in-process. No device, no network, no human.

---

## Unit tests

File: `cloud_server/tests/test_tool_catalog_merge.py`. Pure Python. No FastAPI, no HTTP.

Subject under test: `cloud_server.tools.catalog.merge_tools(registry_rows, config_rows) -> list[ToolCatalogEntry]`.

### U1 — Six-tool default merge (no config rows)

Given six registry rows (two local + four cloud, hardcoded fixtures) and empty `config_rows`, `merge_tools` returns six entries. Assertions:
- `len(result) == 6`
- Every entry has keys exactly `{"name","kind","description","args_schema","enabled"}` (catches drift in the wire shape against WS-00 REST Zod/Pydantic twin).
- Every `entry["enabled"] is True` (default when no override row).
- Every `entry["description"] == registry_row["default_description"]` for its matching row.
- Set of `kind` values is exactly `{"local","cloud"}`; count per kind is `{"local":2,"cloud":4}`.

### U2 — `enabled=False` override applied

Given six registry rows and one config row `{user_id:"alice", tool_name:"log_purchase_to_sheet", enabled:False, trigger_override:None}`:
- The matching entry has `enabled is False`.
- All five other entries have `enabled is True`.
- No entry is dropped from the list — disabled tools still appear in the response, per R-11 ("enable/disable" semantic is a flag, not a filter; WS-06's prompt builder filters on `enabled` downstream).

### U3 — `trigger_override` precedence

Given a config row `{user_id:"alice", tool_name:"check_local_inventory", enabled:True, trigger_override:"Check the walk-in freezer for..."}`:
- The matching entry's `description == "Check the walk-in freezer for..."` (override wins).
- All other entries' `description == default_description` (no bleed).
- `trigger_override = None` (or empty string — pick one; test pins `None`) falls through to `default_description`.

### U4 — Partial config rows (mixed enabled + override)

Given two config rows — one `enabled=False` with no override, one `enabled=True` with override — the merge correctly applies each independently. Covers the "boolean and string are orthogonal" case and guards against a future regression where one column's presence implies the other's.

### U5 — Registry-row missing for a config row (defensive)

Given a config row referencing `tool_name="retired_tool"` that has no registry entry, `merge_tools` silently drops the config row (does not raise, does not synthesize a stub entry). Test asserts the result length equals the registry length and contains no `"retired_tool"` name. Rationale: WS-10/11/12 may remove a tool; orphan config rows should not crash the response.

### U6 — Six tools are exactly the six named in R-11

Hardcode the canonical six names in the test file: `check_local_inventory`, `update_local_todo` (local, WS-10), `log_purchase_to_sheet`, `add_to_google_tasks`, `create_google_calendar_event` (cloud direct-API, WS-11), `debug_oncall_issue` (cloud LLM-reasoning, WS-12). Assert exact set equality against the default registry. This is the regression trip-wire for "somebody renamed a tool without telling WS-13."

---

## Contract tests

Two files, one producer-side, one consumer-side. Both use FastAPI `TestClient` against WS-04's in-memory SQLite app factory (`cloud_server.app.create_app(database_url="sqlite:///:memory:")`).

### Producer-side: `cloud_server/tests/test_tools_endpoint_contract.py`

Asserts WS-13's `GET /users/{id}/tools` produces the pinned shape.

#### C1 — Default state round-trip

Seed `users(alice)`. Do not insert into `user_tool_configs`. `GET /users/alice/tools` returns HTTP 200; body parses against the `ToolsListResponse` Pydantic model from `cloud_server/events/schemas.py` (or sibling `cloud_server/rest/schemas.py` — wherever WS-00's REST twins live). Every entry validates against `ToolCatalogEntry`. All six names present; all `enabled=True`.

#### C2 — Toggle via WS-04 reflects in WS-13

Seed `users(alice)`. `PUT /users/alice/tool-config` with body `{"updates":[{"tool_name":"log_purchase_to_sheet","enabled":false}]}` (WS-04 endpoint). Then `GET /users/alice/tools`:
- `log_purchase_to_sheet` entry has `enabled=False`.
- All others `enabled=True`.
- Entry count still 6.

#### C3 — Trigger override via WS-04 reflects in WS-13

Same pattern as C2 but setting `trigger_override="custom text"`. Assert `description == "custom text"` in the response.

#### C4 — Response shape schema pin

Snapshot assertion: for a freshly-seeded Alice, the response keys at every level match the pinned JSON shape byte-for-byte (sorted). A committed fixture `cloud_server/tests/fixtures/tools_response_alice_default.json` is the golden file. If a dev adds a field to `ToolCatalogEntry` without regenerating the fixture, this fails. Dual purpose: (a) producer-side drift detection, (b) the same fixture is re-used in the consumer-side contract tests below, so WS-13 and its consumers read one truth.

#### C5 — Unknown user returns 404

`GET /users/nobody/tools` → HTTP 404. (Guards against silently returning the default set for a user that doesn't exist, which would mask bugs in WS-04's user-creation flow.)

### Consumer-side: `packages/api-types/tests/tools-response.contract.test.ts`

Uses the committed fixture `cloud_server/tests/fixtures/tools_response_alice_default.json` (symlinked or copied into `packages/api-types/fixtures/` by a build step). Parses it with the Zod schema from `packages/api-types/src/tools.ts`. Asserts:

#### C6 — Zod parse succeeds on the fixture

`ToolsListResponseSchema.parse(fixture)` does not throw. This is the TS-side twin of C4 — if the Python-side fixture drifts from the Zod schema, this fails.

#### C7 — Every downstream consumer compiles against the Zod-derived type

A compile-time assertion (no runtime): `type Expected = { name: string; kind: "local"|"cloud"; description: string; args_schema: Record<string, unknown>; enabled: boolean; }; const _: Expected = {} as z.infer<typeof ToolCatalogEntrySchema>;`. A field removal in the Zod schema breaks the TS build of this file — fastest possible feedback for consumers.

### Wire back to consumer tests (how WS-06/WS-14/WS-15/WS-16 import)

The stub-file referenced in "Mock contract" below is what WS-06/14/15/16 consume. Their own contract tests import **the same fixture** (`tools_response_alice_default.json`) and the same Zod schema. When WS-13 changes the response shape, that fixture regenerates; their consumer tests fail on the next `pnpm test` because the fixture no longer matches their hand-authored expected values. No shared code paths, just shared fixture — so the coupling is fixture-data-driven, not import-graph-driven.

---

## Mock contract

**Stub file path:** `packages/api-types/fixtures/tools_response_alice_default.json`

**Stub content** (pinned day 1, before WS-10/11/12 ship real metadata):

```json
{
  "tools": [
    {"name":"check_local_inventory","kind":"local","description":"Check on-device inventory JSON for the given item; return count.","args_schema":{"type":"object","properties":{"item":{"type":"string"}},"required":["item"]},"enabled":true},
    {"name":"update_local_todo","kind":"local","description":"Mark a local todo as done or pending.","args_schema":{"type":"object","properties":{"item":{"type":"string"},"status":{"type":"string","enum":["done","pending"]}},"required":["item","status"]},"enabled":true},
    {"name":"log_purchase_to_sheet","kind":"cloud","description":"Append a purchase row to the shared demo Google Sheet.","args_schema":{"type":"object","properties":{"item":{"type":"string"},"qty":{"type":"number"},"unit_price":{"type":"number"}},"required":["item","qty","unit_price"]},"enabled":true},
    {"name":"add_to_google_tasks","kind":"cloud","description":"Create a Google Tasks entry on the user's default list.","args_schema":{"type":"object","properties":{"title":{"type":"string"},"notes":{"type":"string"}},"required":["title"]},"enabled":true},
    {"name":"create_google_calendar_event","kind":"cloud","description":"Schedule a Google Calendar event on the user's primary calendar.","args_schema":{"type":"object","properties":{"title":{"type":"string"},"start":{"type":"string","format":"date-time"},"end":{"type":"string","format":"date-time"},"attendees":{"type":"array","items":{"type":"string"}}},"required":["title","start","end"]},"enabled":true},
    {"name":"debug_oncall_issue","kind":"cloud","description":"Run a multi-phase RCA draft via the cloud LLM-reasoning workflow.","args_schema":{"type":"object","properties":{"error_text":{"type":"string"},"hypothesis":{"type":"string"}},"required":["error_text"]},"enabled":true}
  ]
}
```

**Stub server:** `cloud_server/tools/stub_router.py` exports a FastAPI `APIRouter` that serves the above fixture verbatim at `GET /users/{id}/tools` when `CACTUS_TOOLS_STUB=1`. Mounted conditionally in `create_app`. Day 1 consumers get a live endpoint; WS-13 swaps to the real merge on day 4 when WS-10/11/12 metadata lands.

**How consumers import:**

- **WS-06 (iOS agent tick):** `apps/mobile/src/agent/pipeline.ts` calls `GET /users/:id/tools` at call start. For tests, `apps/mobile/src/agent/__tests__/pipeline.test.ts` imports the JSON fixture directly (`import fixture from '../../../../packages/api-types/fixtures/tools_response_alice_default.json'`) and passes it to `produceStagedCalls({ enabledTools: fixture.tools.filter(t => t.enabled), ... })`.

- **WS-14 (iOS Tools screen):** `apps/mobile/src/screens/__tests__/tools-screen.test.tsx` renders the Tools screen with an MSW handler that returns the fixture for `GET /users/:id/tools`. Asserts six rows render with correct `kind` badges + description text.

- **WS-15 (desktop Tools page):** Same pattern as WS-14 but via Next.js route handler mock. Storybook story `Tools.stories.tsx` also imports the fixture directly.

- **WS-16 (dashboard tool-config page):** `apps/dashboard/src/pages/tool-config/__tests__/page.test.tsx` uses the fixture as MSW's GET response; the corresponding PUT handler writes through to WS-04. Dashboard's own tests verify form-state round-trip separate from the wire shape.

Every consumer reads the same file. When WS-13 regenerates the fixture (e.g. to add a seventh tool), every consumer's test updates in lockstep via a single commit. Regression trip-wire is the fixture byte-diff in CI.

---

## Integration tests

File: `cloud_server/tests/test_ws13_ws04_integration.py`. Real WS-13 + real WS-04, both mounted into `create_app(database_url="sqlite:///:memory:")`. Registries are stubbed at the module level — `cloud_server/tools/registry.py:load_local_registry` and `:load_cloud_registry` are monkeypatched to return the six-tool default set, bypassing any dependency on WS-10/11/12 shipping real metadata.

Test client: FastAPI `TestClient`.

### I1 — Toggle-off round-trip

```
1. app = create_app(database_url="sqlite:///:memory:")
2. client = TestClient(app)
3. Seed: POST /users with {id:"alice"}, then verify GET /users/alice/tools returns 6 tools all enabled.
4. PUT /users/alice/tool-config body {"updates":[{"tool_name":"log_purchase_to_sheet","enabled":false}]}
5. GET /users/alice/tools
   - assert tool named "log_purchase_to_sheet" has enabled=False
   - assert other five are enabled=True
   - assert entry count is still 6
```

### I2 — Toggle-on round-trip

Starting from I1's end state, `PUT /users/alice/tool-config` with `{"updates":[{"tool_name":"log_purchase_to_sheet","enabled":true}]}`. Verify `GET /users/alice/tools` shows the tool back to `enabled=True`. Confirms the config row is updated in place, not inserted twice.

### I3 — Trigger override propagates to agent pipeline

This is the full upstream-to-consumer integration that R-11 acceptance demands ("toggling a tool off in the dashboard removes it from the next call's prompt; trigger-override changes are reflected in the tool's description").

Implementation note: full WS-06 agent run on Cactus is a device-integration test, out of scope for autonomous CI. Instead, we verify via a **pipeline unit test** that WS-06's `produceStagedCalls` receives the filtered, description-overridden tool list.

```
1. Same app setup as I1.
2. PUT /users/alice/tool-config body:
   {"updates":[
     {"tool_name":"log_purchase_to_sheet","enabled":false},
     {"tool_name":"check_local_inventory","trigger_override":"Check the walk-in freezer for..."}
   ]}
3. GET /users/alice/tools → parse into TS Zod (via a subprocess or parallel TS unit test driven by the same JSON).
4. Call WS-06's produceStagedCalls({enabledTools: fixture.tools.filter(t=>t.enabled), transcript: salmonFixture, currentTopic: null}).
5. Assert:
   a. The tool list handed to FunctionGemma excludes "log_purchase_to_sheet" (disabled).
   b. The "check_local_inventory" description in the prompt is the override string, not the default.
```

Step 4 is executed via a pytest-orchestrated `pnpm vitest --run` subprocess call, OR — simpler — by exposing `produceStagedCalls` as a thin CLI (`apps/mobile/scripts/produce-staged.ts`) that pytest shells out to with stdin JSON and asserts stdout JSON. The subprocess route is cleaner for autonomy; a pure-Python parallel implementation of the prompt builder is tempting but risks drift from the real WS-06 code. Autonomy constraint resolved: both pytest and `pnpm vitest` run headless in CI.

### I4 — Unknown user 404 through the full stack

`GET /users/ghost/tools` against a freshly-created app → HTTP 404. Same as C5 but through a real SQLite DB, to catch any "works with in-memory dict, breaks with SQL JOIN" foot-guns.

---

## Acceptance test

R-11 acceptance (from workstreams.md WS-13): "Toggle `log_purchase_to_sheet` off via `PUT /users/alice/tool-config` (WS-04); `GET /users/alice/tools` reflects it; WS-06 agent pipeline excludes it on next call."

Rewritten as a single pytest, runnable by one command:

```
pytest cloud_server/tests/test_ws13_acceptance.py -q
```

Content of `test_ws13_acceptance.py`:

```python
def test_r11_acceptance_toggle_off_excludes_from_agent_prompt(tmp_path):
    """R-11 acceptance: toggle off -> GET reflects -> agent pipeline excludes."""
    from cloud_server.app import create_app
    from fastapi.testclient import TestClient
    from apps.mobile.scripts.produce_staged_cli import run_produce_staged  # thin subprocess wrapper

    app = create_app(database_url=f"sqlite:///{tmp_path}/test.db")
    client = TestClient(app)

    # Seed alice; registries are stubbed to the six-tool default set via conftest.
    client.post("/users", json={"id": "alice", "display_name": "Alice"})

    # Step 1: baseline GET — all six enabled.
    r = client.get("/users/alice/tools")
    assert r.status_code == 200
    tools = r.json()["tools"]
    assert len(tools) == 6
    assert all(t["enabled"] for t in tools)

    # Step 2: toggle log_purchase_to_sheet off.
    r = client.put("/users/alice/tool-config",
                   json={"updates":[{"tool_name":"log_purchase_to_sheet","enabled":False}]})
    assert r.status_code == 200

    # Step 3: GET reflects the toggle.
    r = client.get("/users/alice/tools")
    tools = r.json()["tools"]
    by_name = {t["name"]: t for t in tools}
    assert by_name["log_purchase_to_sheet"]["enabled"] is False
    assert all(t["enabled"] for n, t in by_name.items() if n != "log_purchase_to_sheet")

    # Step 4: agent pipeline would exclude it.
    # Subprocess into the TS prompt-builder with the enabled-filtered tools + salmon transcript.
    enabled_tools = [t for t in tools if t["enabled"]]
    prompt_tool_names = run_produce_staged(
        enabled_tools=enabled_tools,
        transcript_fixture="server/tests/fixtures/salmon.jsonl",
    )
    assert "log_purchase_to_sheet" not in prompt_tool_names
    assert "check_local_inventory" in prompt_tool_names  # sanity: others still present
```

Single command, zero human input, no device. Subprocess into the WS-06 pipeline keeps the test authoritative against the real consumer code path.

---

## Regression hooks

Three hook surfaces codify the bidirectional coupling stated in the non-negotiable constraints.

### Hook 1 — Upstream: WS-10/11/12 tool metadata shape change → WS-13 tests fail

- U6 (unit) pins the exact six tool names. A rename or addition in the registries breaks it.
- U1 (unit) asserts every entry has exactly `{"name","kind","description","args_schema","enabled"}` keys. A new field on `ToolMetadata` from WS-10/11/12 propagates through the merge and breaks this.
- C4 (producer contract) uses a golden fixture. Any metadata shape change regenerates the fixture and the CI diff flags it for review.

The hook is implicit — it lives in the test assertions, not in a separate gate — and runs on every `pytest` invocation.

### Hook 2 — Downstream: WS-13 response shape change → WS-06/14/15/16 tests fail

- The committed fixture `packages/api-types/fixtures/tools_response_alice_default.json` is imported directly by WS-06's pipeline test, WS-14's screen test, WS-15's Storybook + page test, and WS-16's tool-config page test.
- When WS-13 regenerates the fixture (a developer explicitly runs `pytest --snapshot-update` or similar), every consumer's `pnpm test` fails on the next CI run because the fixture's byte content changed but their hand-authored expected values did not.
- CI step ordering: `pytest` regenerates → `pnpm --recursive test` runs against the regenerated fixture → consumer tests flag the drift.
- C7 (TS compile-time assertion against `z.infer`) also fires if a field disappears from the Zod schema.

### Hook 3 — WS-13 ↔ WS-04 DB schema coupling

- I1–I4 instantiate a real in-memory SQLite via WS-04's `create_app`. If WS-04 drops or renames a column on `user_tool_configs`, WS-13's merge query crashes and every integration test fails. No separate hook needed; the shared app factory is the coupling point.

### CI gate

A single `./scripts/ci.sh` runs `pytest cloud_server/tests/` + `pnpm --recursive test` in parallel. Failure on either side blocks merge. Any of the three hooks above manifests as a test failure in this gate.

---

## Autonomy notes

Everything in this plan runs in-process with no human and no hardware.

- **Runner:** `pytest` for all Python tests (unit, contract producer, integration, acceptance). `vitest` for TS unit/contract consumer tests. Both headless, both run in CI without a UI.
- **HTTP:** FastAPI `TestClient` (in-process, no network). No `uvicorn` started, no port binding.
- **DB:** SQLite `:memory:` via WS-04's `create_app(database_url=...)`. Each test gets a fresh DB. No fixture files, no cleanup.
- **Registries:** Stubbed at module level via `conftest.py` monkeypatch. WS-10/11/12 are not imported. A single `DEFAULT_REGISTRY_ROWS` constant in `cloud_server/tests/fixtures/tool_registry_default.py` is the source of truth for the six-tool set across every test file.
- **WS-06 subprocess:** The one cross-language integration (I3, acceptance) shells into a thin CLI at `apps/mobile/scripts/produce_staged_cli.ts` which runs in Node (not a simulator), takes JSON stdin, prints JSON stdout. Pure-function on top of the real `produceStagedCalls`. No Cactus runtime needed — the salmon fixture's heuristic primary path is sufficient for the exclusion assertion. If the subprocess is unavailable in the test environment (no Node), the test skips with a clear `pytest.skip("node not on PATH")` — CI always has Node, so this is a dev-machine convenience only.
- **No device:** iPhone, simulator, microphone, WebRTC, Cactus all absent from the test path. The contract with WS-06 is verified at the prompt-builder layer, one level above the model call.
- **Runtime:** Full suite target is <10s on a dev laptop. Pure-Python unit tests in the ms range; integration tests dominated by `TestClient` startup; subprocess adds ~300ms. Run in CI on every PR that touches `cloud_server/tools/`, `packages/api-types/src/tools.ts`, or `cloud_server/tests/fixtures/tool_registry_default.py`.
- **No flakiness surface:** No clocks, no network, no concurrency. SQLite in-memory is deterministic. Subprocess is the only source of external variance and it's a pure function.

Single CI command covers the whole workstream: `pytest cloud_server/tests/test_tool_catalog_merge.py cloud_server/tests/test_tools_endpoint_contract.py cloud_server/tests/test_ws13_ws04_integration.py cloud_server/tests/test_ws13_acceptance.py && pnpm --filter api-types test`.
