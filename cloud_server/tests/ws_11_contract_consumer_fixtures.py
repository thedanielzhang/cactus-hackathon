"""WS-11 producer regression — replay consumer-recorded request bodies.

Tracks `test-plan-design-ws-11.md §Contract tests § Consumer-side
contracts`. WS-09 / WS-14 / WS-15 ship JSON request bodies they emit
under `packages/api-types/fixtures/tools-invoke-consumer/*.json`; this
test replays each one against the live router. Tests skip when the
fixture isn't on disk yet (consumer hasn't shipped) — documented as a
coverage gap in `worklog/WS-11/SUMMARY.md`.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
import responses

from cloud_server.events.schemas import ToolResultPayload


_FIXTURE_DIR = (
    Path(__file__).resolve().parents[2]
    / "packages"
    / "api-types"
    / "fixtures"
    / "tools-invoke-consumer"
)


def _load(name: str) -> dict | None:
    p = _FIXTURE_DIR / name
    if not p.exists():
        return None
    return json.loads(p.read_text(encoding="utf-8"))


@pytest.mark.parametrize(
    "fixture_name,tool_name",
    [
        ("ws09.request.json", "log_purchase_to_sheet"),
        ("ws14.request.json", "log_purchase_to_sheet"),
        ("ws15.request.json", "log_purchase_to_sheet"),
    ],
)
def test_consumer_request_fixture_accepted_by_router(
    fixture_name, tool_name, ws11_client, responses_mock
):
    body = _load(fixture_name)
    if body is None:
        pytest.skip(f"consumer fixture {fixture_name} not on disk")
    # Mock the Sheets endpoint (this is the most-targeted tool by
    # consumers; if a future fixture exercises a different tool the
    # parametrize tuple should change).
    responses_mock.add(
        responses.POST,
        (
            "https://sheets.googleapis.com/v4/spreadsheets/"
            "demo-sheet-id/values/Sheet1!A:D:append"
        ),
        json={"updates": {"updatedRange": "Sheet1!A1:D1", "updatedRows": 1}},
        status=200,
        match_querystring=False,
    )
    invoke_body = body.get("body") or body
    r = ws11_client.post(
        f"/tools/{body.get('tool', tool_name)}/invoke",
        json=invoke_body,
    )
    # The router MUST accept the body — 422 means contract drifted.
    assert r.status_code == 200, (
        f"router rejected consumer fixture {fixture_name}: "
        f"{r.status_code} {r.text}"
    )
    ToolResultPayload.model_validate(r.json())
