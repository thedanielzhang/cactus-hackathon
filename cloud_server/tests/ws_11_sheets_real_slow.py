"""WS-11 Tier-2 acceptance — real Google Sheets / Calendar smoke tests.

Marker: `slow`. **NOT** part of default regression — opt-in only:

    pytest cloud_server/tests/ws_11_sheets_real_slow.py -m slow -v

Required env (skipped otherwise):
  - `CACTUS_DEMO_SHEET_ID`     — demo Sheet ID.
  - `CACTUS_DEMO_SHEET_BEARER` — bearer token (service account or
                                 user) with Sheets write scope. Demo
                                 machine refreshes this manually.
  - `CACTUS_DEMO_CALENDAR_BEARER` — bearer with Calendar write scope.

These tests do NOT use `responses`; real HTTPS egress to Google.
"""

from __future__ import annotations

import os
import uuid

import pytest
import requests

from cloud_server.events.schemas import ToolResultPayload
from cloud_server.tools.direct import (
    create_google_calendar_event,
    log_purchase_to_sheet,
)


pytestmark = pytest.mark.slow


_SHEET_ID = os.getenv("CACTUS_DEMO_SHEET_ID")
_SHEET_BEARER = os.getenv("CACTUS_DEMO_SHEET_BEARER")
_CAL_BEARER = os.getenv("CACTUS_DEMO_CALENDAR_BEARER")


@pytest.mark.skipif(
    not (_SHEET_ID and _SHEET_BEARER),
    reason="CACTUS_DEMO_SHEET_ID + CACTUS_DEMO_SHEET_BEARER not set",
)
def test_log_purchase_appends_real_row_to_demo_sheet():
    log_purchase_to_sheet.set_http(requests.Session())
    log_purchase_to_sheet.set_sheets_access_token(_SHEET_BEARER)
    args = {
        "item": f"test-salmon-{uuid.uuid4().hex[:8]}",
        "qty": 1,
        "unit_price": 1,
    }

    import asyncio

    out = asyncio.run(
        log_purchase_to_sheet.handle(
            tool_name="log_purchase_to_sheet",
            call_id="real-slow-1",
            user_id="alice",
            args=args,
            conversation_context=None,
        )
    )
    assert isinstance(out, ToolResultPayload)
    assert out.status == "ok", out.summary


@pytest.mark.skipif(
    not _CAL_BEARER,
    reason="CACTUS_DEMO_CALENDAR_BEARER not set",
)
def test_create_calendar_event_real_slow():
    """Creates an event; does NOT delete it (manual cleanup)."""
    create_google_calendar_event.set_http(requests.Session())
    # Inject the bearer through the oauth.mint_google_access_token
    # path by monkey-patching for this single call.
    from cloud_server.tools.direct import oauth

    original_mint = oauth.mint_google_access_token
    oauth.mint_google_access_token = lambda user_id, **_: _CAL_BEARER  # type: ignore[assignment]
    try:
        import asyncio

        out = asyncio.run(
            create_google_calendar_event.handle(
                tool_name="create_google_calendar_event",
                call_id="real-slow-1",
                user_id="alice",
                args={
                    "title": f"WS-11 slow smoke {uuid.uuid4().hex[:8]}",
                    "start": "2099-04-19T10:00:00-07:00",
                    "end": "2099-04-19T10:30:00-07:00",
                },
                conversation_context=None,
            )
        )
    finally:
        oauth.mint_google_access_token = original_mint  # type: ignore[assignment]
    assert out.status == "ok", out.summary
