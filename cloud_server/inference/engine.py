"""Engine protocols + stub implementations for `/infer/llm` and `/infer/stt`.

The router binds to these protocols so the real Cactus-bound engines
(FunctionGemma-270M-IT for LLM, Moonshine-base for STT) can drop in
later without touching route code. Phase-1.2 wiring will add a second
`CactusLlmEngine` / `MoonshineSttEngine` pair behind the same protocols.

Stub semantics (matches `test-plan-design-ws-07.md` §"Mock contract"):

- `StubLlmEngine.complete(...)` returns the canned `CactusLMCompleteResult`
  shape from `cloud_server.inference.stub.stub_llm_complete`. The same
  payload appears in `cloud_server/tests/fixtures/llm_response_stub.json`.
  Hold-time is ~0; if a test wants to exercise the global asyncio.Lock
  serialization it can pass `sleep_ms` to the constructor.

- `StubSttEngine` keeps a per-`stream_id` chunk counter. Each call to
  `decode_chunk(stream_id, pcm)` advances the counter and emits the
  next entry from the 5-step canned sequence:

      chunk 1 → {"confirmed":"", "pending":"I need", "confidence":0.4}
      chunk 2 → {"confirmed":"", "pending":"I need 15", "confidence":0.6}
      chunk 3 → {"confirmed":"", "pending":"I need 15 pounds", "confidence":0.78}
      chunk 4 → {"confirmed":"I need 15 pounds of salmon", "pending":"",
                 "confidence":0.97}        ← finalization trigger
      chunk ≥5 → idle reply
                {"confirmed":"", "pending":"", "confidence":0.0}

  Chunk 4 sets `is_final=True` on the returned `DecodeResult` so the
  router can fire the in-process finalization path (append an
  `UtterancePayload{speaker:"peer"}` envelope through WS-01's
  `EventLogProtocol`). Subsequent chunks are idle — the contract is
  "one finalization per stream open"; the consumer should `close()`
  after seeing the finalized confirmed text.

Real-engine notes (Phase 1.2):
- `CactusLlmEngine` will hold the dylib handle behind a single global
  `asyncio.Lock` (the LLM dylib is single-tenant per process — see
  test plan §"Per-session lock handling").
- `MoonshineSttEngine` will hold one decoder handle per `stream_id`,
  guarded by a per-session `asyncio.Lock` (`SessionRegistry` owns the
  locks; the engine does the decoding).
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from typing import Any, Protocol, runtime_checkable

from cloud_server.inference.schemas import (
    CactusLMCompleteRequest,
    CactusLMCompleteResult,
    SttResponse,
)
from cloud_server.inference.stub import stub_llm_complete


__all__ = [
    "DecodeResult",
    "LlmEngine",
    "SttEngine",
    "StubLlmEngine",
    "StubSttEngine",
]


# --------------------------------------------------------------------
# LLM engine.
# --------------------------------------------------------------------


@runtime_checkable
class LlmEngine(Protocol):
    """Wrapper around the FunctionGemma handle.

    The router calls `complete(request)` once per `POST /infer/llm`. The
    real engine's implementation will hold a global `asyncio.Lock` so
    concurrent requests serialize through the single dylib handle (the
    Cactus C ABI is not re-entrant).
    """

    async def complete(self, request: CactusLMCompleteRequest) -> CactusLMCompleteResult:
        ...


class StubLlmEngine:
    """In-process stub satisfying `LlmEngine`.

    Returns the canned `stub_llm_complete` payload regardless of input.
    `sleep_ms` lets tests exercise the global lock-serialization
    invariant by holding the engine for a measurable wall-clock
    interval (default 0 — no sleep, no flake on CI).
    """

    def __init__(self, *, sleep_ms: float = 0.0) -> None:
        self._sleep_ms = sleep_ms
        self._lock = asyncio.Lock()

    async def complete(self, request: CactusLMCompleteRequest) -> CactusLMCompleteResult:
        async with self._lock:
            if self._sleep_ms > 0:
                await asyncio.sleep(self._sleep_ms / 1000.0)
            payload = stub_llm_complete(request)
        return CactusLMCompleteResult.model_validate(payload)


# --------------------------------------------------------------------
# STT engine.
# --------------------------------------------------------------------


@dataclass(frozen=True)
class DecodeResult:
    """Per-chunk decode reply.

    `transcript` is the wire-shape `SttResponse`; `is_final` flips to
    True on the chunk that finalized a segment so the router can fire
    the in-process `EventLogProtocol.append` path (R-04 / R-25
    finalization-side contract).
    """

    transcript: SttResponse
    is_final: bool = False


@runtime_checkable
class SttEngine(Protocol):
    """Per-stream decoder surface.

    `decode_chunk(stream_id, pcm)` is called once per inbound PCM frame
    on the WebSocket (and once per `POST /infer/stt` call, with the
    full PCM as one chunk).

    The engine is responsible for chunk counting / state-machine
    advancement *per stream* — the router does NOT pass an index.

    `close(stream_id)` releases the decoder handle for the named
    stream; idempotent.
    """

    async def decode_chunk(self, stream_id: str, pcm: bytes) -> DecodeResult:
        ...

    async def close(self, stream_id: str) -> None:
        ...


@dataclass
class _StubSttState:
    """Per-stream counter for `StubSttEngine`.

    Each chunk advances `index` by 1; the engine reads the canned
    sequence by index and replies. State is dropped on `close()`.
    """

    index: int = 0
    finalized: bool = False


# Canned 5-step Moonshine-shaped output. Index 0 = first chunk.
_STUB_STT_SCRIPT: tuple[tuple[str, str, float, bool], ...] = (
    ("",                           "I need",                0.40, False),
    ("",                           "I need 15",             0.60, False),
    ("",                           "I need 15 pounds",      0.78, False),
    ("I need 15 pounds of salmon", "",                      0.97, True),
)
# All chunks beyond index 3 idle.
_STUB_STT_IDLE: tuple[str, str, float, bool] = ("", "", 0.0, False)


class StubSttEngine:
    """In-process stub satisfying `SttEngine`.

    Per-stream state-machine: chunks 1..4 yield the canned salmon
    sequence; chunk 4 fires `is_final=True`. Chunks ≥5 idle.

    `decode_latency_ms` (default 30) lets the acceptance test
    `test_partial_within_300ms` reliably observe a sub-300ms reply.
    """

    def __init__(self, *, decode_latency_ms: float = 30.0) -> None:
        self._states: dict[str, _StubSttState] = {}
        self._latency_ms = decode_latency_ms

    async def decode_chunk(self, stream_id: str, pcm: bytes) -> DecodeResult:
        # Touch `pcm` so type checkers know we're aware of it; the
        # stub does not actually decode bytes.
        _ = len(pcm)
        if self._latency_ms > 0:
            await asyncio.sleep(self._latency_ms / 1000.0)
        state = self._states.setdefault(stream_id, _StubSttState())
        idx = state.index
        state.index += 1
        if idx < len(_STUB_STT_SCRIPT):
            confirmed, pending, conf, is_final = _STUB_STT_SCRIPT[idx]
        else:
            confirmed, pending, conf, is_final = _STUB_STT_IDLE
        # Guard against a second finalization on the same stream — the
        # contract is one finalization per stream-open.
        if is_final and state.finalized:
            is_final = False
        if is_final:
            state.finalized = True
        return DecodeResult(
            transcript=SttResponse(confirmed=confirmed, pending=pending, confidence=conf),
            is_final=is_final,
        )

    async def close(self, stream_id: str) -> None:
        self._states.pop(stream_id, None)
