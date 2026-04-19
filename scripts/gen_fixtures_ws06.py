"""Generate WS-06 utterance fixtures using the canonical WS-00 schemas.

Reads nothing, writes two files:
  - fixtures/events/salmon.jsonl  — Demo A, one UtterancePayload envelope per line
  - fixtures/events/oncall.jsonl  — Demo B, same treatment

Every line is a `cloud_server.events.schemas.EventEnvelope` with
`kind == "utterance"`, serialized via `model_dump_json()`. This guarantees
wire validity for both Python (Pydantic) and TypeScript (Zod) consumers —
if either schema changes under our feet, regenerating this file either
succeeds with the new shape or fails loudly.

Convention (WS-00 emit-path):
  - In reality, each client emits only `speaker="self"` for its own mic;
    the peer's utterances arrive as `speaker="self"` on the other side of
    the event-bus fan-out.
  - A single-client-view fixture must therefore pick ONE side. These two
    fixtures are rendered from Alice's client POV:
      * Alice lines  -> speaker:"self"   (emitted by Alice's client)
      * Bob lines    -> speaker:"peer"   (rendered on Alice's client
                                          after event-bus fan-out)
  - Consumers that need "Bob's POV" can invert the labels; the wire
    envelope is the same in both renderings. Documented in the
    sidecar `fixtures/events/README.md`.

Run:
    python3 scripts/gen_fixtures_ws06.py
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4

from cloud_server.events.schemas import EventEnvelope, UtterancePayload


ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "fixtures" / "events"
OUT_DIR.mkdir(parents=True, exist_ok=True)


# --------------------------------------------------------------------
# Demo A — salmon (buyer/seller), 8 turns.
# --------------------------------------------------------------------

# (speaker_role, text, duration_seconds) where speaker_role ∈ {"alice","bob"}
SALMON_TURNS: list[tuple[str, str, float]] = [
    ("alice", "Hey Bob, I need salmon for tomorrow.", 2.4),
    ("bob",   "How much do you need?", 1.3),
    ("alice", "I need 15 pounds of salmon.", 1.9),
    ("bob",   "Let me check inventory. We've got 25 pounds in stock.", 3.1),
    ("alice", "Great, what's the price?", 1.4),
    ("bob",   "Seven dollars a pound works for that volume.", 2.2),
    ("alice", "OK, seven per pound works. Let's do 15 pounds.", 2.8),
    ("alice", "Thanks Bob, I'll see you tomorrow.", 2.0),
]


# --------------------------------------------------------------------
# Demo B — on-call engineers, 9 turns.
# --------------------------------------------------------------------

ONCALL_TURNS: list[tuple[str, str, float]] = [
    ("alice", "Hey, are you on call? I'm seeing a spike in 500s on checkout.",
     3.5),
    ("bob",   "Yeah I'm on. What's the error text?", 1.9),
    ("alice", "It says 'payment gateway timeout' on every retry.", 2.7),
    ("bob",   "Smells like the upstream Stripe circuit-breaker tripping again.",
     3.4),
    ("alice", "Could you run a debug pass on it? I think it's the gateway.",
     3.1),
    ("bob",   "On it. Pulling logs now.", 1.5),
    ("alice", "While you do that, let's book the post-mortem.",
     2.6),
    ("alice", "Tomorrow at three PM for an hour, your calendar and mine.",
     3.3),
    ("bob",   "Works for me. Post the draft RCA when you're done.",
     2.8),
]


# --------------------------------------------------------------------
# Emission — render from Alice's POV.
# --------------------------------------------------------------------

def speaker_label(role: str) -> str:
    """Alice's client = the recording side. Alice -> self, Bob -> peer."""
    return "self" if role == "alice" else "peer"


def build_utterance_envelope(
    *,
    call_id: str,
    seq: int,
    role: str,
    text: str,
    ts_started: datetime,
    ts_ended: datetime,
) -> EventEnvelope:
    """Build one `kind:"utterance"` envelope with schema-validated payload."""
    payload = UtterancePayload(
        speaker=speaker_label(role),  # type: ignore[arg-type]
        text=text,
        confirmed=True,
        ts_started=ts_started,
        ts_ended=ts_ended,
    )
    return EventEnvelope(
        event_id=str(uuid4()),
        call_id=call_id,
        kind="utterance",
        subject="utterance",
        seq=seq,
        ts=ts_ended,  # event timestamp = segment finalization time
        correlation_id=None,
        causation_id=None,
        payload=payload,
    )


def render_jsonl(
    *,
    call_id: str,
    turns: list[tuple[str, str, float]],
    start_utc: datetime,
    inter_turn_gap_s: float = 0.4,
) -> list[str]:
    """Return one JSON string per turn, already validated by Pydantic."""
    lines: list[str] = []
    cursor = start_utc
    for seq, (role, text, duration_s) in enumerate(turns, start=1):
        ts_started = cursor
        ts_ended = ts_started + timedelta(seconds=duration_s)
        env = build_utterance_envelope(
            call_id=call_id,
            seq=seq,
            role=role,
            text=text,
            ts_started=ts_started,
            ts_ended=ts_ended,
        )
        # model_dump_json emits the same JSON shape asserted by the round-trip
        # test at cloud_server/tests/test_schemas_round_trip.py.
        lines.append(env.model_dump_json())
        cursor = ts_ended + timedelta(seconds=inter_turn_gap_s)
    return lines


def write_jsonl(path: Path, lines: list[str]) -> None:
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    # Sanity: read back, re-parse, ensure round-trip is clean.
    for i, line in enumerate(path.read_text(encoding="utf-8").splitlines()):
        obj = json.loads(line)
        parsed = EventEnvelope.model_validate(obj)
        assert parsed.kind == "utterance", f"{path.name}:{i+1} non-utterance kind {parsed.kind!r}"
        assert parsed.payload.kind == "utterance"
    print(f"wrote {path.relative_to(ROOT)}  ({len(lines)} lines, validated)")


def main() -> None:
    salmon = render_jsonl(
        call_id="call_salmon_demo",
        turns=SALMON_TURNS,
        start_utc=datetime(2026, 4, 19, 17, 0, 0, tzinfo=timezone.utc),
    )
    write_jsonl(OUT_DIR / "salmon.jsonl", salmon)

    oncall = render_jsonl(
        call_id="call_oncall_demo",
        turns=ONCALL_TURNS,
        start_utc=datetime(2026, 4, 19, 21, 30, 0, tzinfo=timezone.utc),
    )
    write_jsonl(OUT_DIR / "oncall.jsonl", oncall)


if __name__ == "__main__":
    main()
