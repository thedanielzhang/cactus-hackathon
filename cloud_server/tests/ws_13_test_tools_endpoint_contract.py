"""WS-13 contract tests C1-C5 — `GET /users/{user_id}/tools`.

Spec: test-plan-design-ws-13.md §Contract tests (producer side).

Use FastAPI TestClient against `cloud_server.app.create_app(...)` with
in-memory SQLite. Because WS-04's real `PUT /users/:id/tool-config`
hasn't shipped yet, we simulate the toggle by directly inserting into
`user_tool_configs` via the app's connection (`app.state.db`). When
WS-04 ships PUT, the integration tests in `ws_13_test_ws04_integration.py`
exercise the real round-trip.

C4 (golden fixture parity) is asserted both server-side here and
TS-side in `packages/api-types/tests/tools-response.contract.test.ts`.
"""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from cloud_server.app import create_app

# --------------------------------------------------------------------
# Helpers
# --------------------------------------------------------------------


def _client() -> TestClient:
    app = create_app(
        database_url="sqlite:///:memory:",
        seed_demo=True,
        mount_inference=False,
    )
    return TestClient(app)


def _client_with_seed(seed_user_tool_configs: list[tuple]) -> TestClient:
    """Build a fresh app and insert the given config rows for alice."""
    app = create_app(
        database_url="sqlite:///:memory:",
        seed_demo=True,
        mount_inference=False,
    )
    conn: sqlite3.Connection = app.state.db
    for row in seed_user_tool_configs:
        conn.execute(
            "INSERT OR REPLACE INTO user_tool_configs "
            "(user_id, tool_name, enabled, trigger_override) "
            "VALUES (?, ?, ?, ?)",
            row,
        )
    conn.commit()
    return TestClient(app)


# --------------------------------------------------------------------
# C1 — Default state round-trip
# --------------------------------------------------------------------


def test_c1_default_state_round_trip() -> None:
    client = _client()
    r = client.get("/users/alice/tools")
    assert r.status_code == 200, r.text
    body = r.json()
    assert set(body.keys()) == {"tools"}
    tools = body["tools"]
    assert len(tools) == 6
    for entry in tools:
        assert set(entry.keys()) == {
            "name",
            "kind",
            "description",
            "args_schema",
            "enabled",
        }
        assert entry["enabled"] is True
        assert entry["kind"] in {"local", "cloud"}

    names = {t["name"] for t in tools}
    assert names == {
        "check_local_inventory",
        "update_local_todo",
        "log_purchase_to_sheet",
        "add_to_google_tasks",
        "create_google_calendar_event",
        "debug_oncall_issue",
    }


# --------------------------------------------------------------------
# C2 — Toggle (simulated WS-04 PUT) reflects in WS-13 GET
# --------------------------------------------------------------------


def test_c2_toggle_off_reflects_in_get() -> None:
    client = _client_with_seed(
        [("alice", "log_purchase_to_sheet", 0, None)]
    )
    r = client.get("/users/alice/tools")
    assert r.status_code == 200
    by_name = {t["name"]: t for t in r.json()["tools"]}

    assert by_name["log_purchase_to_sheet"]["enabled"] is False
    for name, entry in by_name.items():
        if name != "log_purchase_to_sheet":
            assert entry["enabled"] is True

    # Entry count unchanged — disabled tool still present.
    assert len(r.json()["tools"]) == 6


# --------------------------------------------------------------------
# C3 — Trigger override reflects in description
# --------------------------------------------------------------------


def test_c3_trigger_override_reflects_in_description() -> None:
    client = _client_with_seed(
        [
            (
                "alice",
                "check_local_inventory",
                1,
                "Check the walk-in freezer for...",
            )
        ]
    )
    r = client.get("/users/alice/tools")
    assert r.status_code == 200
    by_name = {t["name"]: t for t in r.json()["tools"]}
    assert (
        by_name["check_local_inventory"]["description"]
        == "Check the walk-in freezer for..."
    )

    # Other descriptions unchanged — they should still match whatever
    # the registry overlay supplies (WS-11 provides a richer description
    # for log_purchase_to_sheet than the hardcoded default). The
    # assertion is "no override → not the trigger_override string,"
    # not byte-equality with the default — that pin is C4's job.
    assert (
        by_name["log_purchase_to_sheet"]["description"]
        != "Check the walk-in freezer for..."
    )
    assert (
        "purchase row" in by_name["log_purchase_to_sheet"]["description"]
    )


# --------------------------------------------------------------------
# C4 — Response shape schema pin (golden fixture)
# --------------------------------------------------------------------


GOLDEN_FIXTURE_PATH = (
    Path(__file__).resolve().parent.parent.parent
    / "packages"
    / "api-types"
    / "fixtures"
    / "tools_response_alice_default.json"
)


@pytest.mark.skipif(
    not GOLDEN_FIXTURE_PATH.exists(),
    reason="golden fixture not yet emitted",
)
def test_c4_response_matches_golden_fixture() -> None:
    client = _client()
    r = client.get("/users/alice/tools")
    actual = r.json()

    expected = json.loads(GOLDEN_FIXTURE_PATH.read_text())

    # Keys at every level match.
    assert set(actual.keys()) == set(expected.keys())
    assert len(actual["tools"]) == len(expected["tools"])

    # Sort by name on both sides for stable comparison.
    a_sorted = sorted(actual["tools"], key=lambda t: t["name"])
    e_sorted = sorted(expected["tools"], key=lambda t: t["name"])

    for a, e in zip(a_sorted, e_sorted):
        assert a == e, f"mismatch on {a['name']}"


# --------------------------------------------------------------------
# C5 — Unknown user returns 404
# --------------------------------------------------------------------


def test_c5_unknown_user_returns_404() -> None:
    client = _client()
    r = client.get("/users/nobody/tools")
    assert r.status_code == 404
    assert r.json() == {"detail": "user not found"}
