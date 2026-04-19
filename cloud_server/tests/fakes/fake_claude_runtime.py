"""`FakeClaudeAgentRuntime` — drop-in for `ClaudeAgentRuntime` in tests.

Lives under `cloud_server/tests/fakes/` per test-plan-design-ws-12.md
§Autonomy. Inherits from the real `iriai_compose.runner.AgentRuntime`
so contract tests asserting `issubclass(FakeClaudeAgentRuntime,
AgentRuntime)` pass. The runtime is fully canned: `ask()` looks up a
fixture keyed by the active phase name (via `_current_phase_var`)
and returns either a Pydantic-validated copy of the fixture (when
`task.output_type` is a BaseModel) or the raw fixture dict.

For phases that fan out (ValidationPhase via `runner.parallel`), the
fixture is a list of `checks`; we dispatch one entry per call in
order so two parallel `Ask`s on the same phase get distinct outputs.
"""

from __future__ import annotations

import asyncio
import json
from collections import defaultdict
from pathlib import Path
from typing import Any

from pydantic import BaseModel

from cloud_server.tools.reasoning.vendor_paths import ensure_repo_paths

ensure_repo_paths()

from iriai_compose.runner import (  # noqa: E402
    AgentRuntime,
    _current_phase_var,
)


class RecordedCall(BaseModel):
    """One observed `ask` invocation. Tests assert against `runtime.calls`."""

    phase: str
    actor_name: str
    actor_resolver: str
    session_key: str | None = None
    workspace_id: str | None = None
    output_type_name: str | None = None
    context: str | None = None


class FakeClaudeAgentRuntime(AgentRuntime):
    """Canned `AgentRuntime` for default-regression tests.

    Constructor parameters
    ----------------------
    responses:
        Map of phase-name → fixture payload. For single-call phases
        (triage/investigate/draft_rca) the payload is a dict matching
        the phase's `output_type`. For the ValidationPhase the payload
        is the full ValidationOutput dict (`{"checks": [...]}`); we
        dispatch one `checks[i]` per call within that phase.
    raise_on_phase:
        If set, `ask()` raises ``RuntimeError("canned failure")`` the
        first time it sees that phase name. Used for §Unit-8 error-path
        assertions.
    """

    name = "fake-claude"

    def __init__(
        self,
        responses: dict[str, Any] | None = None,
        *,
        raise_on_phase: str | None = None,
    ) -> None:
        self._responses: dict[str, Any] = responses or {}
        self._raise_on_phase = raise_on_phase
        self.calls: list[RecordedCall] = []
        # Per-phase round-robin index for parallel-fanout phases.
        self._phase_call_count: dict[str, int] = defaultdict(int)
        # Lock so concurrent ValidationPhase tasks see distinct indices.
        self._lock = asyncio.Lock()

    @classmethod
    def from_fixture_dir(cls, fixture_dir: Path) -> "FakeClaudeAgentRuntime":
        """Load all `claude_workflow_debug_oncall_*.json` files from `fixture_dir`."""
        responses: dict[str, Any] = {}
        for f in sorted(fixture_dir.glob("claude_workflow_debug_oncall_*.json")):
            phase_key = f.stem.replace("claude_workflow_debug_oncall_", "")
            data = json.loads(f.read_text())
            data.pop("_schema_version", None)
            responses[phase_key] = data
        return cls(responses)

    async def ask(self, task: Any, **kwargs: Any) -> Any:  # type: ignore[override]
        phase = _current_phase_var.get() or "unknown"

        actor = task.actor
        actor_resolver = getattr(actor, "resolver", "agent")
        workspace = kwargs.get("workspace")
        workspace_id = getattr(workspace, "id", None) if workspace is not None else None
        out_type = task.output_type
        recorded = RecordedCall(
            phase=phase,
            actor_name=actor.name,
            actor_resolver=actor_resolver,
            session_key=kwargs.get("session_key"),
            workspace_id=workspace_id,
            output_type_name=out_type.__name__ if out_type else None,
            context=kwargs.get("context"),
        )
        self.calls.append(recorded)

        if self._raise_on_phase and phase == self._raise_on_phase:
            raise RuntimeError("canned failure")

        if phase not in self._responses:
            raise KeyError(
                f"FakeClaudeAgentRuntime has no canned response for phase {phase!r}; "
                f"loaded phases: {sorted(self._responses)}"
            )

        payload = self._responses[phase]

        # Parallel-fanout phases (currently just `validation`): the
        # fixture is the full ValidationOutput; we hand back ONE check
        # per call in deterministic order so two concurrent Ask tasks
        # get distinct CheckResult dicts.
        if isinstance(payload, dict) and "checks" in payload and isinstance(payload["checks"], list):
            async with self._lock:
                idx = self._phase_call_count[phase]
                self._phase_call_count[phase] += 1
            checks = payload["checks"]
            # Wrap-around if the workflow asks for more than we have —
            # safer than IndexError surfacing as a TaskExecutionError
            # mid-fanout.
            check = checks[idx % len(checks)]
            return _coerce_to_output(task, check)

        return _coerce_to_output(task, payload)


def _coerce_to_output(task: Any, payload: Any) -> Any:
    """Validate `payload` against `task.output_type` if a BaseModel is set."""
    out_type = task.output_type
    if out_type is not None and isinstance(out_type, type) and issubclass(out_type, BaseModel):
        return out_type.model_validate(payload)
    return payload
