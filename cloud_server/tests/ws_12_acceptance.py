"""WS-12 acceptance test — `POST /tools/debug_oncall_issue/invoke`.

Per test-plan-design-ws-12.md §Acceptance:

  1. Default regression path — fake runtime, exact-match assertions.
  2. `slow` real-Claude path — skipped without `ANTHROPIC_API_KEY`.

The acceptance signal in workstreams.md §WS-12:
  curl -X POST /tools/debug_oncall_issue/invoke -d '{args:{error_text:"foo",...}}'
  returns an RCA draft mentioning the error within ~5s. Server logs
  show DefaultWorkflowRunner.execute_workflow routed through
  agent.claude key (not CLIWorkflowRuntime).

The "mentions the error" property is asserted via a substring check
against the canned draft body (which includes "KafkaTimeoutError").
"""

from __future__ import annotations

import os
import time

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from cloud_server.tools.direct.stub import register
from cloud_server.tools.reasoning.handler import (
    TOOL_NAME,
    make_debug_oncall_issue_handler,
)
from cloud_server.tools.reasoning.runner_factory import (
    has_anthropic_credentials,
    make_cloud_workflow_runner,
)
from cloud_server.tools.registry import register_handler


# WS-12 gates CP3 (CHECKPOINTS.md). Per DEC-035, CP3's pytest leg is
# `-m "acceptance and cp3"`, so we add `cp3` alongside `acceptance` at
# module level.
pytestmark = [pytest.mark.acceptance, pytest.mark.cp3]


# --------------------------------------------------------------------
# §Acceptance-1: default regression — fake runtime, exact-match
# --------------------------------------------------------------------


@pytest.mark.asyncio
async def test_acceptance_default_regression_fake(fake_workflow_runner):
    app = FastAPI()
    register(app)
    handler = make_debug_oncall_issue_handler(runner=fake_workflow_runner)
    register_handler(TOOL_NAME, handler)

    started = time.perf_counter()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.post(
            f"/tools/{TOOL_NAME}/invoke",
            json={
                "call_id": "call-demo",
                "user_id": "bob",
                "args": {
                    "error_text": "KafkaTimeoutError at 12:04",
                    "hypothesis": "broker rebalance",
                },
                "conversation_context": {
                    "utterances": [
                        {
                            "speaker": "self",
                            "text": "Kafka's timing out",
                            "confirmed": True,
                        }
                    ]
                },
            },
        )
    elapsed = time.perf_counter() - started

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["status"] == "ok"
    assert body["summary"] == "Root cause: broker rebalance during deploy."
    assert "KafkaTimeoutError" in body["result"]["rca_draft"]["body"]
    # Soft latency floor — fake runtime is microseconds; if this jumps
    # to seconds, something pulled in a real network call.
    assert elapsed < 5.0, f"fake-runtime acceptance took {elapsed:.2f}s — too slow"


# --------------------------------------------------------------------
# §Acceptance-2: real Claude (slow) — skipped without ANTHROPIC_API_KEY
# --------------------------------------------------------------------


@pytest.mark.slow
@pytest.mark.asyncio
async def test_real_claude_rca():
    if not has_anthropic_credentials():
        pytest.skip("ANTHROPIC_API_KEY not set; real-Claude acceptance skipped")

    runner = make_cloud_workflow_runner()
    if "agent.claude" not in runner._runtimes:
        pytest.skip(
            "iriai-build-v2 checkout absent — cannot construct real ClaudeAgentRuntime"
        )

    app = FastAPI()
    register(app)
    handler = make_debug_oncall_issue_handler(runner=runner)
    register_handler(TOOL_NAME, handler)

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.post(
            f"/tools/{TOOL_NAME}/invoke",
            json={
                "call_id": "call-demo",
                "user_id": "bob",
                "args": {
                    "error_text": "KafkaTimeoutError at 12:04",
                    "hypothesis": "broker rebalance",
                },
                "conversation_context": {},
            },
        )
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    body_text = body["result"]["rca_draft"]["body"]
    assert isinstance(body_text, str)
    assert "kafka" in body_text.lower()
    assert len(body_text) > 100
