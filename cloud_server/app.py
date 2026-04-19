"""FastAPI app factory.

Convenience entry point for tests + integration runs. Wires the
WS-04 schema, the WS-13 catalog router (DB-backed), the WS-07
inference router, and (when the respective routers exist) any other
workstream's mount helpers.

Phase 1.2 (current pass): the WS-13 and WS-07 leads are the consumers.
The factory here:

  1. Opens a SQLite connection at `database_url` (uri form, e.g.
     `sqlite:///:memory:` or `sqlite:////tmp/foo.db`).
  2. Applies `cloud_server/db/schema.sql` (WS-04 schema).
  3. Optionally seeds Alice + Bob via `cloud_server.db.seeds.seed_demo_data`
     when `seed_demo=True`.
  4. Mounts the WS-13 router (`cloud_server.catalog.register`) and
     wires its connection-factory at the same time so the endpoint
     reads from this app's SQLite.
  5. Mounts the WS-07 inference router (`cloud_server.inference.router.register`)
     with stub or real engines selected via `CACTUS_HACK_USE_STUB` env
     var (default stub). A fresh `InMemoryEventLog` (WS-01 stub) is
     instantiated per app so the streaming-STT finalization path has
     a sink to append `UtterancePayload` envelopes into.

WS-04's REST stub is mounted via `cloud_server.rest.register` only
when `mount_rest=True` (default off — WS-04 is mocks-only and the
stub returns hardcoded fixtures, not the live SQLite). Once WS-04
ships its real persistence layer, flip the default.

The connection model is single-shared-connection per app: one
`sqlite3.Connection` for the lifetime of the app. Tests typically
spin up a fresh `create_app(...)` per test. For production this would
need a pool, but that's out of scope for the hackathon.

Usage:

    from cloud_server.app import create_app
    from fastapi.testclient import TestClient

    app = create_app(database_url="sqlite:///:memory:", seed_demo=True)
    client = TestClient(app)
    r = client.get("/users/alice/tools")
    r = client.post("/infer/llm", json=...)   # WS-07 stub engine
"""

from __future__ import annotations

import os
import sqlite3
from pathlib import Path
from typing import Optional

from fastapi import FastAPI

from cloud_server.catalog import register as register_catalog
from cloud_server.catalog import set_db_connection_factory
from cloud_server.db.seeds import seed_demo_data
from cloud_server.events import EventLogProtocol, InMemoryEventLog
from cloud_server.inference.engine import (
    LlmEngine,
    SttEngine,
    StubLlmEngine,
    StubSttEngine,
)
from cloud_server.inference.router import register as register_inference

_SCHEMA_SQL_PATH = Path(__file__).parent / "db" / "schema.sql"


def _open_connection(database_url: str) -> sqlite3.Connection:
    """Open a SQLite connection from a `sqlite:///` URL.

    Accepts:
      - `sqlite:///:memory:`  → in-memory DB (per-process).
      - `sqlite:////absolute/path.db`
      - `sqlite:///relative/path.db`

    Returns a connection with `Row` factory set so column-name access
    works in WS-13's DB helpers.
    """
    if database_url.startswith("sqlite:///"):
        path = database_url[len("sqlite:///") :]
    elif database_url.startswith("sqlite://"):
        path = database_url[len("sqlite://") :]
    else:
        raise ValueError(
            f"unsupported database_url scheme: {database_url!r} "
            "(expected sqlite:// or sqlite:///)"
        )

    if path == ":memory:" or path == "":
        target = ":memory:"
    else:
        target = path

    # check_same_thread=False because TestClient runs the request on
    # a different thread than the one that created the app.
    conn = sqlite3.connect(target, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def _apply_schema(conn: sqlite3.Connection) -> None:
    sql = _SCHEMA_SQL_PATH.read_text()
    conn.executescript(sql)
    conn.commit()


def _stub_mode() -> bool:
    """Return True iff `CACTUS_HACK_USE_STUB` indicates stub engines.

    Default = True (stub) so a fresh checkout boots end-to-end without
    cactus dylib + model weights. Setting `CACTUS_HACK_USE_STUB=0`
    is the explicit opt-in for real engines (Phase-1.2+ wiring).
    """
    raw = os.environ.get("CACTUS_HACK_USE_STUB", "1").strip().lower()
    return raw in ("1", "true", "yes", "on")


def _build_real_llm_engine() -> LlmEngine:
    """Construct the real `CactusLlmEngine` (DEC-024 remediation #2).

    Eagerly warms the Cactus dylib at construction (~500ms on this
    laptop) so the first `/infer/llm` request only pays inference
    latency. Holds a global `asyncio.Lock` for serialization (the
    Cactus C ABI is not re-entrant).

    Falls back to the stub on any wiring failure (missing weights,
    dylib load error, etc.) so the app boot is never blocked by
    inference infra. The error is logged; callers can opt into hard
    failure by setting `CACTUS_HACK_USE_STUB=1`.
    """
    from cloud_server.inference.real_engines import CactusLlmEngine

    return CactusLlmEngine()


def _build_real_stt_engine() -> SttEngine:
    """Construct the real `MoonshineSttEngine` (DEC-024 remediation #2).

    Loads the Moonshine-base ONNX encoder + decoder graphs from the
    in-tree weights dir. Engine init is eager so the FastAPI lifespan
    absorbs the cold-load cost (~1-2s on this laptop).
    """
    from cloud_server.inference.real_engines import MoonshineSttEngine

    return MoonshineSttEngine()


def create_app(
    *,
    database_url: str = "sqlite:///:memory:",
    seed_demo: bool = True,
    mount_rest: bool = True,
    mount_inference: bool = True,
    existing_connection: Optional[sqlite3.Connection] = None,
    llm_engine: Optional[LlmEngine] = None,
    stt_engine: Optional[SttEngine] = None,
    event_log: Optional[EventLogProtocol] = None,
    google_client_id: Optional[str] = None,
    google_client_secret: Optional[str] = None,
    google_redirect_uri: Optional[str] = None,
) -> FastAPI:
    """Construct a FastAPI app with WS-13 + WS-07 wired against a SQLite DB.

    Parameters
    ----------
    database_url:
        SQLite URL. Defaults to in-memory.
    seed_demo:
        When True, calls `seed_demo_data(conn)` after applying the
        schema (Alice + Bob users + reciprocal contacts).
    mount_rest:
        When True, also mounts the WS-04 REST stub router. Off by
        default because that router is hardcoded fixtures, not live
        SQLite — leaving it off keeps the app's surface coherent
        (every endpoint reads from the same DB).
    mount_inference:
        When True (default), mount WS-07's `/infer/llm`,
        `/infer/stt`, `/infer/stt/ws` routes with stub or real
        engines per `CACTUS_HACK_USE_STUB`.
    existing_connection:
        When provided, skip the connect / schema / seed steps and use
        this connection directly. Lets a test wire its own pre-seeded
        DB without `create_app` mutating it.
    llm_engine, stt_engine, event_log:
        WS-07 injection points. When None, the factory creates a
        `StubLlmEngine` / `StubSttEngine` / `InMemoryEventLog` (or
        the real engines once Phase-1.2 wires them).
    """
    if existing_connection is not None:
        conn = existing_connection
    else:
        conn = _open_connection(database_url)
        _apply_schema(conn)
        if seed_demo:
            seed_demo_data(conn)
            conn.commit()

    app = FastAPI()
    register_catalog(app)

    # Wire the WS-13 connection factory to this app's connection.
    # Single-connection-per-app — every request reuses the same handle.
    set_db_connection_factory(lambda: conn)

    if mount_rest:
        # Optional WS-04 stub router for hand-rolled curl tests.
        from cloud_server.rest import register as register_rest

        register_rest(app)

        # Phase J / DEC-050 — multi-device call rendezvous endpoints
        # + per-user inbox WebSocket. Mounted alongside REST because both
        # are demo-only surfaces.
        from cloud_server.rendezvous import register_router as register_rendezvous

        register_rendezvous(app)

        # DEC-053 — desktop-browser tool-management profile page.
        from cloud_server.profile_page import register_router as register_profile

        register_profile(app)

    if mount_inference:
        if llm_engine is None:
            llm_engine = StubLlmEngine() if _stub_mode() else _build_real_llm_engine()
        if stt_engine is None:
            stt_engine = StubSttEngine() if _stub_mode() else _build_real_stt_engine()
        if event_log is None:
            event_log = InMemoryEventLog()
        registry = register_inference(
            app,
            llm_engine=llm_engine,
            stt_engine=stt_engine,
            event_log=event_log,
        )
        app.state.llm_engine = llm_engine
        app.state.stt_engine = stt_engine
        app.state.event_log = event_log
        app.state.session_registry = registry

    if mount_rest:
        # Phase K / DEC-051 — WebRTC signaling relay. Mounted after the
        # inference branch so `event_log` is initialized to an
        # InMemoryEventLog when the caller didn't pass one explicitly.
        from cloud_server.signaling.handler import register as register_signaling

        if event_log is None:
            event_log = InMemoryEventLog()
            app.state.event_log = event_log
        register_signaling(app, event_log=event_log)

    # Stash the connection on the app so tests can directly seed
    # `user_tool_configs` rows (simulating WS-04's PUT before WS-04's
    # real PUT lands). Not part of any public contract — `# type:ignore`
    # acceptable on the read side.
    app.state.db = conn

    # WS-04 OAuth config injection points. `cloud_server.rest.routes`
    # reads these off `app.state` in the `/oauth/google/{start,callback}`
    # handlers; env-var fallback lives here so tests can override by
    # kwarg without polluting process env.
    app.state.google_client_id = (
        google_client_id
        if google_client_id is not None
        else os.environ.get("GOOGLE_OAUTH_CLIENT_ID")
    )
    app.state.google_client_secret = (
        google_client_secret
        if google_client_secret is not None
        else os.environ.get("GOOGLE_OAUTH_CLIENT_SECRET")
    )
    app.state.google_redirect_uri = (
        google_redirect_uri
        if google_redirect_uri is not None
        else os.environ.get(
            "GOOGLE_OAUTH_REDIRECT_URI",
            "http://localhost:8000/oauth/google/callback",
        )
    )

    return app


__all__ = ["create_app"]
