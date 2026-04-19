"""WS-12 contract tests — WS-11 router seam + WS-00 ToolResultPayload.

Per test-plan-design-ws-12.md §Contract.
"""

from __future__ import annotations

import inspect

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from cloud_server.events.schemas import ToolResultPayload
from cloud_server.tools.direct.stub import register
from cloud_server.tools.reasoning.handler import (
    TOOL_NAME,
    make_debug_oncall_issue_handler,
)
from cloud_server.tools.registry import (
    HANDLERS,
    TOOL_METADATA,
    register_handler,
)


# --------------------------------------------------------------------
# §Contract-1 + §Contract-7: register_handler signature pinned
# --------------------------------------------------------------------


def test_register_handler_signature_is_name_handler():
    sig = inspect.signature(register_handler)
    assert list(sig.parameters.keys()) == ["name", "handler"]
    # `from __future__ import annotations` stringifies annotations, so
    # accept both real-None and the literal string "None".
    assert sig.return_annotation in (
        None, type(None), inspect.Signature.empty, "None",
    )


# --------------------------------------------------------------------
# §Contract-2: handler can be registered without raising
# --------------------------------------------------------------------


def test_make_debug_oncall_issue_handler_is_async_callable():
    handler = make_debug_oncall_issue_handler()
    assert callable(handler)
    assert inspect.iscoroutinefunction(handler)


def test_handler_registers_into_ws11_registry():
    HANDLERS.pop(TOOL_NAME, None)
    handler = make_debug_oncall_issue_handler()
    register_handler(TOOL_NAME, handler)
    assert HANDLERS[TOOL_NAME] is handler


# --------------------------------------------------------------------
# §Contract-3: registration side effect — handler reachable via router
# --------------------------------------------------------------------


@pytest.mark.asyncio
async def test_handler_reachable_through_router(fake_workflow_runner):
    app = FastAPI()
    register(app)

    handler = make_debug_oncall_issue_handler(runner=fake_workflow_runner)
    register_handler(TOOL_NAME, handler)

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.post(
            f"/tools/{TOOL_NAME}/invoke",
            json={
                "call_id": "call-xyz",
                "user_id": "alice",
                "args": {"error_text": "KafkaTimeoutError at 12:04"},
                "conversation_context": {"utterances": []},
            },
        )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["status"] == "ok"
    assert body["kind"] == "tool_result"
    # "Root cause: broker rebalance during deploy." is the canned summary;
    # the body mentions the rebalance + KafkaTimeoutError verbatim.
    assert body["summary"] == "Root cause: broker rebalance during deploy."
    assert "broker rebalance" in body["result"]["rca_draft"]["body"]
    assert "KafkaTimeoutError" in body["result"]["rca_draft"]["body"]


# --------------------------------------------------------------------
# §Contract-4: producer-side ToolResultPayload round-trip
# --------------------------------------------------------------------


@pytest.mark.asyncio
async def test_handler_payload_roundtrips_through_pydantic(fake_workflow_runner):
    handler = make_debug_oncall_issue_handler(runner=fake_workflow_runner)
    payload = await handler(
        tool_name=TOOL_NAME,
        call_id="call-xyz",
        user_id="alice",
        args={"error_text": "KafkaTimeoutError at 12:04"},
        conversation_context={},
    )
    assert isinstance(payload, ToolResultPayload)
    rebuilt = ToolResultPayload.model_validate(payload.model_dump())
    assert rebuilt.model_dump() == payload.model_dump()
    assert payload.status in ("ok", "error")
    assert isinstance(payload.summary, str) and payload.summary
    assert isinstance(payload.result, dict)


# --------------------------------------------------------------------
# §Contract-6: WS-00 ToolResultPayload field shape pinned
# --------------------------------------------------------------------


def test_tool_result_payload_required_fields_present():
    fields = set(ToolResultPayload.model_fields.keys())
    required = {"staging_id", "status", "result", "summary", "kind"}
    assert required.issubset(fields), f"missing fields: {required - fields}"


# --------------------------------------------------------------------
# §Contract-5 (lite): tool name appears in WS-11 metadata after import
# --------------------------------------------------------------------


def test_debug_oncall_issue_in_tool_metadata():
    # Importing cloud_server.tools.reasoning at conftest load triggers
    # `register_with_ws11_router` which appends DEBUG_ONCALL_ISSUE_METADATA
    # to TOOL_METADATA when not already present.
    import cloud_server.tools.reasoning  # noqa: F401

    names = {entry["name"] for entry in TOOL_METADATA}
    assert TOOL_NAME in names
