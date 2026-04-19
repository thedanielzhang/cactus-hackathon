"""Brief-named acceptance test alias.

The WS-11 brief acceptance command (workstreams.md §WS-11) is:

    pytest cloud_server/tests/test_oauth_flow.py

The actual tests live in `ws_11_oauth_flow.py` so they're picked up by
the `test-ws-11: pytest cloud_server/tests/ws_11_*.py` Makefile glob.
This module re-exports every test from there so the brief's exact
command path works unchanged.
"""

from __future__ import annotations

from cloud_server.tests.ws_11_oauth_flow import (  # noqa: F401
    test_full_consent_to_first_call_roundtrip,
    test_refresh_token_expired_returns_reauth_required_payload,
    test_service_account_sheets_write_does_not_consult_user_tokens,
)
