"""`DefaultWorkflowRunner` factory for cloud LLM-reasoning tools (R-22).

Single entry point: ``make_cloud_workflow_runner`` builds a fresh
runner with the canonical resolver-key map:

  - ``agent.claude`` → ``ClaudeAgentRuntime`` (default)
  - ``agent.codex``  → ``CodexAgentRuntime``
  - ``auto``         → ``AutoApproveRuntime`` (no-op interaction)

A ``runtime_overrides`` kwarg lets tests substitute fakes
(``FakeClaudeAgentRuntime``) for any subset of those keys WITHOUT
re-importing ``iriai_build_v2`` — important for environments where
the sibling checkout is not mounted.

The factory NEVER reuses ``VoiceNoteTriageService.CLIWorkflowRuntime``;
the legacy resolver key ``"agent"`` (from the deprecated
``agent_runtime=`` constructor param) is intentionally absent so that
mis-configured tasks raise ``ResolutionError`` instead of silently
falling back.
"""

from __future__ import annotations

import logging
import os
from datetime import datetime, timezone
from typing import Any

from cloud_server.tools.reasoning.vendor_paths import ensure_repo_paths

ensure_repo_paths()

from iriai_compose import (  # noqa: E402
    DefaultWorkflowRunner,
    Feature,
    InMemoryStore,
    Runtime,
)

logger = logging.getLogger(__name__)


# --------------------------------------------------------------------
# AutoApproveRuntime — pure, no I/O. Safe in tests without iriai-build-v2.
# --------------------------------------------------------------------

# `iriai_compose.runtimes.AutoApproveRuntime` is shipped with
# python-iriai-compose and has no network/subprocess. We import it
# lazily so that downstream test-only consumers can use the factory
# without `iriai-build-v2` being on disk.
def _import_auto_approve_runtime() -> type[Runtime]:
    from iriai_compose.runtimes import AutoApproveRuntime  # noqa: WPS433

    return AutoApproveRuntime


# --------------------------------------------------------------------
# Real runtime imports — guarded so test environments without
# iriai-build-v2 can still build a runner via runtime_overrides.
# --------------------------------------------------------------------


def _import_real_claude_runtime() -> type[Runtime] | None:
    """Import ClaudeAgentRuntime from iriai-build-v2.

    Catches ImportError AND RuntimeError — the latter covers
    iriai-build-v2's compose-compat check which raises RuntimeError if
    the sibling `iriai-compose` checkout is not the one on `sys.path`.
    In test environments without that exact layout we degrade to the
    fake-runtime override path rather than crashing the runner.
    """
    try:
        from iriai_build_v2.runtimes.claude import (  # type: ignore[import-not-found]
            ClaudeAgentRuntime,
        )
    except (ImportError, RuntimeError) as exc:
        logger.warning(
            "ClaudeAgentRuntime unavailable (%s) — pass "
            "runtime_overrides={'agent.claude': fake} from tests, or fix "
            "IRIAI_BUILD_V2_SRC + sibling iriai-compose checkout for prod.",
            exc,
        )
        return None
    return ClaudeAgentRuntime


def _import_real_codex_runtime() -> type[Runtime] | None:
    """Same caveats as `_import_real_claude_runtime` — see its docstring."""
    try:
        from iriai_build_v2.runtimes.codex import (  # type: ignore[import-not-found]
            CodexAgentRuntime,
        )
    except (ImportError, RuntimeError) as exc:
        logger.warning(
            "CodexAgentRuntime unavailable (%s) — pass "
            "runtime_overrides={'agent.codex': fake} from tests, or fix "
            "IRIAI_BUILD_V2_SRC + sibling iriai-compose checkout for prod.",
            exc,
        )
        return None
    return CodexAgentRuntime


# --------------------------------------------------------------------
# Public factory
# --------------------------------------------------------------------


CLOUD_WORKSPACE_ID = "cloud"


def make_cloud_workflow_runner(
    *,
    runtime_overrides: dict[str, Runtime] | None = None,
) -> DefaultWorkflowRunner:
    """Build a fresh `DefaultWorkflowRunner` for cloud LLM-reasoning tools.

    Parameters
    ----------
    runtime_overrides:
        Optional map of resolver-key → runtime. Wins over the real
        ``ClaudeAgentRuntime`` / ``CodexAgentRuntime`` import. Tests
        pass ``{"agent.claude": FakeClaudeAgentRuntime(...)}`` here so
        no real Claude API call happens in default regression.

    Returns
    -------
    DefaultWorkflowRunner with:
        runtimes = {"agent.claude": ..., "agent.codex": ..., "auto": ...}
        stores   = {"call": InMemoryStore(), "artifacts": InMemoryStore()}

    Notes
    -----
    A FRESH runner is returned on every call so per-request
    ``stores["call"]`` state cannot leak across concurrent invocations.
    The cloud tool router must call this factory inside its handler,
    not at app-start.

    The legacy resolver key ``"agent"`` is intentionally NOT populated;
    we want a hard ``ResolutionError`` if a workflow forgets to set
    ``actor.resolver = "agent.claude"``.
    """
    overrides = runtime_overrides or {}
    runtimes: dict[str, Runtime] = {}

    # agent.claude — only populated when we have both a runtime class
    # AND an ANTHROPIC_API_KEY. Without credentials, the real
    # ClaudeAgentRuntime instantiates fine but fails at first `ask()`
    # with an opaque subprocess error from claude_agent_sdk. Omitting
    # the key here routes workflow runs to ResolutionError at resolver
    # time, so callers (tests, demo harness) learn up-front that they
    # must pass `runtime_overrides={"agent.claude": fake}` instead.
    if "agent.claude" in overrides:
        runtimes["agent.claude"] = overrides["agent.claude"]
    elif has_anthropic_credentials():
        cls = _import_real_claude_runtime()
        if cls is not None:
            runtimes["agent.claude"] = _instantiate_claude_runtime(cls)
    else:
        logger.info(
            "ANTHROPIC_API_KEY not set — skipping real ClaudeAgentRuntime "
            "registration. Pass runtime_overrides={'agent.claude': fake} "
            "from tests, or export the key for demo-day acceptance."
        )

    # agent.codex
    if "agent.codex" in overrides:
        runtimes["agent.codex"] = overrides["agent.codex"]
    else:
        cls = _import_real_codex_runtime()
        if cls is not None:
            runtimes["agent.codex"] = _instantiate_codex_runtime(cls)

    # auto (always pure)
    if "auto" in overrides:
        runtimes["auto"] = overrides["auto"]
    else:
        try:
            auto_cls = _import_auto_approve_runtime()
        except ImportError:
            auto_cls = None
        if auto_cls is not None:
            runtimes["auto"] = auto_cls()

    return DefaultWorkflowRunner(
        runtimes=runtimes,
        stores={
            "call": InMemoryStore(),
            "artifacts": InMemoryStore(),
        },
    )


def _instantiate_claude_runtime(cls: type[Runtime]) -> Runtime:
    """Best-effort construct a real `ClaudeAgentRuntime`.

    The `iriai_build_v2.runtimes.claude.ClaudeAgentRuntime` ctor takes
    optional kwargs (`session_store`, `on_message`, `interactive_roles`)
    — all defaulting to `None`/`set()`. We construct with no args so the
    runtime falls into its ephemeral mode (default Claude Agent SDK
    client per invoke). Demo-day acceptance can wrap this with a real
    session store later if cross-invocation continuity is needed.
    """
    return cls()  # type: ignore[call-arg]


def _instantiate_codex_runtime(cls: type[Runtime]) -> Runtime:
    """Best-effort construct a real `CodexAgentRuntime`."""
    return cls()  # type: ignore[call-arg]


# --------------------------------------------------------------------
# Per-request Feature builder
# --------------------------------------------------------------------


def build_feature_for_tool_invocation(
    *,
    call_id: str,
    tool_name: str,
    args: dict[str, Any],
    user_id: str,
    now: datetime | None = None,
) -> Feature:
    """Construct a Feature for a single cloud-tool invocation (R-22).

    Shape locked by test-plan-design-ws-12.md §Unit-4:
      - id        = "{call_id}:{tool_name}:{int(ts.timestamp()*1000)}"
      - workflow_name = tool_name (e.g. "debug_oncall_issue")
      - workspace_id  = "cloud" (constant — DEC-fixed for R-22)
      - name      = "Debug oncall issue for {call_id}" (human-readable)
      - slug      = "debug-oncall-issue-{call_id_slug}"
      - metadata  = {"user_id", "args", "call_id"}  (exact 3-key dict)

    The millisecond suffix on `id` guards against retries within the
    same wall-clock second producing colliding feature ids.
    """
    ts = now or datetime.now(timezone.utc)
    ts_ms = int(ts.timestamp() * 1000)
    feature_id = f"{call_id}:{tool_name}:{ts_ms}"

    pretty_name = _humanize_tool_name(tool_name, call_id)
    call_slug = _slugify(call_id)
    tool_slug = _slugify(tool_name)
    slug = f"{tool_slug}-{call_slug}"

    return Feature(
        id=feature_id,
        name=pretty_name,
        slug=slug,
        workflow_name=tool_name,
        workspace_id=CLOUD_WORKSPACE_ID,
        metadata={
            "user_id": user_id,
            "args": dict(args),  # defensive copy; immutable view to runtime
            "call_id": call_id,
        },
    )


def _humanize_tool_name(tool_name: str, call_id: str) -> str:
    """`debug_oncall_issue` → "Debug oncall issue for <call_id>"."""
    words = tool_name.replace("-", "_").split("_")
    if not words:
        return f"{tool_name} for {call_id}"
    head = words[0].capitalize()
    tail = " ".join(words[1:])
    base = f"{head} {tail}".strip()
    return f"{base} for {call_id}"


def _slugify(value: str) -> str:
    """Conservative kebab-case slug — keeps alnum, lowercases, others → '-'."""
    out_chars: list[str] = []
    for ch in value:
        if ch.isalnum():
            out_chars.append(ch.lower())
        else:
            out_chars.append("-")
    # Collapse runs of '-'
    collapsed: list[str] = []
    prev_dash = False
    for ch in out_chars:
        if ch == "-":
            if not prev_dash:
                collapsed.append(ch)
            prev_dash = True
        else:
            collapsed.append(ch)
            prev_dash = False
    return "".join(collapsed).strip("-") or "x"


# --------------------------------------------------------------------
# Optional ANTHROPIC_API_KEY guard
# --------------------------------------------------------------------


def has_anthropic_credentials() -> bool:
    """True iff the environment has a non-empty `ANTHROPIC_API_KEY`."""
    return bool(os.environ.get("ANTHROPIC_API_KEY", "").strip())
