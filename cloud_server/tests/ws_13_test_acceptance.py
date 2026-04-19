"""WS-13 R-11 acceptance test.

Acceptance signal (workstreams.md §WS-13):

    Toggle `log_purchase_to_sheet` off via `PUT /users/alice/tool-config`
    (WS-04); `GET /users/alice/tools` reflects it; WS-06 agent pipeline
    excludes it on next call.

Phase 1.2 caveat: WS-04's PUT is mocks-only and WS-06's agent pipeline
CLI doesn't exist yet. We exercise the in-Python equivalent of every
step:

  1. Seed alice (`create_app(seed_demo=True)`).
  2. Toggle off via direct INSERT into `user_tool_configs` (stand-in
     for WS-04's PUT body `{updates:[{tool_name, enabled:false}]}`).
  3. Assert `GET /users/alice/tools` reflects `enabled=False`.
  4. Filter `tools` to `enabled` ones (the same filter WS-06's
     `produceStagedCalls` applies) and assert
     `log_purchase_to_sheet` is excluded.

When WS-04's PUT and the WS-06 produce-staged subprocess CLI ship,
upgrade step 2 to `client.put(...)` and step 4 to a real subprocess
call. The shape of the test (and the assertions) stays unchanged.
"""

from __future__ import annotations

import sqlite3

from fastapi.testclient import TestClient

from cloud_server.app import create_app


def test_r11_acceptance_toggle_off_excludes_from_agent_prompt(tmp_path) -> None:
    """R-11 acceptance: toggle off → GET reflects → agent pipeline excludes."""
    db_path = tmp_path / "test.db"
    app = create_app(
        database_url=f"sqlite:///{db_path}",
        seed_demo=True,
        mount_inference=False,
    )
    client = TestClient(app)

    # Step 1: baseline — all six enabled.
    r = client.get("/users/alice/tools")
    assert r.status_code == 200, r.text
    tools = r.json()["tools"]
    assert len(tools) == 6
    assert all(t["enabled"] for t in tools)

    # Step 2: toggle log_purchase_to_sheet off.
    # (Stand-in for WS-04's PUT — see file docstring.)
    conn: sqlite3.Connection = app.state.db
    conn.execute(
        "INSERT OR REPLACE INTO user_tool_configs "
        "(user_id, tool_name, enabled, trigger_override) VALUES (?, ?, ?, ?)",
        ("alice", "log_purchase_to_sheet", 0, None),
    )
    conn.commit()

    # Step 3: GET reflects the toggle.
    r = client.get("/users/alice/tools")
    assert r.status_code == 200
    tools = r.json()["tools"]
    by_name = {t["name"]: t for t in tools}
    assert by_name["log_purchase_to_sheet"]["enabled"] is False
    assert all(
        t["enabled"]
        for n, t in by_name.items()
        if n != "log_purchase_to_sheet"
    )

    # Step 4: agent pipeline (modelled by `tools.filter(t => t.enabled)`)
    # would exclude log_purchase_to_sheet.
    enabled_tools = [t for t in tools if t["enabled"]]
    enabled_names = {t["name"] for t in enabled_tools}
    assert "log_purchase_to_sheet" not in enabled_names
    assert "check_local_inventory" in enabled_names  # sanity: others remain

    # Step 5: db round-trip survives a fresh app pointed at the same file.
    # Catches "PUT didn't actually persist" bugs that an in-memory db
    # would mask.
    app2 = create_app(
        database_url=f"sqlite:///{db_path}",
        seed_demo=False,
        mount_inference=False,
    )
    client2 = TestClient(app2)
    r2 = client2.get("/users/alice/tools")
    by_name2 = {t["name"]: t for t in r2.json()["tools"]}
    assert by_name2["log_purchase_to_sheet"]["enabled"] is False
