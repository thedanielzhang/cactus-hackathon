"""Direct-API cloud tool handlers (WS-11, R-10 direct half).

Phase 1.2 (impl-and-verify, this pass):
  - `stub.py`               — owns `POST /tools/{tool_name}/invoke`
                              router. Falls back to canned response for
                              tools without registered handlers.
  - `oauth.py`              — real OAuth flow (HMAC state, code exchange,
                              refresh-token mint). Replaces `oauth_stub`.
  - `oauth_stub.py`         — kept on disk for parity with the Phase 1.1
                              SUMMARY but no longer mounted. Removed in a
                              follow-up cleanup.
  - `sqlite_repo.py`        — SQLite-backed `UserGoogleTokensRepo` impl
                              against WS-04's `user_google_tokens` table.
  - `log_purchase_to_sheet.py`,
    `add_to_google_tasks.py`,
    `create_google_calendar_event.py`
                            — one handler per direct-API tool. Each
                              self-registers via
                              `registry.register_handler` on import.

Mount sites:
  - `register_routers(app)` mounts `stub.router` + `oauth.router` AND
    re-registers all WS-11 tool handlers. `app.create_app` (WS-04 /
    WS-01 own that file) calls this.
  - `register_handlers()` is exposed for callers (tests, dev scripts)
    that want to populate the handler dict without mounting routes.

Note: registration is NOT a module-import side effect. The shared
`cloud_server.tools.registry.HANDLERS` dict is cleared between tests
by the autouse `reset_tools_registry` fixture in conftest.py, and
silent re-registration on every import would mask state leaks.
Callers register explicitly.

Hackathon-realism note (per team-lead WS-11 brief):
  Real Google OAuth credentials may be unavailable on the demo machine
  on demo morning. The handlers + OAuth flow are fully exercisable via
  `responses`-mocked Google endpoints in the unit / contract / OAuth-
  flow test suites. The named brief acceptance test
  `cloud_server/tests/ws_11_oauth_flow.py` is mocks-only by design (per
  test-plan-design-ws-11.md §Acceptance Tier 1). The `slow`-marked Tier
  2 tests against a real demo Sheet only run when
  `CACTUS_DEMO_SHEET_ID` is set.
"""

from __future__ import annotations

from fastapi import FastAPI

from . import (  # noqa: F401  — re-exports for typed callers
    add_to_google_tasks,
    create_google_calendar_event,
    log_purchase_to_sheet,
    oauth,
    stub,
)


# ---------------------------------------------------------------------
# Handler registration helper (explicit; NOT a module-import side
# effect — see module docstring)
# ---------------------------------------------------------------------


def register_handlers() -> None:
    """Idempotently register all WS-11 tool handlers."""
    log_purchase_to_sheet.register()
    add_to_google_tasks.register()
    create_google_calendar_event.register()


# ---------------------------------------------------------------------
# Mount helper for `app.create_app`
# ---------------------------------------------------------------------


def register_routers(app: FastAPI) -> None:
    """Mount the WS-11 router set on `app` + register handlers.

    Idempotent: re-mounting on the same app is a no-op (FastAPI
    tolerates duplicate `include_router`); re-registering handlers is
    a no-op (`register_handler` skips when already present).
    """
    register_handlers()
    stub.register(app)
    oauth.register(app)


__all__ = [
    "add_to_google_tasks",
    "create_google_calendar_event",
    "log_purchase_to_sheet",
    "oauth",
    "register_handlers",
    "register_routers",
    "stub",
]
