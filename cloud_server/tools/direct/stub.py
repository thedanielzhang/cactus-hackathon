"""Shared `POST /tools/{tool_name}/invoke` router (WS-11 mocks-only).

Router surface (locked; WS-09/WS-14/WS-15 depend on this exact shape):

    POST /tools/{tool_name}/invoke
    Body: {
        call_id: str,                       # REQUIRED
        user_id: str,                       # REQUIRED
        args: dict[str, Any],               # REQUIRED (tool-specific)
        conversation_context: dict | None,  # optional
        staging_id: str | None,             # optional; echoed back when present
    }
    200: `ToolResultPayload` JSON:
        {
            kind:       <tool_result literal; see events.schemas.TOOL_RESULT>,
            staging_id: str,
            status:     "ok" | "error",
            result:     Any,
            summary:    str,
        }
    404: tool name not in `registry.TOOL_METADATA`.
    422: request body fails Pydantic validation.

Dispatch rule:
  1. If the tool is unknown (not in `registry.TOOL_METADATA`) -> 404.
  2. Else if a handler is registered via `registry.register_handler`,
     delegate to it and return whatever `ToolResultPayload` it produces.
  3. Else (Phase 1.1 mocks-only default), return the canned stub
     payload `{status:"ok", result:{mocked:True, tool:<name>},
     summary:"stub -- real impl pending Phase 1.2"}`.

`ToolResultPayload.kind` is literal `"tool_result"` (WS-00 schema); the
payload itself includes that field in its JSON output so consumers
parsing with the shared Pydantic/Zod model get a byte-for-byte match.
"""

from __future__ import annotations

import os
from typing import Any

from fastapi import APIRouter, FastAPI, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from cloud_server.events.schemas import ToolResultPayload
from cloud_server.tools import registry

router = APIRouter()


def _stubs_forced() -> bool:
    """`CACTUS_USE_TOOL_STUBS=1` forces stub responses for every tool.

    Per `test-plan-design-ws-11.md §Mock contract`, downstream
    consumer suites (WS-09/14/15) flip this env in their CI to bypass
    the real Google integration without touching the production code.
    """
    return os.getenv("CACTUS_USE_TOOL_STUBS") == "1"


# --------------------------------------------------------------------
# Request model (locked — consumer contracts key off this shape)
# --------------------------------------------------------------------


class ToolInvokeRequest(BaseModel):
    """Body of `POST /tools/{tool_name}/invoke`.

    The `staging_id` field is optional on the wire because the dispatcher
    (WS-09) may invoke a tool outside the staged-commit flow in edge
    cases (manual retries, dashboard-driven re-runs). When present it
    is echoed back in the `ToolResultPayload` so the dashboard can
    correlate. When absent, the stub synthesizes a deterministic
    12-zero placeholder (matching WS-00's 12-char staging_id width, see
    DEC-002).
    """

    model_config = ConfigDict(extra="forbid")

    call_id: str = Field(min_length=1)
    user_id: str = Field(min_length=1)
    args: dict[str, Any]
    conversation_context: dict[str, Any] | None = None
    staging_id: str | None = None


# --------------------------------------------------------------------
# Canned stub payload
# --------------------------------------------------------------------

_STUB_STAGING_ID = "000000000000"  # 12 zeros — matches DEC-002 width
_STUB_SUMMARY = "stub -- real impl pending Phase 1.2"


def _stub_payload(tool_name: str, staging_id: str | None) -> ToolResultPayload:
    return ToolResultPayload(
        staging_id=staging_id or _STUB_STAGING_ID,
        status="ok",
        result={"mocked": True, "tool": tool_name},
        summary=_STUB_SUMMARY,
    )


# --------------------------------------------------------------------
# Route
# --------------------------------------------------------------------


@router.post("/tools/{tool_name}/invoke", response_model=ToolResultPayload)
async def invoke_tool(
    tool_name: str, body: ToolInvokeRequest
) -> ToolResultPayload:
    """Dispatch a tool invocation to its registered handler, or stub.

    See module docstring for the dispatch rules and response shape.
    """
    if not registry.known_tool(tool_name):
        raise HTTPException(
            status_code=404,
            detail=f"unknown tool: {tool_name!r}",
        )

    handler = registry.get_handler(tool_name)
    if handler is None or _stubs_forced():
        # Phase 1.1 path (or env-forced): no real handler wired yet, or
        # consumer-side dev wants the canned stub. Return a stub so
        # dispatcher / UI consumers can integrate end-to-end.
        return _stub_payload(tool_name, body.staging_id)

    # Phase 1.2 path: delegate. Handler is responsible for its own
    # error handling; if it raises, FastAPI surfaces a 500. Real
    # handlers (Phase 1.2) are expected to catch Google-API errors
    # and return `ToolResultPayload(status="error", summary=...)`
    # so consumer Zod parse never fails on the error path (see
    # test-plan-design-ws-11.md §Integration §"google_500").
    result = await handler(
        tool_name=tool_name,
        call_id=body.call_id,
        user_id=body.user_id,
        args=body.args,
        conversation_context=body.conversation_context,
    )
    # If the handler returned something that isn't already a
    # ToolResultPayload, coerce via Pydantic so the response matches
    # the locked shape.
    if isinstance(result, ToolResultPayload):
        return result
    return ToolResultPayload.model_validate(result)


# --------------------------------------------------------------------
# Mount helper (WS-12 + app.create_app call into this)
# --------------------------------------------------------------------


def register(app: FastAPI) -> None:
    """Mount the shared tool-invoke router on `app`.

    Called by `cloud_server.app.create_app` (once that lands) and by
    tests that spin up a bare `FastAPI()` instance. Idempotent in
    practice because FastAPI tolerates duplicate includes with
    different prefixes; we keep no prefix so the route string is
    exactly `/tools/{tool_name}/invoke`.
    """
    app.include_router(router)
