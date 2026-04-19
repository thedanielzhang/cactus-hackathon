"""Smoke test for WS-13 `GET /users/{user_id}/tools` (mocks-only pass).

Guards:
  - Router mounts cleanly via `register(app)`.
  - Response body is JSON with exactly six entries.
  - Each entry has the pinned key set and both kinds are present.

Deeper coverage (unit `merge_tools`, contract C1-C5, integration
I1-I4, acceptance) lives in test-plan-design-ws-13.md and lands in
the Phase 1.2 impl pass.
"""

from __future__ import annotations

from fastapi import FastAPI
from fastapi.testclient import TestClient

from cloud_server.catalog import register


def test_get_user_tools_returns_six_default_entries() -> None:
    app = FastAPI()
    register(app)
    client = TestClient(app)

    response = client.get("/users/alice/tools")

    assert response.status_code == 200
    body = response.json()
    assert set(body.keys()) == {"tools"}

    tools = body["tools"]
    assert isinstance(tools, list)
    assert len(tools) == 6

    # Every entry has exactly the pinned key set.
    expected_keys = {"name", "kind", "description", "args_schema", "enabled"}
    for entry in tools:
        assert set(entry.keys()) == expected_keys, entry
        assert entry["enabled"] is True
        assert entry["kind"] in {"local", "cloud"}

    # Both kinds are represented: 2 local + 4 cloud per WS-13 spec.
    kinds = [entry["kind"] for entry in tools]
    assert kinds.count("local") == 2
    assert kinds.count("cloud") == 4

    # Canonical six names — regression trip-wire for accidental renames.
    expected_names = {
        "check_local_inventory",
        "update_local_todo",
        "log_purchase_to_sheet",
        "add_to_google_tasks",
        "create_google_calendar_event",
        "debug_oncall_issue",
    }
    assert {entry["name"] for entry in tools} == expected_names
