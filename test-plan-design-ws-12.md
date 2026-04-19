# Test plan — Workstream WS-12 Cloud LLM-reasoning tool + iriai runtime

## Workstream summary

WS-12 owns two tightly coupled deliverables:

1. **R-22 — Cloud `AgentRuntime` wiring**: Extend `sample-server/sample_server/vendor_paths.py:ensure_repo_paths()` to add `~/src/iriai/iriai-build-v2/src` to `sys.path`, then import `ClaudeAgentRuntime` and `CodexAgentRuntime` from `iriai_build_v2.runtimes.{claude,codex}`. Construct a fresh `DefaultWorkflowRunner(runtimes={"agent.claude": ClaudeAgentRuntime(...), "agent.codex": CodexAgentRuntime(...), "auto": AutoApproveRuntime()})`. Must NOT modify `python-iriai-compose` and must NOT reuse `VoiceNoteTriageService.CLIWorkflowRuntime` — that path stays untouched as legacy.
2. **R-10 (LLM-reasoning half) — `debug_oncall_issue(error_text, hypothesis?)`**: A `DebugOncallIssueWorkflow` under `cloud_server/tools/reasoning/debug_oncall_issue.py` with four phases — Triage → Investigate → Validation (parallel) → DraftRCA. Per-request setup: `Feature(id=f"{call_id}:{tool_name}:{ts}", workspace_id="cloud", metadata={user_id, args})`, seed `runner.stores["call"].put("conversation_context", ...)`, call `runner.execute_workflow(workflow, feature, state)`. Register the resulting handler into WS-11's shared `POST /tools/{tool_name}/invoke` router via `register_handler("debug_oncall_issue", handler)`. Returns `ToolResultPayload` (R-27 shape).

**Upstream dependencies that must regress us:**
- **WS-00 (R-27)** owns `ToolResultPayload`, `Feature` metadata conventions, `staging_id`, and `CloudToolInvokeRequest` (the `{call_id, user_id, args, conversation_context}` REST body Pydantic model). A schema drift here must break WS-12 tests loudly.
- **WS-11** owns the shared router. Its `register_handler(name: str, handler: AsyncHandlerProtocol)` signature is the public seam. A signature change (e.g. adding a required `user_id: str` parameter, renaming `handler` to `invoke`, changing to sync) must break WS-12 registration tests loudly.

**Autonomy constraint (non-negotiable):** default regression must never call real Claude. All unit/contract/integration tests use a `FakeClaudeAgentRuntime` that returns canned replies keyed by phase. The real-Claude path is a single `@pytest.mark.slow` acceptance test excluded by default. Every assertion compares to a canned expected output — no "eyeball the RCA."

## Unit tests

File: `cloud_server/tests/unit/test_debug_oncall_workflow.py`

All unit tests are pure Python, zero network, zero subprocess, zero real `iriai_build_v2` imports — we stub `ClaudeAgentRuntime` with `FakeClaudeAgentRuntime` (defined in `cloud_server/tests/fakes/fake_claude_runtime.py`, see Autonomy notes).

### 1. Phase routing — `DebugOncallIssueWorkflow.build_phases()` returns correct ordered classes

- `build_phases()` returns `[TriagePhase, InvestigatePhase, ValidationPhase, DraftRCAPhase]` in order.
- Assert each class name and `.name` attribute individually so a rename in any one breaks the exact test for that phase.
- Assert `TriagePhase` precedes `InvestigatePhase`, which precedes `ValidationPhase`, which precedes `DraftRCAPhase` via index comparison.

### 2. Phase state hand-off — each phase consumes prior state fields it expects

Drive `DefaultWorkflowRunner.execute_workflow(workflow, feature, state)` with a `FakeClaudeAgentRuntime` pre-loaded with canned responses per phase (one response per `Ask`). Feature built via `make_feature(call_id="call-xyz", tool_name="debug_oncall_issue", args={"error_text": "KafkaTimeoutError at 12:04", "hypothesis": None})`.

Assertions on the final state (a Pydantic `DebugOncallIssueState`):
- `state.triage.symptoms == ["KafkaTimeoutError at 12:04"]` (matches canned Triage reply in fixture `claude_workflow_debug_oncall_triage.json`).
- `state.investigation.hypotheses == [...canned...]` (matches `claude_workflow_debug_oncall_investigate.json`).
- `state.validation.checks == [...canned parallel results in fixed order...]` (matches `claude_workflow_debug_oncall_validation.json`).
- `state.rca_draft.summary == "Root cause: broker rebalance during deploy."` (exact-match assertion against `claude_workflow_debug_oncall_draft.json`).
- `state.rca_draft.mentions_error_text is True` — asserted via a substring check `"KafkaTimeoutError" in state.rca_draft.body` on the canned draft body.

### 3. ValidationPhase fans out in parallel — `runner.parallel(...)` receives a list

Patch `DefaultWorkflowRunner.parallel` with a `MagicMock` that returns the canned validation results. Assert:
- It was called exactly once with a list of `>=2` `Ask` tasks.
- `fail_fast=True` (default) is used (assert keyword not explicitly overridden to False).

This is the "don't silently serialize the fanout" guard.

### 4. `Feature` id construction

Unit test `build_feature_for_tool_invocation(call_id, tool_name, args, user_id, now=fixed_ts)`:
- `feature.id == f"{call_id}:{tool_name}:{int(fixed_ts.timestamp()*1000)}"` (millisecond-precision so retried invocations within the same second produce distinct ids).
- `feature.workflow_name == "debug_oncall_issue"`.
- `feature.workspace_id == "cloud"` (hard-coded constant — a change here breaks R-22 expectation).
- `feature.name == "Debug oncall issue for call-xyz"` (human-readable), `feature.slug == "debug-oncall-issue-<call_id_slug>"` (kebab).
- `feature.metadata == {"user_id": "alice", "args": {"error_text": "KafkaTimeoutError at 12:04", "hypothesis": None}, "call_id": "call-xyz"}` — exact-match dict assertion so an unintended metadata field addition breaks the test.

### 5. `workspace_id` / metadata plumbing — runtime actually receives it

Use `FakeClaudeAgentRuntime` that records every `ask(task, **kwargs)` call. Drive a single-phase workflow through `runner.execute_workflow`. Assertions:
- First recorded call's `kwargs["workspace"]` is `None` (workspace_id `"cloud"` does not map to any registered `Workspace` — matches R-22 wiring decision).
- `kwargs["session_key"]` matches pattern `r"^[a-zA-Z0-9_.:-]+:call-xyz:debug_oncall_issue:\d+$"` — i.e., `{actor_name}:{feature.id}` per `DefaultWorkflowRunner.resolve` at `python-iriai-compose/iriai_compose/runner.py:369`.
- `feature.metadata["user_id"] == "alice"` accessible from `task.actor` path is left as a producer guarantee, not asserted on the runtime side (runtime sees only the task, not metadata).

### 6. `conversation_context` seeding — store populated before workflow runs

Handler wrapper `invoke_debug_oncall_issue(request, runner)` seeds `runner.stores["call"]` with key `"conversation_context"` BEFORE calling `runner.execute_workflow`. Assert:
- `runner.stores["call"]` is a fresh `InMemoryStore` per invocation (no cross-request leakage).
- After seeding, `await runner.stores["call"].get("conversation_context")` returns the `request.conversation_context` payload byte-identical to the request body.
- `DefaultContextProvider.resolve(["conversation_context"], feature=...)` in the workflow's first phase sees the seeded value (integration-style check using the real `DefaultContextProvider` from `iriai_compose.storage`).

### 7. Return shape — handler returns a valid `ToolResultPayload`

- `status == "ok"` on the canned happy path.
- `result` is a dict with keys `{"rca_draft": {...}, "hypotheses": [...], "validation": [...]}`.
- `summary` is the non-empty one-sentence `state.rca_draft.summary` from fixture.
- `staging_id` is echoed from the request if present, else omitted — asserted with the R-27 `ToolResultPayload.model_validate(result_dict)` round-trip.

### 8. Error propagation — runtime raises → handler returns `{status:"error"}`

`FakeClaudeAgentRuntime` seeded with `{phase: "triage", raises: RuntimeError("canned failure")}`. Assert:
- Handler catches, returns `ToolResultPayload(status="error", result={"error": "canned failure"}, summary="debug_oncall_issue failed: canned failure")`.
- Handler does NOT re-raise (router expects it to always return `ToolResultPayload`, matching WS-11 contract).
- No partial state leaks into `runner.stores["call"]` across a subsequent re-invocation with the same `call_id` (store is per-request).

## Contract tests

File: `cloud_server/tests/contract/test_ws11_router_contract.py`

### 1. `register_handler` call signature matches WS-11's router

- Import `register_handler` from `cloud_server.tools.router` (WS-11-owned module).
- Use `inspect.signature(register_handler)` and assert:
  - Parameter names are exactly `["name", "handler"]` in order.
  - `handler` parameter annotation is a callable `Protocol` matching `(CloudToolInvokeRequest) -> Awaitable[ToolResultPayload]`.
  - Return annotation is `None`.
- If WS-11 adds a new required parameter (e.g. `user_id_required: bool`), this test fails with a specific message pointing at the signature drift.

### 2. Handler signature matches the `AsyncHandlerProtocol` WS-11 expects

- Import `AsyncHandlerProtocol` (or the equivalent `Callable[[CloudToolInvokeRequest], Awaitable[ToolResultPayload]]` alias) from `cloud_server.tools.router`.
- Build the WS-12 handler via `make_debug_oncall_issue_handler(runner=make_fake_runner())`.
- Assert `isinstance_check_protocol(handler, AsyncHandlerProtocol)` via `typing.get_type_hints` on `handler.__call__` or via a runtime `@runtime_checkable` protocol.

### 3. Registration side effect — WS-12 handler is reachable through the router

- Build a `FastAPI` app with just WS-11's router (no WS-12 import).
- Call `register_handler("debug_oncall_issue", make_debug_oncall_issue_handler(runner=make_fake_runner()))`.
- Use `httpx.AsyncClient` with `ASGITransport` (no real network) to `POST /tools/debug_oncall_issue/invoke` with body `CloudToolInvokeRequest(call_id="call-xyz", user_id="alice", args={"error_text":"..."}, conversation_context={...})`.
- Response is `200 OK` with body matching `ToolResultPayload` schema.
- Response `result["rca_draft"]["body"]` contains the canned substring `"Root cause: broker rebalance"`.

### 4. Producer-side: `ToolResultPayload` shape

- Drive the handler directly with a canned request; assert the returned `ToolResultPayload`:
  - `ToolResultPayload.model_validate(payload.model_dump())` round-trips byte-identical.
  - `payload.status in ("ok", "error")`.
  - `payload.summary` is `str` and `len(payload.summary) > 0`.
  - `payload.result` is a `dict[str, Any]`.
- Use `cloud_server.events.schemas.ToolResultPayload` import directly so a WS-00 rename/field-removal fails import at collection time.

### 5. Consumer-side: router serializes `ToolResultPayload` as expected

- Same test-app setup as (3). POST the canned request; assert the HTTP response JSON body, once parsed, validates against `ToolResultPayload` from the **TS Zod twin** if available via a cross-language fixture. Pragmatic form: load `packages/api-types/fixtures/tool_result.ok.json` (WS-00 deliverable) and assert the HTTP response body is a superset-compatible dict (every key present in fixture appears with the same type in the response).

### 6. Regression guard — WS-00 `ToolResultPayload` field rename breaks us

- A frozen canonical-payload test: `ToolResultPayload.model_fields.keys() >= {"staging_id", "status", "result", "summary"}`.
- If WS-00 ever drops or renames `summary`, `result`, or `status`, this test fails at collection. Matches the "WS-00 changes break WS-12" non-negotiable.

### 7. Regression guard — WS-11 `register_handler` signature rename breaks us

- `inspect.signature(register_handler).parameters.keys() == dict_keys(["name", "handler"])`.
- If WS-11 adds `user_id_required` or renames `handler` to `invoke`, this test fails at collection. Matches the "WS-11 changes break WS-12" non-negotiable.

## Mock contract

File: `cloud_server/tests/conftest.py` (shared fixtures)

### Relationship to WS-11

Per workstreams.md WS-12 Mock-contract line, the shared stub from WS-11 already covers `POST /tools/debug_oncall_issue/invoke` for downstream consumers (WS-09, WS-14, WS-15). WS-12 does NOT duplicate that stub — we use WS-11's registry and swap in a WS-12-owned handler backed by a fake workflow runner.

### Fixture: `fake_claude_runtime`

```python
@pytest.fixture
def fake_claude_runtime() -> FakeClaudeAgentRuntime:
    """A fully canned AgentRuntime. Returns fixture JSON keyed by phase name."""
    return FakeClaudeAgentRuntime.from_fixture_dir(
        Path(__file__).parent / "fixtures" / "claude_workflow"
    )
```

`FakeClaudeAgentRuntime` contract:
- Inherits from `iriai_compose.runner.AgentRuntime`.
- Implements `async def ask(self, task, **kwargs) -> Any` — NOT the deprecated `invoke()`.
- Dispatches by inspecting `_current_phase_var.get()` (imported from `iriai_compose.runner`) to pick the right fixture, or by `task.actor.name`, whichever is more stable.
- If `task.output_type` is a `BaseModel` subclass, returns `output_type.model_validate(fixture_dict)` so the workflow's downstream Pydantic expectations hold.
- Records every `ask` invocation in a `self.calls: list[RecordedCall]` for the unit-test assertions in §Unit-5.
- Raises `RuntimeError(self._raise_on_phase)` if configured (§Unit-8).

### Fixture: `fake_workflow_runner`

```python
@pytest.fixture
def fake_workflow_runner(fake_claude_runtime) -> DefaultWorkflowRunner:
    return DefaultWorkflowRunner(
        runtimes={
            "agent.claude": fake_claude_runtime,
            "agent.codex": FakeCodexAgentRuntime(),  # also canned, separate fixture dir
            "auto": AutoApproveRuntime(),  # real — AutoApproveRuntime is pure, no I/O
        },
        stores={"call": InMemoryStore(), "artifacts": InMemoryStore()},
    )
```

Downstream tests (integration, acceptance) all build on this fixture. Real `AutoApproveRuntime` is safe to use because it has no network or subprocess (see `python-iriai-compose/iriai_compose/runtimes/__init__.py`).

### Fixture: `cloud_tool_router_app`

```python
@pytest.fixture
def cloud_tool_router_app(fake_workflow_runner) -> FastAPI:
    """Builds the FastAPI app with WS-11's router + WS-12's handler registered
    against the fake runner. Use with httpx.AsyncClient(ASGITransport)."""
    app = FastAPI()
    app.include_router(ws11_router)
    register_handler(
        "debug_oncall_issue",
        make_debug_oncall_issue_handler(runner=fake_workflow_runner),
    )
    return app
```

## Integration tests

File: `cloud_server/tests/integration/test_debug_oncall_integration.py`

These tests exercise the full WS-12 + WS-11 stack with the real `iriai-build-v2` `sys.path` plumbing, but still use `FakeClaudeAgentRuntime`. No real Claude SDK calls.

### 1. `vendor_paths.ensure_repo_paths()` adds `iriai-build-v2/src`

- Clear `sys.path` of `iriai-build-v2` prefixes; reset `sys.modules` of `iriai_build_v2.*`.
- Call `vendor_paths.ensure_repo_paths()`.
- Assert `any(p.endswith("iriai-build-v2/src") for p in sys.path)`.
- `import iriai_build_v2.runtimes.claude` — assert `ClaudeAgentRuntime` class resolves and is a subclass of `iriai_compose.runner.AgentRuntime`.
- `import iriai_build_v2.runtimes.codex` — same for `CodexAgentRuntime`.

Skip with a clear `pytest.skip("iriai-build-v2 checkout not at ~/src/iriai/...")` if the expected checkout is absent, so CI in a clean shell reports the skip rather than a hard fail; assert in `slow` acceptance that the checkout IS present (demo-box invariant).

### 2. `DefaultWorkflowRunner.execute_workflow` end-to-end with fake runtimes

- Build runner via the exact production factory `make_cloud_workflow_runner()` (imports real `ClaudeAgentRuntime`, `CodexAgentRuntime`), then monkey-patch its `runtimes["agent.claude"]` attribute to a `FakeClaudeAgentRuntime` AFTER construction. This asserts the production factory imports succeed and the wiring points are where WS-12 says they are.
- Drive a full `DebugOncallIssueWorkflow` run through `runner.execute_workflow(workflow, feature, state)`.
- Assert final state matches the canned four-phase expected output (identical assertions to §Unit-2 but through the real runner, not a stubbed one).

### 3. Server logs route through `agent.claude` key (not legacy `CLIWorkflowRuntime`)

- Attach a `caplog` or test logger to `iriai_compose.runner` at `DEBUG` level.
- Run the handler.
- Assert the log captures a message containing the resolver key `"agent.claude"` (DefaultWorkflowRunner `_resolve_runtime` logs or emits a span we can assert on — if not, add one at WS-12 implementation time so this test can pin it).
- Assert NO log message mentions `"CLIWorkflowRuntime"` or the legacy `BackendSession` class name — that path must NOT activate for this tool.
- Additional belt-and-suspenders check: `isinstance(runner._runtimes["agent.claude"], FakeClaudeAgentRuntime)` AND `"agent" not in runner._runtimes` (the legacy default key `"agent"` from the deprecated `agent_runtime=` param must not be populated).

### 4. Handler reachable via real router + real FastAPI app

- Use the real production `create_app()` (WS-02 / WS-07 / WS-11 / WS-12 all mount here) — but inject `FakeClaudeAgentRuntime` via a dependency-override hook (e.g., an app-state factory that tests can rebind).
- `httpx.AsyncClient(ASGITransport(app=app))` — `POST /tools/debug_oncall_issue/invoke` with canned request.
- Assert 200 + canned response body.
- Assert the router's handler registry at `app.state.tool_handlers["debug_oncall_issue"]` is the WS-12 handler (identity check).

### 5. `conversation_context` flows from HTTP body → store → workflow's first phase

- POST with `conversation_context={"utterances": [{"speaker":"self","text":"Kafka's timing out","confirmed":true}]}`.
- `FakeClaudeAgentRuntime` captures `kwargs["context"]` on the first `ask` call (populated by `DefaultContextProvider.resolve(["conversation_context"], feature=...)`).
- Assert the captured context string contains the verbatim utterance text `"Kafka's timing out"`.
- Matches R-22 acceptance language on context seeding.

### 6. Multi-request isolation — two concurrent invocations do not cross-contaminate

- `asyncio.gather` two `POST /tools/debug_oncall_issue/invoke` calls with different `call_id`s and different `error_text`.
- Each response echoes its own call_id in `result.metadata.call_id`.
- `runner.stores["call"]` after both complete contains only the last — OR better, the production factory builds a fresh runner (or fresh per-request store) per invocation; this test asserts that property. A regression where requests share a mutable store fails loudly.

## Acceptance test

File: `cloud_server/tests/acceptance/test_debug_oncall_acceptance.py`

### 1. Default regression path — fake runtime

- Start the production FastAPI app in a pytest process via `uvicorn` lifespan on a random port (or `httpx.AsyncClient(ASGITransport)` for speed).
- `curl`-equivalent: `POST /tools/debug_oncall_issue/invoke` with `{"call_id":"call-demo","user_id":"bob","args":{"error_text":"KafkaTimeoutError at 12:04","hypothesis":"broker rebalance"},"conversation_context":{...}}`.
- Assert response status 200.
- Assert `response.json()["status"] == "ok"`.
- Assert `response.json()["summary"] == "Root cause: broker rebalance during deploy."` (exact match against canned fixture `claude_workflow_debug_oncall_draft.json`).
- Assert `"KafkaTimeoutError" in response.json()["result"]["rca_draft"]["body"]` — the "RCA mentions the input error" requirement from workstreams.md WS-12 acceptance signal. This assertion is honest because the fake runtime's canned draft fixture is authored to include the error text; if the wiring drops the error text on the floor, the fixture substitution in the fake runtime still produces the canned body but the `error_text` never flows in, causing a different test (the `conversation_context` flow test §Integration-5) to fail.

### 2. `slow` — real Claude acceptance

Marked `@pytest.mark.slow` and excluded from default `pytest` via `addopts = -m "not slow"` in `pyproject.toml`.

- Build production runner with real `ClaudeAgentRuntime(api_key=os.environ["ANTHROPIC_API_KEY"])`.
- POST the same canned request.
- Assertions are loosened — we cannot exact-match a real LLM output — but:
  - `response.json()["status"] == "ok"` (hard).
  - `"kafka" in response.json()["result"]["rca_draft"]["body"].lower()` (hard — the model must at least name-drop the error's domain).
  - `len(response.json()["result"]["rca_draft"]["body"]) > 100` (sanity — not a blank/one-line draft).
  - No "looks right by eye" assertions.
- Skipped if `ANTHROPIC_API_KEY` is unset (so the test suite still runs in CI without secrets).

## Regression hooks

Add to `cloud_server/pyproject.toml` (or `pytest.ini`):

```toml
[tool.pytest.ini_options]
markers = [
    "slow: real-Claude or long-running; excluded from default regression",
    "integration: requires real iriai-build-v2 checkout",
]
addopts = "-m 'not slow'"
```

Default regression command (CI + local dev): `pytest cloud_server/tests/`.
- Runs Unit + Contract + Mock-contract + Integration + Acceptance (fake).
- Excludes `slow` real-Claude.
- Skips `integration` tests that need the real `iriai-build-v2` checkout if the checkout isn't mounted (see §Integration-1 skip rationale).

Slow acceptance command (demo-day morning + on-PR-to-main): `pytest cloud_server/tests/ -m slow`.
- Requires `ANTHROPIC_API_KEY` and the real `iriai-build-v2` checkout.
- Exactly ONE test: `test_debug_oncall_acceptance.py::test_real_claude_rca`.

Pre-commit / pre-push hook: run the default regression (fake-runtime only) on every push touching `cloud_server/tools/reasoning/` or `cloud_server/tools/router.py` (WS-11 seam) or `cloud_server/events/schemas.py` (WS-00 seam). This surfaces both upstream-break conditions from the non-negotiable constraints.

Explicit regression triggers:
- **WS-00 `ToolResultPayload` drift** → §Contract-6 fails at collection (field rename), OR §Unit-7 + §Integration-2 fail at runtime (shape mismatch).
- **WS-11 `register_handler` drift** → §Contract-1 + §Contract-7 fail at collection (signature mismatch), §Contract-3 fails at runtime (router route missing or 404).
- **Legacy `CLIWorkflowRuntime` reintroduced** → §Integration-3 fails (log substring match).
- **`FakeClaudeAgentRuntime` drift from real `AgentRuntime` base** → §Integration-1 import chain asserts the real class exists; the fake's `issubclass(FakeClaudeAgentRuntime, AgentRuntime)` is checked at fixture construction time.

## Autonomy notes

### Fake runtime wiring

`cloud_server/tests/fakes/fake_claude_runtime.py`:

```python
from iriai_compose.runner import AgentRuntime, _current_phase_var
from iriai_compose.tasks import Ask
from pydantic import BaseModel
from pathlib import Path
import json

class RecordedCall(BaseModel):
    phase: str
    actor_name: str
    session_key: str | None
    output_type_name: str | None

class FakeClaudeAgentRuntime(AgentRuntime):
    def __init__(self, responses: dict[str, dict], raise_on_phase: str | None = None):
        self._responses = responses       # phase_name -> canned dict
        self._raise_on_phase = raise_on_phase
        self.calls: list[RecordedCall] = []

    @classmethod
    def from_fixture_dir(cls, fixture_dir: Path) -> "FakeClaudeAgentRuntime":
        responses = {}
        for f in fixture_dir.glob("claude_workflow_*.json"):
            # claude_workflow_debug_oncall_triage.json -> "triage"
            phase = f.stem.replace("claude_workflow_debug_oncall_", "")
            responses[phase] = json.loads(f.read_text())
        return cls(responses)

    async def ask(self, task: Ask, **kwargs) -> object:
        phase = _current_phase_var.get() or "unknown"
        self.calls.append(RecordedCall(
            phase=phase,
            actor_name=task.actor.name,
            session_key=kwargs.get("session_key"),
            output_type_name=task.output_type.__name__ if task.output_type else None,
        ))
        if phase == self._raise_on_phase:
            raise RuntimeError("canned failure")
        reply = self._responses[phase]
        if task.output_type and issubclass(task.output_type, BaseModel):
            return task.output_type.model_validate(reply)
        return reply["text"] if isinstance(reply, dict) and "text" in reply else reply
```

Same pattern for `FakeCodexAgentRuntime` (only used in tests that exercise both runtime keys to prove the resolver routes correctly).

### Canned responses — where they live

`cloud_server/tests/fixtures/claude_workflow/`:
- `claude_workflow_debug_oncall_triage.json` — canned `TriageOutput` dict (symptoms, severity).
- `claude_workflow_debug_oncall_investigate.json` — canned `InvestigationOutput` dict (hypotheses list).
- `claude_workflow_debug_oncall_validation.json` — canned `ValidationOutput` dict (parallel check results).
- `claude_workflow_debug_oncall_draft.json` — canned `DraftRCAOutput` dict (`summary`, `body`, must include `"KafkaTimeoutError"` in `body` and `"Root cause: broker rebalance during deploy."` in `summary` to match acceptance assertions).
- `cloud_tool_invoke_debug_oncall.request.json` — canned `CloudToolInvokeRequest` body used across contract + integration + acceptance.
- `cloud_tool_invoke_debug_oncall.response.json` — canned expected `ToolResultPayload` response body.

Each fixture has a top-level `"_schema_version": 1` field; when WS-00 bumps schemas, fixture-upgrade is an explicit step in the PR checklist.

### Re-recording against real Claude when the workflow changes

Provide a developer script `cloud_server/tests/scripts/rerecord_claude_workflow.py`:

1. Require `ANTHROPIC_API_KEY`.
2. Build the production runner with REAL `ClaudeAgentRuntime`.
3. Wrap each phase's runtime in a tee-recorder: forwards the real call, captures the output, writes it verbatim to `cloud_server/tests/fixtures/claude_workflow/claude_workflow_debug_oncall_<phase>.json`.
4. Run the handler once with the canonical `cloud_tool_invoke_debug_oncall.request.json`.
5. Hand-review the recorded output (one human pass — sanity-check the RCA isn't obviously wrong before committing).
6. Commit the fixture bump with message `fixture: re-record debug_oncall_issue workflow against real Claude (YYYY-MM-DD)`.
7. `pytest cloud_server/tests/` must stay green against the newly recorded fixtures with no other code change — otherwise the workflow's structured-output contract has drifted and the workflow code needs updating in the same PR.

This script is explicitly NOT run in CI. It is an offline developer tool used when the workflow phases change (new phase added, output schema revised, prompt rewritten).

### Why no "eyeball the RCA" anywhere in default regression

Every `result.rca_draft.body` / `summary` assertion in Unit/Contract/Integration/Acceptance (fake) path compares to a fixture string or a fixture-sourced substring. The only place where a real LLM output is exercised is the single `@pytest.mark.slow` test, whose assertions are structural (`status == "ok"`, domain keyword presence, body length floor), not semantic. This keeps default regression deterministic, fast (<2s for the full WS-12 suite target), and free of flakes tied to Claude API availability or model version drift.
