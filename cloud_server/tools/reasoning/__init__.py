"""WS-12 LLM-reasoning tools (cloud side).

Owns ``debug_oncall_issue`` — the only MVP cloud tool whose *result* is
an LLM output wired through ``iriai_compose.Workflow`` +
``ClaudeAgentRuntime`` (R-22). Direct-API cloud tools
(``log_purchase_to_sheet``, ``add_to_google_tasks``,
``create_google_calendar_event``) live under WS-11 and do NOT go through
this package.

Phase 1.2 surface:
  - ``DebugOncallIssueWorkflow`` — the four-phase workflow class.
  - ``invoke_debug_oncall_issue`` — direct async entry point used by the
    WS-11 router and integration tests.
  - ``make_debug_oncall_issue_handler`` — factory that binds an optional
    fake-backed runner (tests pass a fake; production passes nothing).
  - ``handle_debug_oncall_issue`` — backward-compatible alias kept so
    Phase 1.1 smoke tests keep importing the same symbol.
  - ``register_with_ws11_router`` — registers the handler into
    ``cloud_server.tools.registry``.

Importing this package triggers a best-effort idempotent registration
into WS-11's shared router so a single ``from cloud_server.tools import
reasoning`` is enough to wire the tool end-to-end.
"""

from cloud_server.tools.reasoning.debug_oncall_issue import (
    DebugOncallIssueState,
    DebugOncallIssueWorkflow,
    DraftRCAOutput,
    Hypothesis,
    InvestigationOutput,
    TriageOutput,
    ValidationOutput,
)
from cloud_server.tools.reasoning.handler import (
    TOOL_NAME,
    invoke_debug_oncall_issue,
    make_debug_oncall_issue_handler,
)
from cloud_server.tools.reasoning.runner_factory import (
    CLOUD_WORKSPACE_ID,
    build_feature_for_tool_invocation,
    has_anthropic_credentials,
    make_cloud_workflow_runner,
)
from cloud_server.tools.reasoning.stub_handler import (
    DEBUG_ONCALL_ISSUE_METADATA,
    handle_debug_oncall_issue,
    register_with_ws11_router,
)

# Import-time registration into WS-11's shared router. Idempotent — the
# helper traps `ValueError` from the registry's "already registered"
# guard so re-imports under pytest are safe.
register_with_ws11_router()


__all__ = [
    # Workflow + state schemas
    "DebugOncallIssueWorkflow",
    "DebugOncallIssueState",
    "TriageOutput",
    "Hypothesis",
    "InvestigationOutput",
    "ValidationOutput",
    "DraftRCAOutput",
    # Handler entry points
    "TOOL_NAME",
    "invoke_debug_oncall_issue",
    "make_debug_oncall_issue_handler",
    "handle_debug_oncall_issue",
    # Runner factory
    "CLOUD_WORKSPACE_ID",
    "make_cloud_workflow_runner",
    "build_feature_for_tool_invocation",
    "has_anthropic_credentials",
    # Registration + metadata
    "register_with_ws11_router",
    "DEBUG_ONCALL_ISSUE_METADATA",
]
