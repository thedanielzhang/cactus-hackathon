"""`debug_oncall_issue` LLM-reasoning workflow (R-10 LLM half).

Four sequential phases:

  1. **TriagePhase** — parse `error_text`, extract symptoms + severity.
     Output: ``TriageOutput``.
  2. **InvestigatePhase** — produce candidate hypotheses given triage.
     Output: ``InvestigationOutput``.
  3. **ValidationPhase** — fan out one ``Ask`` per hypothesis through
     ``runner.parallel(..., fail_fast=True)`` to validate against
     ``conversation_context``. Output: ``ValidationOutput``.
  4. **DraftRCAPhase** — assemble a single RCA draft mentioning the
     original ``error_text`` verbatim plus the highest-confidence
     hypothesis. Output: ``DraftRCAOutput``.

Per-request wiring lives in ``handler.invoke_debug_oncall_issue`` —
this module only owns the workflow, phase, and state schemas. The
actual ``DefaultWorkflowRunner`` is built by
``cloud_server.tools.reasoning.runner_factory.make_cloud_workflow_runner``.

The workflow runs through ``agent.claude`` (R-22). The legacy
``CLIWorkflowRuntime`` in ``VoiceNoteTriageService`` stays UNTOUCHED —
this workflow never routes through it.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from cloud_server.tools.reasoning.vendor_paths import ensure_repo_paths

ensure_repo_paths()

from iriai_compose import (  # noqa: E402
    AgentActor,
    Ask,
    Feature,
    Phase,
    Role,
    Workflow,
)
from iriai_compose.runner import _current_phase_var  # noqa: E402


# --------------------------------------------------------------------
# Phase output schemas
# --------------------------------------------------------------------


class _PhaseModel(BaseModel):
    """Shared config: forbid extras so fixture drift fails loudly."""

    model_config = ConfigDict(extra="forbid")


class TriageOutput(_PhaseModel):
    """Symptoms + severity extracted from `error_text`."""

    symptoms: list[str] = Field(default_factory=list)
    severity: Literal["low", "medium", "high", "critical"] = "medium"


class Hypothesis(_PhaseModel):
    """One candidate root-cause hypothesis."""

    label: str
    rationale: str
    confidence: float = Field(ge=0.0, le=1.0)


class InvestigationOutput(_PhaseModel):
    """Ordered list of hypotheses."""

    hypotheses: list[Hypothesis]


class CheckResult(_PhaseModel):
    """Validation outcome for a single hypothesis."""

    hypothesis_label: str
    supported: bool
    evidence: str


class ValidationOutput(_PhaseModel):
    """Parallel-fanout check results, one per hypothesis."""

    checks: list[CheckResult]


class DraftRCAOutput(_PhaseModel):
    """Final RCA draft (summary + body)."""

    summary: str
    body: str


# --------------------------------------------------------------------
# Workflow state
# --------------------------------------------------------------------


class DebugOncallIssueState(BaseModel):
    """Mutable state threaded through the four phases.

    Inputs (set by the handler before `runner.execute_workflow`):
      - ``error_text``: raw error string from the caller.
      - ``hypothesis``: optional caller-supplied hint (passed through
        as-is to the InvestigatePhase).
      - ``call_id``: surfaced into Feature.metadata; kept on state for
        ergonomics inside phase code.

    Outputs (written by phases as they complete):
      - ``triage`` — TriagePhase
      - ``investigation`` — InvestigatePhase
      - ``validation`` — ValidationPhase
      - ``rca_draft`` — DraftRCAPhase
    """

    model_config = ConfigDict(arbitrary_types_allowed=True)

    error_text: str
    hypothesis: str | None = None
    call_id: str

    triage: TriageOutput | None = None
    investigation: InvestigationOutput | None = None
    validation: ValidationOutput | None = None
    rca_draft: DraftRCAOutput | None = None


# --------------------------------------------------------------------
# Actors — all resolve to the `agent.claude` runtime key (R-22)
# --------------------------------------------------------------------

# Per-actor names use distinct slugs so `runner.parallel(...)` in the
# ValidationPhase doesn't trip the "same AgentActor in two parallel
# tasks" guard in iriai_compose.runner.WorkflowRunner.parallel.

TRIAGE_ACTOR = AgentActor(
    name="oncall-triager",
    role=Role(
        name="oncall-triager",
        prompt=(
            "You are an SRE triage assistant. Read the supplied error text "
            "and conversation context, extract concrete symptoms (one per "
            "list entry, verbatim from the source where possible), and "
            "assign a severity from {low, medium, high, critical}."
        ),
    ),
    context_keys=["conversation_context"],
    resolver="agent.claude",
)

INVESTIGATE_ACTOR = AgentActor(
    name="oncall-investigator",
    role=Role(
        name="oncall-investigator",
        prompt=(
            "You are an SRE investigator. Given the triage output and any "
            "caller-supplied hypothesis, propose 2-4 candidate root-cause "
            "hypotheses ordered by confidence. Each hypothesis must include "
            "a short label, a one-sentence rationale, and a confidence in "
            "[0.0, 1.0]."
        ),
    ),
    context_keys=["conversation_context"],
    resolver="agent.claude",
)


def _make_validator_actor(idx: int) -> AgentActor:
    """One validator per hypothesis so `runner.parallel` doesn't collide."""
    return AgentActor(
        name=f"oncall-validator-{idx}",
        role=Role(
            name="oncall-validator",
            prompt=(
                "You are an SRE validator. Given a single root-cause "
                "hypothesis and the available conversation context, decide "
                "whether the evidence supports the hypothesis. Return "
                "supported=true/false plus a one-sentence evidence string."
            ),
        ),
        context_keys=["conversation_context"],
        resolver="agent.claude",
    )


DRAFTER_ACTOR = AgentActor(
    name="oncall-rca-drafter",
    role=Role(
        name="oncall-rca-drafter",
        prompt=(
            "You are an SRE RCA drafter. Compose an RCA draft with a "
            "one-sentence `summary` and a multi-paragraph `body`. The "
            "body MUST mention the original error text verbatim and "
            "name the highest-confidence supported hypothesis."
        ),
    ),
    context_keys=["conversation_context"],
    resolver="agent.claude",
)


# --------------------------------------------------------------------
# Phases
# --------------------------------------------------------------------


def _format_input_block(state: DebugOncallIssueState) -> str:
    """Render workflow inputs as a deterministic prompt block.

    Used as the `prompt` body for each Ask so the runtime sees the
    same payload regardless of ContextProvider gymnastics. Tests assert
    on this format too — keep it stable.
    """
    lines = [
        f"error_text: {state.error_text}",
        f"call_id: {state.call_id}",
    ]
    if state.hypothesis:
        lines.append(f"caller_hypothesis: {state.hypothesis}")
    return "\n".join(lines)


class TriagePhase(Phase):
    name = "triage"

    async def execute(self, runner, feature: Feature, state: DebugOncallIssueState) -> DebugOncallIssueState:  # type: ignore[override]
        result = await runner.run(
            Ask(
                actor=TRIAGE_ACTOR,
                prompt=(
                    "Triage the following on-call error. Extract symptoms "
                    "and assign a severity.\n\n"
                    + _format_input_block(state)
                ),
                output_type=TriageOutput,
            ),
            feature,
            phase_name=self.name,
        )
        if not isinstance(result, TriageOutput):
            result = TriageOutput.model_validate(result)
        state.triage = result
        return state


class InvestigatePhase(Phase):
    name = "investigate"

    async def execute(self, runner, feature: Feature, state: DebugOncallIssueState) -> DebugOncallIssueState:  # type: ignore[override]
        if state.triage is None:
            raise ValueError("InvestigatePhase requires state.triage to be set")
        triage_block = state.triage.model_dump_json(indent=2)
        result = await runner.run(
            Ask(
                actor=INVESTIGATE_ACTOR,
                prompt=(
                    "Propose 2-4 candidate root-cause hypotheses for the "
                    "triaged error.\n\n"
                    + _format_input_block(state)
                    + f"\n\ntriage:\n{triage_block}"
                ),
                output_type=InvestigationOutput,
            ),
            feature,
            phase_name=self.name,
        )
        if not isinstance(result, InvestigationOutput):
            result = InvestigationOutput.model_validate(result)
        state.investigation = result
        return state


class ValidationPhase(Phase):
    name = "validation"

    async def execute(self, runner, feature: Feature, state: DebugOncallIssueState) -> DebugOncallIssueState:  # type: ignore[override]
        # Ensure the phase context var reflects ValidationPhase even when
        # `runner.execute_workflow` is bypassed (some unit tests drive
        # phases individually via `ValidationPhase().execute(...)`). The
        # `WorkflowRunner.parallel` helper calls `runner.run(task, feature)`
        # without a `phase_name=` kwarg, so without this explicit set the
        # phase var would leak the previous phase's name and fake runtimes
        # would look up the wrong fixture.
        _current_phase_var.set(self.name)
        if state.investigation is None or not state.investigation.hypotheses:
            # No hypotheses → nothing to validate. Record empty list and
            # let DraftRCAPhase handle the degenerate path.
            state.validation = ValidationOutput(checks=[])
            return state

        tasks = []
        for idx, hyp in enumerate(state.investigation.hypotheses):
            actor = _make_validator_actor(idx)
            hyp_block = hyp.model_dump_json(indent=2)
            tasks.append(
                Ask(
                    actor=actor,
                    prompt=(
                        "Validate this single hypothesis against the "
                        "conversation context.\n\n"
                        + _format_input_block(state)
                        + f"\n\nhypothesis:\n{hyp_block}"
                    ),
                    output_type=CheckResult,
                )
            )

        # fail_fast=True is the default; we pass it explicitly so a
        # downstream change to the kwarg default cannot silently flip
        # us to fail_fast=False (test-plan §Unit-3 asserts the keyword
        # is NOT explicitly overridden to False).
        results = await runner.parallel(tasks, feature, fail_fast=True)
        normalized: list[CheckResult] = []
        for r in results:
            if isinstance(r, CheckResult):
                normalized.append(r)
            else:
                normalized.append(CheckResult.model_validate(r))
        state.validation = ValidationOutput(checks=normalized)
        return state


class DraftRCAPhase(Phase):
    name = "draft_rca"

    async def execute(self, runner, feature: Feature, state: DebugOncallIssueState) -> DebugOncallIssueState:  # type: ignore[override]
        if state.investigation is None or state.validation is None:
            raise ValueError(
                "DraftRCAPhase requires investigation + validation state"
            )

        # Pick the highest-confidence supported hypothesis; fall back to
        # the highest-confidence overall if nothing was supported.
        supported = [
            (chk, hyp)
            for chk, hyp in zip(
                state.validation.checks, state.investigation.hypotheses, strict=False
            )
            if chk.supported
        ]
        if supported:
            chosen_hyp = max(supported, key=lambda pair: pair[1].confidence)[1]
        elif state.investigation.hypotheses:
            chosen_hyp = max(
                state.investigation.hypotheses,
                key=lambda h: h.confidence,
            )
        else:
            chosen_hyp = None

        chosen_block = (
            chosen_hyp.model_dump_json(indent=2) if chosen_hyp else "(none)"
        )
        result = await runner.run(
            Ask(
                actor=DRAFTER_ACTOR,
                prompt=(
                    "Draft an RCA. The body MUST mention the original "
                    "error text verbatim and name the chosen hypothesis.\n\n"
                    + _format_input_block(state)
                    + f"\n\nchosen_hypothesis:\n{chosen_block}"
                ),
                output_type=DraftRCAOutput,
            ),
            feature,
            phase_name=self.name,
        )
        if not isinstance(result, DraftRCAOutput):
            result = DraftRCAOutput.model_validate(result)
        state.rca_draft = result
        return state


# --------------------------------------------------------------------
# Workflow
# --------------------------------------------------------------------


class DebugOncallIssueWorkflow(Workflow):
    """Four-phase RCA workflow for the `debug_oncall_issue` cloud tool.

    Per workstreams.md §WS-12 / PRD R-10: phases run via
    ``DefaultWorkflowRunner.execute_workflow`` against the
    ``agent.claude`` resolver. The acceptance signal asserts the
    log path goes through ``agent.claude`` (not the legacy
    ``CLIWorkflowRuntime``).
    """

    name = "debug_oncall_issue"

    def build_phases(self) -> list[type[Phase]]:
        return [TriagePhase, InvestigatePhase, ValidationPhase, DraftRCAPhase]
