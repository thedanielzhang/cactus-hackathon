"""Literal-path alias for the WS-07 LLM acceptance signal.

`workstreams.md §WS-07` cites
`pytest cloud_server/tests/test_infer_llm.py::test_curl_equivalent`
as the curl-equivalent acceptance command for `POST /infer/llm`. The
test body is a copy of the canonical one in `ws_07_acceptance.py`;
duplicating the fixtures here (rather than importing the bare test
function) is the only way to make pytest collect it with its required
fixtures scoped to this module.
"""

from __future__ import annotations

import json
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from cloud_server.app import create_app
from cloud_server.events import InMemoryEventLog
from cloud_server.inference import CactusLMCompleteResult


_FIXTURES = Path(__file__).parent / "fixtures"


# WS-07 gates CP2 — same mapping as `ws_07_acceptance.py`. Per DEC-035.
pytestmark = pytest.mark.cp2


@pytest.fixture
def event_log() -> InMemoryEventLog:
    return InMemoryEventLog()


@pytest.fixture
def app(event_log: InMemoryEventLog):
    return create_app(seed_demo=False, event_log=event_log)


@pytest.fixture
def client(app):
    with TestClient(app) as c:
        yield c


@pytest.mark.acceptance
def test_curl_equivalent(client: TestClient) -> None:
    """`curl -X POST /infer/llm -d '@llm_fixture.json'` <3s, returns a
    `CactusLMCompleteResult`-shaped completion."""
    payload = json.loads((_FIXTURES / "llm_request_ios.json").read_text())
    start = time.perf_counter()
    response = client.post("/infer/llm", json=payload)
    elapsed = time.perf_counter() - start
    assert response.status_code == 200
    assert elapsed < 3.0, f"acceptance: /infer/llm took {elapsed:.2f}s (>3s)"
    parsed = CactusLMCompleteResult.model_validate(response.json())
    assert parsed.functionCalls is not None and len(parsed.functionCalls) >= 1
