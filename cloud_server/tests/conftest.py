"""Shared pytest fixtures for cloud_server tests.

  - `reset_catalog_db_factory` (autouse, WS-13): clears the WS-13
    catalog's module-level connection factory between tests.
  - `reset_tools_registry` (autouse, WS-11/12): wipes
    `cloud_server.tools.registry.HANDLERS` between tests so reach
    test starts from a clean handler set; we then re-register the
    real WS-12 handler if the test imports `cloud_server.tools.reasoning`.
  - `register_ws11_handlers` (autouse, WS-11): re-registers all WS-11
    direct-API tool handlers AFTER `reset_tools_registry` clears the
    dict, so contract / integration / acceptance tests see a populated
    handler set without each test calling `register_handlers()` itself.
  - `reset_ws11_module_state` (autouse, WS-11): re-installs default
    in-memory repo + fresh requests sessions on the WS-11 modules.
  - `responses_mock` (WS-11): activated `responses.RequestsMock` with
    every WS-11 module's HTTP session pre-wired into it.
  - `oauth_repo` (WS-11): in-memory `UserGoogleTokensRepo` with
    Alice + Bob known.
  - `ws11_app`, `ws11_client` (WS-11): bare FastAPI app + TestClient
    with the stub + oauth routers mounted.
  - `sqlite_with_schema` (WS-11 × WS-04): tmp-file SQLite with WS-04's
    `schema.sql` applied + Alice/Bob seeded.
  - `fake_claude_runtime` (WS-12): canned `AgentRuntime` for default
    regression. No real Claude calls.
  - `fake_workflow_runner` (WS-12): `DefaultWorkflowRunner` backed by
    the fake runtime, with the canonical resolver-key map.
  - `cloud_tool_router_app` (WS-12): FastAPI app with WS-11's router
    and WS-12's handler registered against the fake runner.
"""

from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Iterator

import pytest
import requests

from cloud_server.catalog import set_db_connection_factory


@pytest.fixture(autouse=True)
def reset_catalog_db_factory():
    """Wipe the WS-13 catalog DB factory at start + end of each test."""
    set_db_connection_factory(None)
    yield
    set_db_connection_factory(None)


@pytest.fixture(autouse=True)
def reset_tools_registry():
    """Wipe `cloud_server.tools.registry.HANDLERS` around each test.

    Some tests register their own handler against WS-11's router; we
    don't want that registration to leak into the next test (the
    registry's `register_handler` raises ValueError on duplicate
    registration).
    """
    from cloud_server.tools.registry import HANDLERS

    HANDLERS.clear()
    yield
    HANDLERS.clear()


# --------------------------------------------------------------------
# WS-11 fixtures
# --------------------------------------------------------------------


@pytest.fixture(autouse=True)
def register_ws11_handlers(reset_tools_registry):
    """Re-register WS-11 handlers AFTER `reset_tools_registry` clears.

    The dependency on `reset_tools_registry` enforces fixture ordering
    (this fixture's setup runs after the registry is cleared). Tests
    that explicitly want NO handlers registered can pop them inside
    the test body.
    """
    from cloud_server.tools.direct import register_handlers

    register_handlers()
    yield


@pytest.fixture(autouse=True)
def reset_ws11_module_state():
    """Reset WS-11 module singletons (repo, http session, settings).

    Re-installs an in-memory repo with Alice + Bob pre-known and a
    fresh `requests.Session()` on every WS-11 module that holds one.
    Tests that need pre-seeded refresh tokens add them to the repo
    in their own body (see `oauth_repo` fixture for direct access).
    """
    from cloud_server.tools.direct import (
        add_to_google_tasks,
        create_google_calendar_event,
        log_purchase_to_sheet,
        oauth,
    )

    oauth.set_repo(
        oauth.InMemoryUserGoogleTokensRepo(known_users=("alice", "bob"))
    )
    oauth.set_http(requests.Session())
    oauth.set_settings(oauth.OAuthSettings.from_env())
    log_purchase_to_sheet.set_http(requests.Session())
    log_purchase_to_sheet.set_sheets_access_token("fake-service-account-token")
    add_to_google_tasks.set_http(requests.Session())
    create_google_calendar_event.set_http(requests.Session())
    yield


@pytest.fixture
def responses_mock():
    """Yield an activated `responses.RequestsMock` patched into all
    WS-11 HTTP sessions.

    `responses` patches `requests.adapters.HTTPAdapter.send` globally
    while the context is active, so any `requests.Session()` created
    inside the `with` block (or outside but used inside) is mocked.
    To make this work for the WS-11 module-level sessions that were
    constructed outside the context, we re-install fresh sessions
    inside the context.
    """
    import responses as _responses

    from cloud_server.tools.direct import (
        add_to_google_tasks,
        create_google_calendar_event,
        log_purchase_to_sheet,
        oauth,
    )

    with _responses.RequestsMock(
        assert_all_requests_are_fired=False
    ) as rsps:
        new_session = requests.Session()
        oauth.set_http(new_session)
        log_purchase_to_sheet.set_http(new_session)
        add_to_google_tasks.set_http(new_session)
        create_google_calendar_event.set_http(new_session)
        yield rsps


@pytest.fixture
def oauth_repo():
    """A fresh in-memory repo. Alice + Bob pre-known; no tokens stored."""
    from cloud_server.tools.direct import oauth

    repo = oauth.InMemoryUserGoogleTokensRepo(known_users=("alice", "bob"))
    oauth.set_repo(repo)
    return repo


@pytest.fixture
def ws11_app():
    """Bare FastAPI app with WS-11 routers mounted. No SQLite."""
    from fastapi import FastAPI

    from cloud_server.tools import direct

    app = FastAPI()
    direct.register_routers(app)
    return app


@pytest.fixture
def ws11_client(ws11_app):
    """TestClient for the WS-11 app fixture."""
    from fastapi.testclient import TestClient

    return TestClient(ws11_app)


@pytest.fixture
def sqlite_with_schema(tmp_path) -> Iterator[sqlite3.Connection]:
    """Open a tmp-file SQLite, exec WS-04's schema.sql, seed Alice+Bob.

    `check_same_thread=False` is required because FastAPI TestClient
    dispatches the request to an `anyio` worker thread while the test
    body itself owns the fixture's connection on the main thread. With
    SQLite's default thread-affinity, the handler's `.execute()` would
    raise `ProgrammingError`. Our tests are serial and each test gets
    its own tmp file, so disabling the check is safe.
    """
    db_path = tmp_path / "test.db"
    conn = sqlite3.connect(str(db_path), check_same_thread=False)
    conn.execute("PRAGMA foreign_keys = ON")
    schema_path = (
        Path(__file__).resolve().parents[1] / "db" / "schema.sql"
    )
    conn.executescript(schema_path.read_text(encoding="utf-8"))
    conn.execute(
        "INSERT INTO users (id, display_name) VALUES (?, ?)",
        ("alice", "Alice"),
    )
    conn.execute(
        "INSERT INTO users (id, display_name) VALUES (?, ?)",
        ("bob", "Bob"),
    )
    conn.commit()
    yield conn
    conn.close()


# --------------------------------------------------------------------
# WS-12 fixtures
# --------------------------------------------------------------------


CLAUDE_FIXTURES_DIR = (
    Path(__file__).parent / "fixtures" / "claude_workflow"
)


@pytest.fixture
def fake_claude_runtime():
    """Canned AgentRuntime loaded from `tests/fixtures/claude_workflow/`."""
    from cloud_server.tests.fakes.fake_claude_runtime import (
        FakeClaudeAgentRuntime,
    )

    return FakeClaudeAgentRuntime.from_fixture_dir(CLAUDE_FIXTURES_DIR)


@pytest.fixture
def fake_workflow_runner(fake_claude_runtime):
    """`DefaultWorkflowRunner` with the fake runtime under `agent.claude`.

    `agent.codex` is left unset on purpose — the WS-12 workflow only
    calls the claude resolver, so any unintended codex call should
    raise `ResolutionError`. Tests asserting on multi-runtime resolution
    can build their own runner.
    """
    from cloud_server.tools.reasoning.runner_factory import (
        make_cloud_workflow_runner,
    )

    return make_cloud_workflow_runner(
        runtime_overrides={"agent.claude": fake_claude_runtime},
    )


@pytest.fixture
def cloud_tool_router_app(fake_workflow_runner):
    """FastAPI app with WS-11's router + WS-12 handler bound to fake runner."""
    from fastapi import FastAPI

    from cloud_server.tools.direct.stub import register
    from cloud_server.tools.reasoning.handler import (
        TOOL_NAME,
        make_debug_oncall_issue_handler,
    )
    from cloud_server.tools.registry import register_handler

    app = FastAPI()
    register(app)
    register_handler(
        TOOL_NAME,
        make_debug_oncall_issue_handler(runner=fake_workflow_runner),
    )
    return app
