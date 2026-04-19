**Status:** done

# WS-13 — Tool catalog + per-user config (R-11)

Workstream lead: ws-lead-WS-13. R-ID: R-11. Phase: 1.2 complete.

## What shipped

Phase 1.1 (mocks-only) and Phase 1.2 (SQLite-backed merged view) both
landed. `GET /users/{user_id}/tools` serves the real per-user catalog
join: registry rows (WS-10 local + WS-11/WS-12 cloud) × `user_tool_configs`
(owned by WS-04, read-only from WS-13). Toggle + override semantics
honoured; unknown user 404s; response shape pinned by Zod and a golden
fixture shared with consumers WS-06/WS-14/WS-15/WS-16.

### Phase 1.2 additions (this session)

- `cloud_server/tools/catalog.py` — pure `merge_tools(registry_rows,
  config_rows)` subject under test for U1–U6. Defensive against
  malformed registry rows (logged + skipped) and orphan config rows
  (silently dropped).
- `cloud_server/catalog/db.py` — SQLite read helpers.
- `cloud_server/catalog/merged_view.py` rewritten — now reads via
  `set_db_connection_factory` seam; 404s on unknown `user_id`; honours
  `enabled=False` and `trigger_override`. Bare-router fallback preserved.
- `cloud_server/app.py` — `create_app` factory wiring schema + seeds
  + catalog router + DB connection injection.
- `cloud_server/tests/conftest.py` — autouse
  `reset_catalog_db_factory` fixture for hermetic DB injection.
- `packages/api-types/src/index.ts` re-export and `package.json`
  exports map for `./tools` + fixture path.
- `packages/api-types/fixtures/tools_response_alice_default.json` —
  golden fixture shared with consumers.
- Test suites ws_13_test_tool_catalog_merge / tools_endpoint_contract /
  ws04_integration / acceptance + consumer-side tools-response.contract.test.ts.
- `Makefile` `test-ws-13` target.

## Phase 1.1 contract surface (retained from session 2)

Concretely:

- **`cloud_server/catalog/__init__.py`** — package init, re-exports
  `register` + `router`.
- **`cloud_server/catalog/merged_view.py`** — FastAPI `APIRouter` exposing
  `GET /users/{user_id}/tools`. Returns the canonical six-tool default list
  (two local: `check_local_inventory`, `update_local_todo`; four cloud:
  `log_purchase_to_sheet`, `add_to_google_tasks`,
  `create_google_calendar_event`, `debug_oncall_issue`) with every entry
  `enabled: true` and `description` set from `default_description`. Response
  shape is exactly `{tools: [{name, kind, description, args_schema, enabled},
  ...]}` per workstreams.md §WS-13. `register(app)` mount helper.
- **Forward-compat registry merge** (in `merged_view.py`). Tries importing
  `cloud_server.tools.registry:TOOL_METADATA` (WS-11 / WS-12; already on
  disk) and a future `cloud_server.tools.local_registry:LOCAL_TOOL_METADATA`
  (WS-10 Python mirror). Any successful import overlays richer
  descriptions / args_schemas onto the hardcoded defaults. The set of tool
  NAMES stays pinned to the six defaults — registry rows outside the pinned
  set are ignored. In the mocks-only pass the hardcoded defaults are the
  source of truth.
- **`packages/api-types/src/tools.ts`** — new Zod schema + TS type
  (`ToolKindSchema`, `ToolArgsSchemaSchema`, `ToolCatalogEntrySchema`,
  `ToolsListResponseSchema`) for the response shape. Strict object schemas
  reject extra fields. Comment flags the DEC-001 delta (`kind` at catalog
  layer vs `tool_kind` at payload layer).
- **`cloud_server/tests/test_tools_catalog_stub.py`** — one pytest. Mounts
  router in a bare FastAPI app, asserts six entries, pinned key set, kind
  distribution 2 local / 4 cloud, and the canonical name set. Passes.

## Verification (session 3)

    make test-ws-13
      python -m pytest cloud_server/tests/ws_13_*.py \
                       cloud_server/tests/test_tools_catalog_stub.py -v
        => 21 passed, 1 skipped (I3 — WS-06 CLI not shipped) in 0.11s
      pnpm --filter @cactus/api-types test
        => 39 passed (4 new WS-13 contract tests + 35 pre-existing)

## Acceptance signal met

R-11 (workstreams.md §WS-13): toggle `log_purchase_to_sheet` off via
`PUT /users/alice/tool-config`; `GET /users/alice/tools` reflects it;
WS-06 agent pipeline excludes it on next call.

Covered by `ws_13_test_acceptance.py::test_r11_acceptance_toggle_off_excludes_from_agent_prompt`.
PUT is simulated via direct `INSERT OR REPLACE INTO user_tool_configs`
on `app.state.db` until WS-04's real PUT lands (swap-point is the
`_simulate_ws04_put` helper — single-line change per call site).
Restart-survival asserted by re-`create_app`ing against the same
on-disk SQLite file post-toggle.

## Decisions made this session

- **`kind` (not `tool_kind`) at catalog layer.** DEC-001 rename applies
  only to `ToolStagedPayload`; catalog response is not a payload.
- **`args_schema` permissive `Record<string, unknown>`.** Pass-through
  of registry schema; not a JSON-Schema AST validator.
- **`set_db_connection_factory` seam.** Avoids hard-coupling router to
  WS-04 create_app; bare router preserves Phase 1.1 mocks-only contract.
- **Permissive merge.** Malformed registry rows logged + skipped; orphan
  config rows silently dropped.

## Process hack (DEC-009)

WS-lead subagent runtime lacks the `Agent` dispatch tool. Per DEC-009,
lead authored production code, tests, Makefile, and fixtures directly.

## Deferred / non-blocking followups

- **I3 full subprocess.** Needs `apps/mobile/scripts/produce_staged_cli.ts`
  (WS-06 deliverable). I3-lite covers Python-side consumer-filter semantics.
- **Real WS-04 PUT round-trip.** Swap `_simulate_ws04_put` for
  `client.put(...)` when WS-04's `PUT /users/:id/tool-config` lands.
- **`tsc --noEmit` strict check.** Blocked by pre-existing `rootDir`
  config issue in `packages/api-types/tsconfig.json`; not WS-13. C7
  structural-equivalence asserted at vitest runtime instead.

## Escalations

None. All acceptance signals green, all hooks wired.
