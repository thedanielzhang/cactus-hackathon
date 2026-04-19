"""Real `debug_oncall_issue` handler — wires WS-11 router → workflow runner.

Exposes:
  - ``invoke_debug_oncall_issue(*, tool_name, call_id, user_id, args,
    conversation_context, runner=None) -> ToolResultPayload`` — matches
    the WS-11 router's ``await handler(**kwargs)`` shape exactly
    (see ``cloud_server.tools.direct.stub.invoke_tool``).
  - ``make_debug_oncall_issue_handler(runner=None)`` — factory that
    returns the bound handler suitable for
    ``register_handler("debug_oncall_issue", handler)``.

If ``runner`` is None at invocation time, a fresh
``DefaultWorkflowRunner`` is built per call via
``make_cloud_workflow_runner()`` so concurrent invocations don't
share mutable ``stores["call"]`` state. Tests inject a single
fake-backed runner via ``runner=fake_workflow_runner`` to assert on
its recorded calls.

Per workstreams.md §WS-12 acceptance signal, the response mentions
the input ``error_text`` and the workflow routes through
``agent.claude``. Both properties are testable without real Claude:
the fake runtime captures the actor resolver key and the canned
draft fixture includes the error text.
"""

from __future__ import annotations

import logging
from typing import Any, Awaitable, Callable

from cloud_server.events.schemas import ToolResultPayload
from cloud_server.tools.reasoning.debug_oncall_issue import (
    DebugOncallIssueState,
    DebugOncallIssueWorkflow,
)
from cloud_server.tools.reasoning.runner_factory import (
    build_feature_for_tool_invocation,
    make_cloud_workflow_runner,
)

logger = logging.getLogger(__name__)


TOOL_NAME = "debug_oncall_issue"
_STAGING_ID_PLACEHOLDER = "000000000000"  # 12 zeros, matches DEC-002 width


HandlerType = Callable[..., Awaitable[ToolResultPayload]]


async def invoke_debug_oncall_issue(
    *,
    tool_name: str,
    call_id: str,
    user_id: str,
    args: dict[str, Any],
    conversation_context: dict[str, Any] | None = None,
    runner: Any = None,
    staging_id: str | None = None,
) -> ToolResultPayload:
    """Run the four-phase RCA workflow and return a `ToolResultPayload`.

    The router calls this with `tool_name="debug_oncall_issue"`. We
    accept any tool_name (defensive — a misregistered handler should
    log loudly rather than silently swap tools) but warn on mismatch.
    """
    if tool_name != TOOL_NAME:
        logger.warning(
            "invoke_debug_oncall_issue called with tool_name=%r — "
            "expected %r. Continuing with workflow anyway.",
            tool_name,
            TOOL_NAME,
        )

    error_text = ""
    hypothesis: str | None = None
    if isinstance(args, dict):
        raw_err = args.get("error_text", "")
        if isinstance(raw_err, str):
            error_text = raw_err
        raw_hyp = args.get("hypothesis")
        if isinstance(raw_hyp, str):
            hypothesis = raw_hyp

    own_runner = runner is None
    if own_runner:
        runner = make_cloud_workflow_runner()

    feature = build_feature_for_tool_invocation(
        call_id=call_id,
        tool_name=TOOL_NAME,
        args=dict(args) if isinstance(args, dict) else {},
        user_id=user_id,
    )

    # Per-request seed: `conversation_context` lives in stores["call"]
    # so DefaultContextProvider.resolve(["conversation_context"], ...)
    # picks it up in TriagePhase.
    if "call" in runner.stores:
        await runner.stores["call"].put(
            "conversation_context",
            conversation_context or {},
            feature=feature,
        )

    state = DebugOncallIssueState(
        error_text=error_text,
        hypothesis=hypothesis,
        call_id=call_id,
    )

    workflow = DebugOncallIssueWorkflow()

    try:
        result_state = await runner.execute_workflow(workflow, feature, state)
    except Exception as exc:  # noqa: BLE001
        # Router contract: always return ToolResultPayload (test-plan
        # §Unit-8). Errors become `status="error"` with the message in
        # `result["error"]` and a one-line summary.
        logger.exception(
            "debug_oncall_issue workflow failed for call_id=%s: %s",
            call_id,
            exc,
        )
        # iriai_compose wraps task-level errors in `TaskExecutionError`
        # with a generic message; the actually useful message is on the
        # `__cause__`. Walk the chain so the handler's summary surfaces
        # the original runtime error (test-plan §Unit-8 expects the
        # canned message verbatim).
        root_cause = _root_cause_message(exc)
        return ToolResultPayload(
            staging_id=staging_id or _STAGING_ID_PLACEHOLDER,
            status="error",
            result={"error": root_cause, "error_text": error_text},
            summary=f"debug_oncall_issue failed: {root_cause}",
        )

    return _state_to_payload(
        result_state, staging_id=staging_id or _STAGING_ID_PLACEHOLDER
    )


def _root_cause_message(exc: BaseException) -> str:
    """Walk `__cause__` / `__context__` to the deepest message string.

    iriai_compose wraps runtime exceptions in `TaskExecutionError`. The
    underlying `RuntimeError("canned failure")` we care about lives at
    `exc.__cause__` (or deeper). We unwrap conservatively — first
    falsy `__cause__`/`__context__` stops the walk.
    """
    cur: BaseException = exc
    seen: set[int] = set()
    while True:
        if id(cur) in seen:
            break
        seen.add(id(cur))
        nxt = cur.__cause__ or cur.__context__
        if nxt is None or nxt is cur:
            break
        cur = nxt
    msg = str(cur).strip()
    return msg or type(cur).__name__


def _state_to_payload(
    state: DebugOncallIssueState,
    *,
    staging_id: str,
) -> ToolResultPayload:
    """Project the final workflow state into a `ToolResultPayload`.

    Shape (test-plan §Unit-7):
      - status   = "ok"
      - result   = {"rca_draft": {...}, "hypotheses": [...], "validation": [...]}
      - summary  = state.rca_draft.summary
    """
    rca = state.rca_draft
    if rca is None:
        # Workflow exited cleanly but produced no draft. Treat as error
        # so the router doesn't surface a half-baked payload.
        return ToolResultPayload(
            staging_id=staging_id,
            status="error",
            result={
                "error": "workflow produced no rca_draft",
                "error_text": state.error_text,
            },
            summary="debug_oncall_issue failed: no RCA draft produced",
        )

    result_dict: dict[str, Any] = {
        "rca_draft": rca.model_dump(),
        "hypotheses": (
            [h.model_dump() for h in state.investigation.hypotheses]
            if state.investigation
            else []
        ),
        "validation": (
            [c.model_dump() for c in state.validation.checks]
            if state.validation
            else []
        ),
        "metadata": {"call_id": state.call_id},
    }
    return ToolResultPayload(
        staging_id=staging_id,
        status="ok",
        result=result_dict,
        summary=rca.summary,
    )


def make_debug_oncall_issue_handler(*, runner: Any = None) -> HandlerType:
    """Bind an optional workflow runner into a router-shaped handler.

    Pass ``runner=fake_workflow_runner`` from tests; pass nothing in
    production so each invocation gets a fresh runner.
    """

    async def handler(
        *,
        tool_name: str,
        call_id: str,
        user_id: str,
        args: dict[str, Any],
        conversation_context: dict[str, Any] | None = None,
        staging_id: str | None = None,
    ) -> ToolResultPayload:
        return await invoke_debug_oncall_issue(
            tool_name=tool_name,
            call_id=call_id,
            user_id=user_id,
            args=args,
            conversation_context=conversation_context,
            runner=runner,
            staging_id=staging_id,
        )

    return handler
