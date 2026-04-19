"""WS-12 unit tests — `DebugOncallIssueWorkflow` (per test-plan §Unit).

All tests run with `FakeClaudeAgentRuntime`; no real Claude calls.
"""

from __future__ import annotations

import re
from datetime import datetime, timezone
from unittest.mock import AsyncMock

import pytest

from cloud_server.events.schemas import ToolResultPayload
from cloud_server.tests.fakes.fake_claude_runtime import (
    FakeClaudeAgentRuntime,
)
from cloud_server.tools.reasoning import (
    CLOUD_WORKSPACE_ID,
    DebugOncallIssueState,
    DebugOncallIssueWorkflow,
    DraftRCAOutput,
    InvestigationOutput,
    TriageOutput,
    ValidationOutput,
    build_feature_for_tool_invocation,
    invoke_debug_oncall_issue,
)
from cloud_server.tools.reasoning.debug_oncall_issue import (
    DraftRCAPhase,
    InvestigatePhase,
    TriagePhase,
    ValidationPhase,
)
from cloud_server.tools.reasoning.runner_factory import (
    make_cloud_workflow_runner,
)


# --------------------------------------------------------------------
# §Unit-1: Phase routing
# --------------------------------------------------------------------


def test_workflow_build_phases_order():
    workflow = DebugOncallIssueWorkflow()
    phases = workflow.build_phases()
    assert phases == [TriagePhase, InvestigatePhase, ValidationPhase, DraftRCAPhase]
    assert phases.index(TriagePhase) < phases.index(InvestigatePhase)
    assert phases.index(InvestigatePhase) < phases.index(ValidationPhase)
    assert phases.index(ValidationPhase) < phases.index(DraftRCAPhase)


def test_phase_class_names_pinned():
    assert TriagePhase.__name__ == "TriagePhase"
    assert InvestigatePhase.__name__ == "InvestigatePhase"
    assert ValidationPhase.__name__ == "ValidationPhase"
    assert DraftRCAPhase.__name__ == "DraftRCAPhase"


def test_phase_name_attributes_pinned():
    assert TriagePhase.name == "triage"
    assert InvestigatePhase.name == "investigate"
    assert ValidationPhase.name == "validation"
    assert DraftRCAPhase.name == "draft_rca"


# --------------------------------------------------------------------
# §Unit-2: Phase state hand-off via real DefaultWorkflowRunner
# --------------------------------------------------------------------


@pytest.mark.asyncio
async def test_phase_state_handoff_end_to_end(fake_workflow_runner):
    feature = build_feature_for_tool_invocation(
        call_id="call-xyz",
        tool_name="debug_oncall_issue",
        args={"error_text": "KafkaTimeoutError at 12:04", "hypothesis": None},
        user_id="alice",
    )
    state = DebugOncallIssueState(
        error_text="KafkaTimeoutError at 12:04",
        hypothesis=None,
        call_id="call-xyz",
    )
    workflow = DebugOncallIssueWorkflow()
    result_state = await fake_workflow_runner.execute_workflow(
        workflow, feature, state
    )

    assert isinstance(result_state.triage, TriageOutput)
    assert result_state.triage.symptoms == ["KafkaTimeoutError at 12:04"]

    assert isinstance(result_state.investigation, InvestigationOutput)
    labels = [h.label for h in result_state.investigation.hypotheses]
    assert "broker rebalance during deploy" in labels

    assert isinstance(result_state.validation, ValidationOutput)
    assert len(result_state.validation.checks) == len(
        result_state.investigation.hypotheses
    )
    supported = [c for c in result_state.validation.checks if c.supported]
    assert any(
        c.hypothesis_label == "broker rebalance during deploy" for c in supported
    )

    assert isinstance(result_state.rca_draft, DraftRCAOutput)
    assert (
        result_state.rca_draft.summary
        == "Root cause: broker rebalance during deploy."
    )
    assert "KafkaTimeoutError" in result_state.rca_draft.body


# --------------------------------------------------------------------
# §Unit-3: ValidationPhase fans out via runner.parallel(..., fail_fast)
# --------------------------------------------------------------------


@pytest.mark.asyncio
async def test_validation_phase_uses_runner_parallel(fake_workflow_runner):
    """Patch `runner.parallel` to confirm the fanout list and fail_fast flag."""
    state = DebugOncallIssueState(
        error_text="KafkaTimeoutError at 12:04",
        hypothesis=None,
        call_id="call-xyz",
    )
    feature = build_feature_for_tool_invocation(
        call_id="call-xyz",
        tool_name="debug_oncall_issue",
        args={"error_text": "KafkaTimeoutError at 12:04"},
        user_id="alice",
    )

    # Run triage + investigate first so ValidationPhase has hypotheses.
    state = await TriagePhase().execute(fake_workflow_runner, feature, state)
    state = await InvestigatePhase().execute(fake_workflow_runner, feature, state)
    n_hyps = len(state.investigation.hypotheses)
    assert n_hyps >= 2

    captured: dict = {}

    real_parallel = fake_workflow_runner.parallel

    async def spy_parallel(tasks, feat, *, fail_fast=True):
        captured["tasks"] = tasks
        captured["feature"] = feat
        captured["fail_fast"] = fail_fast
        return await real_parallel(tasks, feat, fail_fast=fail_fast)

    fake_workflow_runner.parallel = spy_parallel  # type: ignore[assignment]
    try:
        await ValidationPhase().execute(fake_workflow_runner, feature, state)
    finally:
        fake_workflow_runner.parallel = real_parallel  # type: ignore[assignment]

    assert "tasks" in captured, "ValidationPhase did not call runner.parallel"
    assert isinstance(captured["tasks"], list)
    assert len(captured["tasks"]) == n_hyps
    assert len(captured["tasks"]) >= 2
    assert captured["fail_fast"] is True


# --------------------------------------------------------------------
# §Unit-4: build_feature_for_tool_invocation
# --------------------------------------------------------------------


def test_feature_id_construction_uses_millisecond_ts():
    fixed_ts = datetime(2026, 4, 19, 12, 0, 0, 123_000, tzinfo=timezone.utc)
    feature = build_feature_for_tool_invocation(
        call_id="call-xyz",
        tool_name="debug_oncall_issue",
        args={"error_text": "KafkaTimeoutError at 12:04", "hypothesis": None},
        user_id="alice",
        now=fixed_ts,
    )
    expected_ms = int(fixed_ts.timestamp() * 1000)
    assert feature.id == f"call-xyz:debug_oncall_issue:{expected_ms}"
    assert feature.workflow_name == "debug_oncall_issue"
    assert feature.workspace_id == CLOUD_WORKSPACE_ID == "cloud"
    assert feature.name == "Debug oncall issue for call-xyz"
    assert feature.slug == "debug-oncall-issue-call-xyz"
    assert feature.metadata == {
        "user_id": "alice",
        "args": {"error_text": "KafkaTimeoutError at 12:04", "hypothesis": None},
        "call_id": "call-xyz",
    }


def test_feature_id_distinct_within_same_second():
    """Two retries within the same second produce different ids (ms precision)."""
    ts1 = datetime(2026, 4, 19, 12, 0, 0, 100_000, tzinfo=timezone.utc)
    ts2 = datetime(2026, 4, 19, 12, 0, 0, 200_000, tzinfo=timezone.utc)
    f1 = build_feature_for_tool_invocation(
        call_id="c", tool_name="debug_oncall_issue",
        args={}, user_id="u", now=ts1,
    )
    f2 = build_feature_for_tool_invocation(
        call_id="c", tool_name="debug_oncall_issue",
        args={}, user_id="u", now=ts2,
    )
    assert f1.id != f2.id


# --------------------------------------------------------------------
# §Unit-5: workspace / metadata plumbing — runtime sees session_key
# --------------------------------------------------------------------


@pytest.mark.asyncio
async def test_runtime_receives_session_key_pattern(
    fake_claude_runtime, fake_workflow_runner
):
    feature = build_feature_for_tool_invocation(
        call_id="call-xyz",
        tool_name="debug_oncall_issue",
        args={"error_text": "KafkaTimeoutError at 12:04"},
        user_id="alice",
    )
    state = DebugOncallIssueState(
        error_text="KafkaTimeoutError at 12:04",
        call_id="call-xyz",
    )
    await fake_workflow_runner.execute_workflow(
        DebugOncallIssueWorkflow(), feature, state
    )

    assert fake_claude_runtime.calls, "fake runtime received no asks"
    first = fake_claude_runtime.calls[0]
    # workspace_id "cloud" maps to no Workspace registration → None
    assert first.workspace_id is None
    # session_key shape: "{actor.name}:{feature.id}"
    pattern = (
        r"^[a-zA-Z0-9_.:-]+:call-xyz:debug_oncall_issue:\d+$"
    )
    assert first.session_key is not None
    assert re.match(pattern, first.session_key), (
        f"session_key {first.session_key!r} does not match {pattern!r}"
    )
    # All recorded asks went through the agent.claude resolver
    assert all(c.actor_resolver == "agent.claude" for c in fake_claude_runtime.calls)


# --------------------------------------------------------------------
# §Unit-6: conversation_context seeding
# --------------------------------------------------------------------


@pytest.mark.asyncio
async def test_conversation_context_seeded_into_call_store(fake_workflow_runner):
    payload = {
        "utterances": [
            {"speaker": "self", "text": "Kafka's timing out", "confirmed": True}
        ]
    }
    result = await invoke_debug_oncall_issue(
        tool_name="debug_oncall_issue",
        call_id="call-xyz",
        user_id="alice",
        args={"error_text": "KafkaTimeoutError at 12:04"},
        conversation_context=payload,
        runner=fake_workflow_runner,
    )
    assert isinstance(result, ToolResultPayload)
    assert result.status == "ok"


@pytest.mark.asyncio
async def test_conversation_context_visible_in_runtime_call(
    fake_claude_runtime, fake_workflow_runner
):
    payload = {
        "utterances": [
            {"speaker": "self", "text": "Kafka's timing out", "confirmed": True}
        ]
    }
    await invoke_debug_oncall_issue(
        tool_name="debug_oncall_issue",
        call_id="call-xyz",
        user_id="alice",
        args={"error_text": "KafkaTimeoutError at 12:04"},
        conversation_context=payload,
        runner=fake_workflow_runner,
    )
    assert fake_claude_runtime.calls
    first = fake_claude_runtime.calls[0]
    assert first.context is not None
    # DefaultContextProvider serializes the dict via to_str
    assert "Kafka's timing out" in first.context


# --------------------------------------------------------------------
# §Unit-7: Return shape — handler returns valid ToolResultPayload
# --------------------------------------------------------------------


@pytest.mark.asyncio
async def test_handler_return_shape_is_valid_tool_result_payload(
    fake_workflow_runner,
):
    result = await invoke_debug_oncall_issue(
        tool_name="debug_oncall_issue",
        call_id="call-xyz",
        user_id="alice",
        args={"error_text": "KafkaTimeoutError at 12:04"},
        conversation_context={},
        runner=fake_workflow_runner,
    )
    assert isinstance(result, ToolResultPayload)
    assert result.status == "ok"
    assert isinstance(result.result, dict)
    for key in ("rca_draft", "hypotheses", "validation"):
        assert key in result.result
    assert isinstance(result.summary, str) and result.summary
    # Round-trip through the WS-00 schema
    rebuilt = ToolResultPayload.model_validate(result.model_dump())
    assert rebuilt.model_dump() == result.model_dump()


# --------------------------------------------------------------------
# §Unit-8: error propagation — runtime raises → ToolResultPayload(error)
# --------------------------------------------------------------------


@pytest.mark.asyncio
async def test_handler_returns_error_payload_when_runtime_raises():
    fake = FakeClaudeAgentRuntime(raise_on_phase="triage")
    runner = make_cloud_workflow_runner(
        runtime_overrides={"agent.claude": fake},
    )
    result = await invoke_debug_oncall_issue(
        tool_name="debug_oncall_issue",
        call_id="call-xyz",
        user_id="alice",
        args={"error_text": "KafkaTimeoutError at 12:04"},
        conversation_context={},
        runner=runner,
    )
    assert isinstance(result, ToolResultPayload)
    assert result.status == "error"
    assert "canned failure" in result.summary
    assert isinstance(result.result, dict)
    assert "canned failure" in result.result.get("error", "")


# --------------------------------------------------------------------
# Adversarial: runner.parallel must NOT be silently overridden to False
# --------------------------------------------------------------------


@pytest.mark.asyncio
async def test_validation_phase_does_not_override_fail_fast(fake_workflow_runner):
    state = DebugOncallIssueState(
        error_text="KafkaTimeoutError at 12:04",
        call_id="call-xyz",
    )
    feature = build_feature_for_tool_invocation(
        call_id="call-xyz",
        tool_name="debug_oncall_issue",
        args={},
        user_id="alice",
    )
    state = await TriagePhase().execute(fake_workflow_runner, feature, state)
    state = await InvestigatePhase().execute(fake_workflow_runner, feature, state)

    parallel_mock = AsyncMock()
    # Return value matches expected shape — list of CheckResult dicts
    parallel_mock.return_value = [
        {
            "hypothesis_label": h.label,
            "supported": True,
            "evidence": "auto",
        }
        for h in state.investigation.hypotheses
    ]
    fake_workflow_runner.parallel = parallel_mock  # type: ignore[assignment]

    await ValidationPhase().execute(fake_workflow_runner, feature, state)

    parallel_mock.assert_awaited_once()
    args, kwargs = parallel_mock.call_args
    # fail_fast either default (absent) or explicitly True — never False
    assert kwargs.get("fail_fast", True) is True
