"""Round-trip + schema acceptance tests for R-27 / WS-00.

Acceptance signal from workstreams.md §WS-00:
    pytest cloud_server/tests/test_schemas_round_trip.py and
    pnpm --filter api-types test both pass; a fixture envelope encodes
    in Python, parses in TS, re-encodes, parses back in Python —
    byte-identical.

This file owns the Python half and the cross-language half. The TS half
lives at `packages/api-types/tests/`.

The cross-language leg runs a subprocess `pnpm --filter api-types exec
tsx scripts/roundtrip.ts` that reads an envelope JSON on stdin, parses
it with Zod, re-emits canonical JSON on stdout. If the `pnpm` binary
or the `api-types` package isn't installed (offline / fresh-clone state),
the cross-language test skips with a clear marker — the intra-language
round-trip (Python → JSON → Python) always runs.
"""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest
from pydantic import ValidationError

from cloud_server.events import (
    EVENT_KINDS,
    EventEnvelope,
    ToolStagedPayload,
    UtterancePayload,
    make_staging_id,
)


REPO_ROOT = Path(__file__).resolve().parents[2]
EVENTS_FIXTURE = REPO_ROOT / "packages" / "api-types" / "fixtures" / "events.json"
STAGING_IDS_FIXTURE = (
    REPO_ROOT / "packages" / "api-types" / "fixtures" / "staging_ids.json"
)
API_TYPES_DIR = REPO_ROOT / "packages" / "api-types"


# --------------------------------------------------------------------
# Unit — envelope + payload well-formedness
# --------------------------------------------------------------------


def test_envelope_rejects_unknown_kind() -> None:
    with pytest.raises(ValidationError):
        EventEnvelope.model_validate(
            {
                "event_id": "e1",
                "call_id": "c1",
                "kind": "bogus",
                "subject": "bogus",
                "ts": "2026-04-19T10:00:00Z",
                "payload": {"kind": "bogus"},
            }
        )


def test_envelope_subject_must_equal_kind() -> None:
    with pytest.raises(ValidationError):
        EventEnvelope.model_validate(
            {
                "event_id": "e1",
                "call_id": "c1",
                "kind": "utterance",
                "subject": "topic_changed",  # mismatched
                "ts": "2026-04-19T10:00:00Z",
                "payload": {
                    "kind": "utterance",
                    "speaker": "self",
                    "text": "hi",
                    "confirmed": True,
                    "ts_started": "2026-04-19T10:00:00Z",
                    "ts_ended": "2026-04-19T10:00:01Z",
                },
            }
        )


def test_envelope_rejects_extra_fields() -> None:
    with pytest.raises(ValidationError):
        EventEnvelope.model_validate(
            {
                "event_id": "e1",
                "call_id": "c1",
                "kind": "utterance",
                "subject": "utterance",
                "ts": "2026-04-19T10:00:00Z",
                "injected": "foo",  # extra=forbid should reject
                "payload": {
                    "kind": "utterance",
                    "speaker": "self",
                    "text": "hi",
                    "confirmed": True,
                    "ts_started": "2026-04-19T10:00:00Z",
                    "ts_ended": "2026-04-19T10:00:01Z",
                },
            }
        )


def test_utterance_payload_speaker_enum() -> None:
    with pytest.raises(ValidationError):
        UtterancePayload.model_validate(
            {
                "kind": "utterance",
                "speaker": "bystander",
                "text": "hi",
                "confirmed": True,
                "ts_started": "2026-04-19T10:00:00Z",
                "ts_ended": "2026-04-19T10:00:01Z",
            }
        )


def test_utterance_ts_ordering() -> None:
    with pytest.raises(ValidationError):
        UtterancePayload.model_validate(
            {
                "kind": "utterance",
                "speaker": "self",
                "text": "hi",
                "confirmed": True,
                "ts_started": "2026-04-19T10:00:05Z",
                "ts_ended": "2026-04-19T10:00:01Z",
            }
        )


def test_tool_staged_tool_kind_enum() -> None:
    with pytest.raises(ValidationError):
        ToolStagedPayload.model_validate(
            {
                "kind": "tool_staged",
                "staging_id": "abcdef012345",
                "tool": "check_local_inventory",
                "args": {"item": "salmon"},
                "rationale": "r",
                "tool_kind": "network",
            }
        )


def test_seq_is_optional_on_producer_side() -> None:
    env = EventEnvelope.model_validate(
        {
            "event_id": "e1",
            "call_id": "c1",
            "kind": "call_started",
            "subject": "call_started",
            "ts": "2026-04-19T10:00:00Z",
            "payload": {
                "kind": "call_started",
                "caller_id": "alice",
                "callee_id": "bob",
            },
        }
    )
    assert env.seq is None


# --------------------------------------------------------------------
# Fixture corpus — one example per kind
# --------------------------------------------------------------------


def _load_events_fixture() -> list[dict]:
    assert EVENTS_FIXTURE.exists(), f"missing fixture: {EVENTS_FIXTURE}"
    with EVENTS_FIXTURE.open() as fh:
        return json.load(fh)


def test_fixture_has_one_example_per_kind() -> None:
    fixtures = _load_events_fixture()
    kinds_present = {fx["kind"] for fx in fixtures}
    for k in EVENT_KINDS:
        assert k in kinds_present, f"missing fixture for kind={k!r}"


@pytest.mark.parametrize("fx", _load_events_fixture(), ids=lambda fx: fx["kind"])
def test_fixture_parses_with_pydantic(fx: dict) -> None:
    env = EventEnvelope.model_validate(fx)
    assert env.kind == fx["kind"]
    assert env.subject == env.kind
    assert env.payload.kind == env.kind


# --------------------------------------------------------------------
# Intra-language round-trip (Python → JSON → Python == original)
# --------------------------------------------------------------------


@pytest.mark.parametrize("fx", _load_events_fixture(), ids=lambda fx: fx["kind"])
def test_python_internal_round_trip(fx: dict) -> None:
    env = EventEnvelope.model_validate(fx)
    # by_alias=False is the default; the point is to serialize and
    # re-parse the Pydantic output without any extra processing.
    as_json = env.model_dump_json()
    re_env = EventEnvelope.model_validate_json(as_json)
    assert re_env == env


# --------------------------------------------------------------------
# Cross-language round-trip (Python → TS Zod → Python)
# --------------------------------------------------------------------


def _pnpm_roundtrip_available() -> bool:
    if shutil.which("pnpm") is None:
        return False
    node_modules = API_TYPES_DIR / "node_modules"
    script = API_TYPES_DIR / "scripts" / "roundtrip.ts"
    return node_modules.exists() and script.exists()


@pytest.mark.skipif(
    not _pnpm_roundtrip_available(),
    reason="pnpm install has not been run in packages/api-types; "
    "cross-language parity test skipped. Run `pnpm install` in that "
    "package to enable.",
)
@pytest.mark.parametrize("fx", _load_events_fixture(), ids=lambda fx: fx["kind"])
def test_cross_language_round_trip(fx: dict) -> None:
    """Python → JSON → TS Zod parse + re-emit → Python parse — byte-identical."""
    original_json = json.dumps(fx, sort_keys=True, separators=(",", ":"))
    proc = subprocess.run(
        [
            "pnpm",
            "--silent",
            "--filter",
            "@cactus/api-types",
            "exec",
            "tsx",
            "scripts/roundtrip.ts",
        ],
        input=original_json,
        capture_output=True,
        text=True,
        cwd=REPO_ROOT,
        timeout=30,
    )
    assert proc.returncode == 0, (
        f"roundtrip.ts failed: stderr={proc.stderr!r} stdout={proc.stdout!r}"
    )
    ts_output = proc.stdout.strip()
    # Byte-identical after canonicalization on both sides.
    assert ts_output == original_json, (
        f"TS round-trip produced different JSON:\n"
        f"  original = {original_json}\n"
        f"  ts_out   = {ts_output}"
    )
    # And it still parses back cleanly in Python.
    re_parsed = EventEnvelope.model_validate_json(ts_output)
    assert re_parsed == EventEnvelope.model_validate(fx)


# --------------------------------------------------------------------
# Staging-id parity
# --------------------------------------------------------------------


def test_staging_id_is_twelve_hex() -> None:
    sid = make_staging_id("call1", "topic1", "check_local_inventory", {"item": "salmon"})
    assert len(sid) == 12
    assert all(c in "0123456789abcdef" for c in sid)


def test_staging_id_key_order_independent() -> None:
    a = make_staging_id("c", "t", "x", {"a": 1, "b": 2})
    b = make_staging_id("c", "t", "x", {"b": 2, "a": 1})
    assert a == b


def test_staging_id_differs_on_topic_change() -> None:
    a = make_staging_id("c", "t1", "x", {"k": 1})
    b = make_staging_id("c", "t2", "x", {"k": 1})
    assert a != b


def _load_staging_fixtures() -> list[dict]:
    assert STAGING_IDS_FIXTURE.exists(), (
        f"missing fixture: {STAGING_IDS_FIXTURE}"
    )
    with STAGING_IDS_FIXTURE.open() as fh:
        return json.load(fh)


@pytest.mark.parametrize(
    "fx",
    _load_staging_fixtures(),
    ids=lambda fx: f"{fx['tool']}@{fx['topic_id']}",
)
def test_staging_id_matches_pinned_fixture(fx: dict) -> None:
    """Pinned (call_id, topic_id, tool, args) → 12-hex staging_id.

    The TS test `staging_id.producer.test.ts` asserts the same constant
    against `makeStagingId(...)`. Both languages must agree bit-for-bit,
    otherwise WS-00 cross-language parity is broken.
    """
    got = make_staging_id(fx["call_id"], fx["topic_id"], fx["tool"], fx["args"])
    assert got == fx["expected"], (
        f"parity break on {fx['tool']}@{fx['topic_id']}: "
        f"expected {fx['expected']!r}, got {got!r}"
    )
