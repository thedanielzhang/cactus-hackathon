"""Minimal FastAPI app factory for WS-01 (acceptance-test only).

The hackathon-wide ``cloud_server.app:create_app`` factory is shared
across many workstreams (signaling, REST, inference, tools). To avoid
serializing edits to that file from WS-01, we ship our OWN tiny app
factory here that mounts ONLY the WS-01 events router. The acceptance
test (`test_event_log.py`) starts uvicorn with this factory, so the
restart-persistence test runs without depending on yet-to-be-built
shared infrastructure.

When ``cloud_server.app:create_app`` lands (in a later phase), it will
call ``cloud_server.events.http.register(app, event_log)`` directly
rather than re-using this factory.
"""

from __future__ import annotations

import os
from pathlib import Path

from fastapi import FastAPI

from cloud_server.events.http import register
from cloud_server.events.persistence import PersistentEventLog
from cloud_server.events.stub import EventLogProtocol


__all__ = ["create_event_log_app"]


# Module-level singleton is the canonical way for `uvicorn ... --factory`
# to pick up a database path supplied via env var (the acceptance test
# sets ``CACTUS_EVENTS_DB_PATH`` before spawning uvicorn).
_PROCESS_LOG: PersistentEventLog | None = None


def _resolve_db_path() -> str:
    """Pick the SQLite path: env override > current working dir default."""
    env_path = os.environ.get("CACTUS_EVENTS_DB_PATH")
    if env_path:
        return env_path
    return str(Path.cwd() / "events.db")


def _get_process_log() -> PersistentEventLog:
    """Get-or-create the per-process `PersistentEventLog`.

    Uvicorn imports the factory once per worker; this singleton
    guarantees a single SQLite connection across the lifetime of the
    process so per-call seq counters remain coherent.
    """
    global _PROCESS_LOG
    if _PROCESS_LOG is None:
        _PROCESS_LOG = PersistentEventLog(_resolve_db_path())
    return _PROCESS_LOG


def create_event_log_app(
    event_log: EventLogProtocol | None = None,
) -> FastAPI:
    """Build a minimal FastAPI app exposing only the WS-01 events routes.

    If ``event_log`` is omitted, the per-process `PersistentEventLog`
    rooted at ``$CACTUS_EVENTS_DB_PATH`` (or ``./events.db``) is used.
    Tests typically pass an in-memory `InMemoryEventLog` for unit work
    and let the default kick in for subprocess-acceptance work.

    Includes a ``GET /health`` route so subprocess-based tests can
    poll for readiness without sleeping.
    """
    log = event_log if event_log is not None else _get_process_log()
    app = FastAPI(title="cactus-hackathon-ws01-event-log", version="0.1.0")
    register(app, log)

    @app.get("/health")
    async def health() -> dict[str, str]:
        return {"status": "ok"}

    return app


def factory() -> FastAPI:
    """`uvicorn ... --factory` entry point.

    Equivalent to ``create_event_log_app()`` with no arguments. Exists
    as a top-level function so the CLI string ``cloud_server.events.app:factory``
    resolves cleanly.
    """
    return create_event_log_app()
