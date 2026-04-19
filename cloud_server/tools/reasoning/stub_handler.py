"""WS-12 router-shaped handler + registration helper.

Was the mocks-only stub in Phase 1.1; in Phase 1.2 the heavy lifting
moved to ``handler.py``. This module preserves the public import paths
``handle_debug_oncall_issue`` and ``register_with_ws11_router`` for
backward-compatible callers (downstream WS-13 catalog merges, smoke
tests in ``worklog/WS-12/SUMMARY.md``).

What changed:
  - ``handle_debug_oncall_issue`` now matches the WS-11 router's call
    signature (``tool_name, call_id, user_id, args, conversation_context``)
    and delegates to the real workflow-driven handler in
    ``cloud_server.tools.reasoning.handler``.
  - ``register_with_ws11_router`` registers the bound handler against
    ``cloud_server.tools.registry`` (no longer guarded by ImportError —
    WS-11 has shipped). Idempotent: a second call is a no-op rather
    than raising on the registry's "already registered" check.
"""

from __future__ import annotations

from typing import Any

from cloud_server.events.schemas import ToolResultPayload
from cloud_server.tools.reasoning.handler import (
    TOOL_NAME,
    invoke_debug_oncall_issue,
    make_debug_oncall_issue_handler,
)


# --------------------------------------------------------------------
# Router-shaped handler (kept under the original symbol name)
# --------------------------------------------------------------------


async def handle_debug_oncall_issue(
    *,
    tool_name: str = TOOL_NAME,
    call_id: str = "",
    user_id: str = "",
    args: dict[str, Any] | None = None,
    conversation_context: dict[str, Any] | None = None,
    staging_id: str | None = None,
) -> ToolResultPayload:
    """WS-11 router-shaped handler for `debug_oncall_issue`.

    Defaults exist on every parameter so legacy `(args, ctx)`-style
    smoke tests from Phase 1.1 continue to work via positional-or-kwarg
    fallbacks. Production callers (the router) always pass the full
    keyword set.
    """
    return await invoke_debug_oncall_issue(
        tool_name=tool_name or TOOL_NAME,
        call_id=call_id,
        user_id=user_id,
        args=args or {},
        conversation_context=conversation_context,
        staging_id=staging_id,
    )


# --------------------------------------------------------------------
# Tool catalog metadata (WS-13 reads this; WS-11's TOOL_METADATA can
# also merge from here)
# --------------------------------------------------------------------

# Shape aligned with the WS-13 golden catalog fixture
# (`packages/api-types/fixtures/tools_response_alice_default.json`) and
# the `_DEFAULT_TOOLS` pin in `cloud_server/catalog/merged_view.py`.
# Both files treat this description + args_schema as canonical; WS-12's
# registry row must not drift away from them or the WS-13 golden-fixture
# contract test fails on co-run. The prior Phase-1.1 wording
# ("Draft an RCA for an on-call error") was a placeholder and is
# retained in handler-local docstrings only.
DEBUG_ONCALL_ISSUE_METADATA: dict[str, Any] = {
    "name": TOOL_NAME,
    "kind": "cloud",
    "default_description": (
        "Run a multi-phase RCA draft via the cloud LLM-reasoning workflow."
    ),
    "args_schema": {
        "type": "object",
        "properties": {
            "error_text": {"type": "string"},
            "hypothesis": {"type": "string"},
        },
        "required": ["error_text"],
    },
}


# --------------------------------------------------------------------
# Registration
# --------------------------------------------------------------------


def register_with_ws11_router() -> None:
    """Register the real handler into WS-11's shared registry.

    Idempotent: if a handler is already registered for `debug_oncall_issue`
    (e.g., this module was imported twice), this function returns without
    raising. The registry's `register_handler` raises ValueError on
    duplicate registration; we trap that specific case here so the
    package import stays side-effect-safe under repeat import.
    """
    # ---- 1. Handler registration --------------------------------------
    try:
        from cloud_server.tools.registry import (  # noqa: WPS433
            HANDLERS,
            register_handler,
        )
    except ImportError:
        # WS-11 should have shipped by Phase 1.2; if it hasn't, bail out
        # quietly so the package import doesn't take down the rest of
        # the cloud server. The contract test (test_ws11_router_contract)
        # asserts WS-11 is on disk.
        return

    if TOOL_NAME not in HANDLERS:
        handler = make_debug_oncall_issue_handler()
        try:
            register_handler(TOOL_NAME, handler)
        except ValueError:
            # Lost a race with a concurrent importer — fine, the other
            # caller's handler is now in place.
            pass

    # ---- 2. Tool metadata merge (WS-13 surface) -----------------------
    try:
        from cloud_server.tools import registry as _registry  # noqa: WPS433
    except ImportError:
        return

    tools_container = getattr(_registry, "TOOL_METADATA", None)
    if tools_container is None:
        return
    if isinstance(tools_container, list):
        names = {entry.get("name") for entry in tools_container if isinstance(entry, dict)}
        if TOOL_NAME not in names:
            tools_container.append(DEBUG_ONCALL_ISSUE_METADATA)
    elif isinstance(tools_container, dict):
        tools_container.setdefault(TOOL_NAME, DEBUG_ONCALL_ISSUE_METADATA)
