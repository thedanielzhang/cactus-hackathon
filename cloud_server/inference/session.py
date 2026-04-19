"""`SessionRegistry` — per-stream-id handle map for `/infer/stt/ws` (R-25).

Both `POST /infer/stt` and `WS /infer/stt/ws` share this registry so the
session-key triple `(call_id, speaker, stream_id)` carves out the same
decoder handle on either surface (per R-13's wire contract).

Key invariants (matches `test-plan-design-ws-07.md` §"Session map logic"):
- Open a session with `register(meta) -> Session` keyed by
  `meta.stream_id`. Re-opening with the same `stream_id` raises
  `DuplicateStreamError`.
- Looking up an unknown `stream_id` raises `UnknownStreamError`.
- Each session carries its own `asyncio.Lock`; concurrent
  `decode_chunk` calls on the SAME stream serialize, but calls on
  DIFFERENT streams run in parallel (per `test_per_session_lock_*`).
- `close(stream_id)` releases the entry; subsequent lookup raises
  `UnknownStreamError`. Idempotent `close()` is NOT promised — the
  caller is expected to track lifecycle.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from typing import Literal

from cloud_server.inference.schemas import SttSessionOpen


__all__ = [
    "DuplicateStreamError",
    "Session",
    "SessionRegistry",
    "UnknownStreamError",
]


class DuplicateStreamError(ValueError):
    """Raised by `SessionRegistry.register` when `stream_id` is already open."""


class UnknownStreamError(KeyError):
    """Raised by `SessionRegistry.lookup` / `close` when `stream_id` is unknown."""


@dataclass
class Session:
    """Per-stream bookkeeping.

    `lock` serializes `decode_chunk` calls within the stream so the
    decoder handle (real or stubbed) sees one frame at a time. The
    server-wide `SessionRegistry` lock guards only registry mutation
    (register/close); per-frame decode does NOT take the registry lock.
    """

    call_id: str
    speaker: Literal["self", "peer"]
    stream_id: str
    sample_rate: int
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)


class SessionRegistry:
    """In-memory `stream_id -> Session` map.

    Single registry per `FastAPI` app. The dict mutation lock is taken
    only during register/close — decode latency does not contend with
    other streams' open/close operations.
    """

    def __init__(self) -> None:
        self._sessions: dict[str, Session] = {}
        self._mut_lock: asyncio.Lock = asyncio.Lock()

    async def register(self, frame: SttSessionOpen) -> Session:
        """Open a new session keyed by `frame.stream_id`.

        Raises `DuplicateStreamError` if a session with that stream_id
        already exists. The error MUST surface to the WebSocket
        handler so it can close the socket with code 1008 (consumer
        contract).
        """
        async with self._mut_lock:
            if frame.stream_id in self._sessions:
                raise DuplicateStreamError(
                    f"stream_id={frame.stream_id!r} already open "
                    f"(existing call_id={self._sessions[frame.stream_id].call_id!r})"
                )
            session = Session(
                call_id=frame.call_id,
                speaker=frame.speaker,
                stream_id=frame.stream_id,
                sample_rate=frame.sample_rate,
            )
            self._sessions[frame.stream_id] = session
            return session

    def lookup(self, stream_id: str) -> Session:
        """Return the open `Session` for `stream_id` or raise."""
        try:
            return self._sessions[stream_id]
        except KeyError as exc:
            raise UnknownStreamError(stream_id) from exc

    async def close(self, stream_id: str) -> None:
        """Drop the session entry. Raises `UnknownStreamError` if absent."""
        async with self._mut_lock:
            if stream_id not in self._sessions:
                raise UnknownStreamError(stream_id)
            self._sessions.pop(stream_id)

    def open_count(self) -> int:
        """Number of currently-open sessions (for diagnostics / tests)."""
        return len(self._sessions)
