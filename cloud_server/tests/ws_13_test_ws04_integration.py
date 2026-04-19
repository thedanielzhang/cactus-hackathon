"""WS-13 ↔ WS-04 integration tests I1, I2, I3 (skipped), I4.

Spec: test-plan-design-ws-13.md §Integration tests.

Phase 1.2 caveat: WS-04's real `PUT /users/:id/tool-config` has not
landed yet (WS-04 is mocks-only — see worklog/WS-04/SUMMARY.md). To
honour the integration intent without blocking on a sibling WS, we
simulate the PUT by inserting/updating directly into the
`user_tool_configs` table on the same `app.state.db` connection. The
`GET /users/:id/tools` path is the real WS-13 code path.

When WS-04's PUT lands (Phase 1.2 follow-up), swap the direct INSERT
calls for `client.put("/users/alice/tool-config", json=...)` calls in
the helper at the top of this file. Test bodies stay untouched.

I3 (full agent-pipeline subprocess) is skipped — it requires
`apps/mobile/scripts/produce_staged_cli.ts` which is the WS-06 lead's
to ship. Marked with `pytest.mark.skip` so the gap is visible in CI.
"""

from __future__ import annotations

import sqlite3

import pytest
from fastapi.testclient import TestClient

from cloud_server.app import create_app


def _client() -> TestClient:
    app = create_app(
        database_url="sqlite:///:memory:",
        seed_demo=True,
        mount_inference=False,
    )
    return TestClient(app)


def _simulate_ws04_put(
    client: TestClient,
    user_id: str,
    updates: list[dict],
) -> None:
    """Stand-in for WS-04's `PUT /users/:id/tool-config`.

    `updates` is shaped like the WS-04 request body:
        [{"tool_name": ..., "enabled": ..., "trigger_override": ...}]
    """
    conn: sqlite3.Connection = client.app.state.db
    for u in updates:
        conn.execute(
            "INSERT OR REPLACE INTO user_tool_configs "
            "(user_id, tool_name, enabled, trigger_override) "
            "VALUES (?, ?, ?, ?)",
            (
                user_id,
                u["tool_name"],
                1 if u.get("enabled", True) else 0,
                u.get("trigger_override"),
            ),
        )
    conn.commit()


# --------------------------------------------------------------------
# I1 — Toggle-off round-trip
# --------------------------------------------------------------------


def test_i1_toggle_off_round_trip() -> None:
    client = _client()

    # baseline: 6 enabled
    r = client.get("/users/alice/tools")
    assert r.status_code == 200
    tools = r.json()["tools"]
    assert len(tools) == 6
    assert all(t["enabled"] for t in tools)

    # PUT (simulated): disable log_purchase_to_sheet
    _simulate_ws04_put(
        client,
        "alice",
        [{"tool_name": "log_purchase_to_sheet", "enabled": False}],
    )

    # GET reflects the toggle
    r = client.get("/users/alice/tools")
    assert r.status_code == 200
    by_name = {t["name"]: t for t in r.json()["tools"]}
    assert by_name["log_purchase_to_sheet"]["enabled"] is False
    for name, entry in by_name.items():
        if name != "log_purchase_to_sheet":
            assert entry["enabled"] is True
    assert len(r.json()["tools"]) == 6


# --------------------------------------------------------------------
# I2 — Toggle-on round-trip (re-enable; updates row, doesn't double-insert)
# --------------------------------------------------------------------


def test_i2_toggle_on_round_trip() -> None:
    client = _client()

    # Disable, then re-enable.
    _simulate_ws04_put(
        client,
        "alice",
        [{"tool_name": "log_purchase_to_sheet", "enabled": False}],
    )
    _simulate_ws04_put(
        client,
        "alice",
        [{"tool_name": "log_purchase_to_sheet", "enabled": True}],
    )

    r = client.get("/users/alice/tools")
    by_name = {t["name"]: t for t in r.json()["tools"]}
    assert by_name["log_purchase_to_sheet"]["enabled"] is True

    # And only one row in the table — INSERT OR REPLACE updates in place.
    conn: sqlite3.Connection = client.app.state.db
    cur = conn.execute(
        "SELECT COUNT(*) FROM user_tool_configs "
        "WHERE user_id = ? AND tool_name = ?",
        ("alice", "log_purchase_to_sheet"),
    )
    (count,) = cur.fetchone()
    assert count == 1


# --------------------------------------------------------------------
# I3 — Trigger override propagates to agent pipeline (skipped)
# --------------------------------------------------------------------


@pytest.mark.skip(
    reason=(
        "I3 requires apps/mobile/scripts/produce_staged_cli.ts (WS-06 "
        "deliverable) and a Node subprocess hop. Skipped until WS-06 "
        "ships the CLI; the Python-side trigger_override semantics are "
        "fully covered by U3 + C3 + I3-lite below."
    )
)
def test_i3_trigger_override_propagates_to_agent_pipeline() -> None:
    pass


def test_i3_lite_disabled_tool_filtered_when_consumer_filters_by_enabled() -> None:
    """Stand-in for I3 step 5(a): the response is filterable by `enabled`.

    WS-06's `produceStagedCalls` consumes `tools.filter(t => t.enabled)`
    — this test asserts the WS-13 wire shape supports that filter
    by exposing a stable `enabled` flag.
    """
    client = _client()
    _simulate_ws04_put(
        client,
        "alice",
        [
            {"tool_name": "log_purchase_to_sheet", "enabled": False},
            {
                "tool_name": "check_local_inventory",
                "enabled": True,
                "trigger_override": "Check the walk-in freezer for...",
            },
        ],
    )
    r = client.get("/users/alice/tools")
    tools = r.json()["tools"]
    enabled = [t for t in tools if t["enabled"]]

    enabled_names = {t["name"] for t in enabled}
    assert "log_purchase_to_sheet" not in enabled_names
    assert "check_local_inventory" in enabled_names

    # And the override description survives the filter.
    by_name = {t["name"]: t for t in enabled}
    assert (
        by_name["check_local_inventory"]["description"]
        == "Check the walk-in freezer for..."
    )


# --------------------------------------------------------------------
# I4 — Unknown user 404 through the full SQLite stack
# --------------------------------------------------------------------


def test_i4_unknown_user_returns_404_through_real_sqlite() -> None:
    client = _client()
    r = client.get("/users/ghost/tools")
    assert r.status_code == 404
    assert r.json() == {"detail": "user not found"}
