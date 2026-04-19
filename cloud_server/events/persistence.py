"""SQLite-backed `PersistentEventLog` (R-23).

Implements the `EventLogProtocol` published by `cloud_server.events.stub`
on top of a single-file SQLite database. Acceptance gate from
``workstreams.md`` §WS-01 is the restart-persistence round-trip: kill
uvicorn mid-test, restart, ``GET /calls/:id/events`` returns every
previously-appended envelope in seq order; SQLite file on disk.

Schema (per PRD §R-23, locked here to a single CREATE TABLE statement
the bootstrap path runs at construction time):

    CREATE TABLE events (
        call_id        TEXT NOT NULL,
        seq            INTEGER NOT NULL,
        event_id       TEXT PRIMARY KEY,
        subject        TEXT NOT NULL,
        kind           TEXT NOT NULL,
        ts             TEXT NOT NULL,
        correlation_id TEXT,
        causation_id   TEXT,
        payload        TEXT NOT NULL,    -- JSON
        UNIQUE(call_id, seq)
    );

`kind` is added beyond the PRD-listed columns because R-27 made `kind`
the discriminator (and DEC-004 fixes `subject == kind`); storing both
keeps the column shape closest to the PRD spec while letting
projection queries filter on `kind` without a regex/substring scan.

Concurrency model:
  - Per-call ``asyncio.Lock`` serializes seq assignment for that call_id
    only. Two appends on different call_ids run in parallel; two appends
    on the same call_id are serialized so seq is dense ``[1..N]``.
  - SQLite connection access is also serialized through a global
    ``asyncio.Lock`` because ``sqlite3.Connection`` is not thread-safe
    across asyncio tasks (we run ``conn.execute`` inside a thread executor
    via ``asyncio.to_thread``, but the connection state — current
    transaction, autocommit mode — is shared).
  - Crash recovery: on construction we ``SELECT`` the highest seq per
    call_id and seed the in-memory counters; subsequent appends pick up
    from there. Any call_id whose log lacks a `call_ended` envelope is
    surfaced as ``status="failed"`` by ``build_call_summary`` (R-23
    crash-recovery semantics).
  - Write-before-notify: the SQLite ``INSERT`` commits BEFORE the bus
    ``publish`` call, so a subscriber that wakes can immediately
    ``SELECT`` the row and see it. Tests in ``test_persistent_event_log``
    monkey-patch ``bus.publish`` to query SQLite at notify time and
    assert the row exists.

Why a custom subclass-of-protocol rather than subclassing MAD's
``EventLog``: MAD's ``EventLog`` is in-memory only and uses
``asyncio.Condition``; persisting first then notifying through a
``SubjectBus`` is a different control flow than MAD's
``Condition.notify_all``. Reusing the wait_for_events surface via the
protocol gives us drop-in compatibility with the stub on every test
that does not require persistence.
"""

from __future__ import annotations

import asyncio
import json
import sqlite3
from collections import defaultdict
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

from pydantic import TypeAdapter

from cloud_server.events.bus import SubjectBus
from cloud_server.events.schemas import EventEnvelope


__all__ = ["PersistentEventLog", "ConcurrentAppendError"]


# JSON-payload (de)serialization adapter; lets us round-trip the
# discriminated `EventPayload` union without reimplementing the
# discriminator logic here.
_PAYLOAD_ADAPTER: TypeAdapter[Any] = TypeAdapter(Any)


SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS events (
    call_id        TEXT NOT NULL,
    seq            INTEGER NOT NULL,
    event_id       TEXT PRIMARY KEY,
    subject        TEXT NOT NULL,
    kind           TEXT NOT NULL,
    ts             TEXT NOT NULL,
    correlation_id TEXT,
    causation_id   TEXT,
    payload        TEXT NOT NULL,
    UNIQUE(call_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_events_call_seq ON events(call_id, seq);
CREATE INDEX IF NOT EXISTS idx_events_call_kind ON events(call_id, kind);
"""


class ConcurrentAppendError(RuntimeError):
    """Raised when a concurrent writer occupied the same ``(call_id, seq)``
    slot before our INSERT completed.

    In normal operation the per-call ``asyncio.Lock`` prevents this; the
    error exists so a future multi-process writer (out of WS-01 scope)
    has a typed signal to retry against.
    """


class PersistentEventLog:
    """SQLite-backed `EventLogProtocol` implementation.

    Construct with a filesystem path or ``":memory:"`` for tests.
    Bootstrap is synchronous and creates the schema if absent; subsequent
    ``append`` / ``wait_for_events`` are async and safe to call from
    multiple tasks.

    The optional ``bus`` parameter lets callers wire a single shared
    `SubjectBus` so HTTP/WS subscribers receive every appended envelope
    via ``"events.<call_id>"`` subjects. If omitted, a private bus is
    constructed; this is fine for unit tests but means no subscribers
    can be registered from outside.
    """

    def __init__(self, db_path: str | Path, *, bus: SubjectBus | None = None) -> None:
        self._db_path: str = str(db_path)
        # `check_same_thread=False` because we use `asyncio.to_thread`
        # which executes the SQLite calls on the default executor's
        # threadpool — different threads per call. We compensate with
        # the `_db_lock` so only one task is touching the connection at
        # a time.
        self._conn = sqlite3.connect(self._db_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        # Apply schema (idempotent — `CREATE TABLE IF NOT EXISTS`).
        self._conn.executescript(SCHEMA_SQL)
        self._conn.commit()

        self._bus: SubjectBus = bus if bus is not None else SubjectBus()
        self._owns_bus: bool = bus is None

        # Per-call seq counter + lock. Seeded from disk on bootstrap so
        # restart-after-crash continues monotonically.
        self._call_locks: dict[str, asyncio.Lock] = defaultdict(asyncio.Lock)
        self._latest_seq: dict[str, int] = self._bootstrap_latest_seq()

        # Guards `_call_locks` dict mutation (lazy creation of per-call
        # locks) and serializes SQLite connection access.
        self._slots_lock: asyncio.Lock = asyncio.Lock()
        self._db_lock: asyncio.Lock = asyncio.Lock()

    # -------------------------- bootstrap --------------------------

    def _bootstrap_latest_seq(self) -> dict[str, int]:
        """Read the highest ``seq`` per ``call_id`` from disk.

        Called once at construction. Returns a dict so the in-memory
        counter survives restart with no gap or rewind.
        """
        cursor = self._conn.execute(
            "SELECT call_id, MAX(seq) AS latest_seq FROM events GROUP BY call_id"
        )
        return {row["call_id"]: int(row["latest_seq"]) for row in cursor.fetchall()}

    # -------------------------- public API -------------------------

    @property
    def bus(self) -> SubjectBus:
        """The `SubjectBus` this log publishes appended envelopes onto.

        Subscribers receive ``(subject, envelope)`` tuples where
        ``subject == f"events.{call_id}"``. The HTTP/WS route layer
        subscribes one handler per WebSocket client and unsubscribes on
        client disconnect.
        """
        return self._bus

    async def close(self) -> None:
        """Close the SQLite connection and (if owned) the bus.

        Tests call this in a fixture finalizer; production callers can
        leave connection cleanup to process exit because SQLite WAL
        is durable on commit.
        """
        if self._owns_bus:
            await self._bus.close()
        async with self._db_lock:
            self._conn.close()

    async def append(self, envelope: EventEnvelope) -> int:
        """Persist ``envelope`` to SQLite, assign a per-``call_id`` seq,
        publish to the bus, return the assigned seq.

        Order is load-bearing: INSERT + COMMIT, then publish. A
        subscriber that wakes from the publish CAN immediately
        ``SELECT`` the row and find it. Reverse the order and you
        introduce a race where a fast subscriber's GET races a slow
        commit.

        Raises:
          - ``ValueError`` if envelope arrives with a non-None ``seq``
            (DEC-005: server is the only legitimate seq-assigner).
          - ``ConcurrentAppendError`` if a parallel writer occupied the
            assigned ``(call_id, seq)`` slot. Per-call ``asyncio.Lock``
            should make this unreachable in single-process operation.
        """
        if envelope.seq is not None:
            raise ValueError(
                "seq is server-assigned; envelope.seq must be None on append "
                f"(got envelope.seq={envelope.seq!r}, call_id={envelope.call_id!r})"
            )

        # Per-call lock creation under the slots lock so two concurrent
        # appends to a fresh call_id can't race to create separate locks.
        async with self._slots_lock:
            lock = self._call_locks[envelope.call_id]

        async with lock:
            assigned_seq = self._latest_seq.get(envelope.call_id, 0) + 1
            stamped = envelope.model_copy(update={"seq": assigned_seq})
            payload_json = json.dumps(
                _PAYLOAD_ADAPTER.dump_python(stamped.payload, mode="json"),
                separators=(",", ":"),
                sort_keys=True,
                ensure_ascii=False,
            )
            ts_str = stamped.ts.isoformat()

            try:
                async with self._db_lock:
                    await asyncio.to_thread(
                        self._insert_row,
                        stamped.call_id,
                        assigned_seq,
                        stamped.event_id,
                        stamped.subject,
                        stamped.kind,
                        ts_str,
                        stamped.correlation_id,
                        stamped.causation_id,
                        payload_json,
                    )
            except sqlite3.IntegrityError as exc:
                # `(call_id, seq)` UNIQUE collision — surface as a typed
                # error so a future multi-writer can retry.
                raise ConcurrentAppendError(
                    f"(call_id={stamped.call_id!r}, seq={assigned_seq}) "
                    f"already occupied; concurrent writer?"
                ) from exc

            self._latest_seq[envelope.call_id] = assigned_seq

        # Publish AFTER commit so subscribers can immediately query.
        await self._bus.publish(f"events.{stamped.call_id}", stamped)
        return assigned_seq

    def _insert_row(
        self,
        call_id: str,
        seq: int,
        event_id: str,
        subject: str,
        kind: str,
        ts: str,
        correlation_id: str | None,
        causation_id: str | None,
        payload_json: str,
    ) -> None:
        """Synchronous SQLite INSERT, called from a worker thread.

        Pulled out as a method so `asyncio.to_thread` has a clean
        callable to invoke and so the SQL is in one place.
        """
        with self._conn:
            self._conn.execute(
                "INSERT INTO events "
                "(call_id, seq, event_id, subject, kind, ts, correlation_id, "
                " causation_id, payload) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    call_id,
                    seq,
                    event_id,
                    subject,
                    kind,
                    ts,
                    correlation_id,
                    causation_id,
                    payload_json,
                ),
            )

    async def wait_for_events(
        self, call_id: str, after_seq: int = 0
    ) -> AsyncIterator[EventEnvelope]:
        """Async generator yielding envelopes with ``seq > after_seq``
        for ``call_id``. Replays buffered (= already-on-disk) envelopes
        first, then suspends and yields each new envelope as it is
        appended.

        Implementation: subscribe to the bus FIRST (to capture any
        envelope that arrives during replay), then run the catch-up
        SELECT, then drain the in-memory live queue. This is the
        canonical "subscribe-before-snapshot" pattern that closes the
        replay-then-live boundary race tested in
        `test_ws_replay_before_subscribe_ordering_invariant`.
        """
        cursor = after_seq

        # Live-queue between the bus subscriber and this generator.
        # Bounded to avoid unbounded growth if the consumer stalls;
        # `drop_oldest` would corrupt seq monotonicity, so we use
        # `block` so a stalled consumer applies backpressure.
        live: asyncio.Queue[EventEnvelope] = asyncio.Queue(maxsize=1024)

        async def _on_publish(_subject: str, envelope: Any) -> None:
            # Filter defensively in the handler — the pattern subscribe
            # is `events.<call_id>` (exact match) but a future glob
            # could route extras here.
            if isinstance(envelope, EventEnvelope) and envelope.call_id == call_id:
                await live.put(envelope)

        self._bus.subscribe(f"events.{call_id}", _on_publish, maxsize=1024)
        try:
            # Replay anything already on disk past `after_seq`.
            replay = await self._select_after_seq(call_id, after_seq)
            for envelope in replay:
                # `seq` is non-null on stored envelopes.
                assert envelope.seq is not None
                yield envelope
                if envelope.seq > cursor:
                    cursor = envelope.seq

            # Drain anything the bus delivered during replay (these may
            # overlap the SELECT result by event_id; dedupe by seq).
            while True:
                envelope = await live.get()
                assert envelope.seq is not None
                if envelope.seq <= cursor:
                    # Already replayed — bus delivery raced the SELECT.
                    continue
                yield envelope
                cursor = envelope.seq
        finally:
            self._bus.unsubscribe(_on_publish)

    async def _select_after_seq(
        self, call_id: str, after_seq: int
    ) -> list[EventEnvelope]:
        """Hydrate envelopes from SQLite where ``seq > after_seq``."""
        async with self._db_lock:
            rows = await asyncio.to_thread(
                lambda: self._conn.execute(
                    "SELECT call_id, seq, event_id, subject, kind, ts, "
                    " correlation_id, causation_id, payload "
                    "FROM events WHERE call_id = ? AND seq > ? "
                    "ORDER BY seq ASC",
                    (call_id, after_seq),
                ).fetchall()
            )
        return [_row_to_envelope(row) for row in rows]

    async def get_events(
        self, call_id: str, after_seq: int = 0
    ) -> list[EventEnvelope]:
        """One-shot replay: every envelope for ``call_id`` with
        ``seq > after_seq``, in seq-ascending order.

        Used by ``GET /calls/{call_id}/events`` (no subscribe). Returns
        an empty list for unknown ``call_id`` rather than raising — the
        REST endpoint surfaces a 200 + ``[]`` for unknown calls per
        the contract test.
        """
        return await self._select_after_seq(call_id, after_seq)

    async def all_call_ids(self) -> list[str]:
        """Distinct ``call_id`` values present in the log.

        Used by ``build_call_summary`` for the dashboard's call-history
        view (R-21) and by crash-recovery to flag any call without a
        `call_ended` envelope as ``status="failed"``.
        """
        async with self._db_lock:
            rows = await asyncio.to_thread(
                lambda: self._conn.execute(
                    "SELECT DISTINCT call_id FROM events ORDER BY call_id ASC"
                ).fetchall()
            )
        return [row["call_id"] for row in rows]


# ----------------------------- helpers ----------------------------


def _row_to_envelope(row: sqlite3.Row) -> EventEnvelope:
    """Reconstruct an `EventEnvelope` from one SQLite row.

    Round-trips through `EventEnvelope.model_validate` so the
    discriminated payload union is reconstructed correctly and the
    `subject == kind` invariant (DEC-004) is re-checked.
    """
    payload_obj = json.loads(row["payload"])
    return EventEnvelope.model_validate(
        {
            "event_id": row["event_id"],
            "call_id": row["call_id"],
            "kind": row["kind"],
            "subject": row["subject"],
            "seq": int(row["seq"]),
            "ts": row["ts"],
            "correlation_id": row["correlation_id"],
            "causation_id": row["causation_id"],
            "payload": payload_obj,
        }
    )
