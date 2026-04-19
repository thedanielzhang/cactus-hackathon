"""Day-0 mocks for WS-07's two inference endpoints (`/infer/stt`,
`/infer/llm`).

This module is the **mock contract** WS-07 publishes so its dependents
(WS-15 desktop parity client; WS-06 iOS for the LLM cloud-handoff path)
can develop against the wire shapes without the Cactus dylib being
loaded, FastAPI being instantiated, or any model weights being warmed.

Behavioural floor (mirrors `test-plan-design-ws-07.md` §"Mock contract"):

- `stub_stt_complete(request) -> dict` — non-streaming `/infer/stt`
  fallback. Returns the canned salmon-script confirmed transcript
  hardcoded — good enough for WS-15's CP2-phase dev loop. State-machine
  variants (per-chunk partials shaped like Moonshine output) are NOT
  modelled here; that's the streaming `/infer/stt/ws` path which will
  ship with the real engine wiring in Phase 1.2.
- `stub_llm_complete(request) -> dict` — `/infer/llm` one-shot
  completion. Returns the exact `CactusLMCompleteResult` dict shape —
  the same shape iOS's `extractLocalAnalysis` already parses
  (`response, functionCalls, thinking, timeToFirstTokenMs, totalTimeMs,
  confidence`) — with a fabricated `STAGE_CALLS` function call shaped
  like FunctionGemma's post-processed output (Cactus Python SDK already
  decodes `<start_function_call>...<end_function_call>`).

`request` is accepted as an opaque object (dict / Pydantic model / any).
Stubs ignore the input and return a fixed canned payload — this is the
"good enough" floor; the canonical Pydantic validators land alongside
`schemas.py` in Phase 1.2 (the real engine wiring pass).

Out of scope for the stub (intentionally — these are Phase 1.2):
- `schemas.py` Pydantic request/response models (twins of WS-00's Zod).
- FastAPI app + `/infer/llm`, `/infer/stt`, `/infer/stt/ws` routes.
- Cactus ctypes bindings, FunctionGemma-270M-IT lifespan warm-up,
  Moonshine-base streaming session-handle map, per-stream `asyncio.Lock`.
- WebSocket session-open ack + per-chunk partial-transcript replies.
- Finalization-side `PersistentEventLog.append` of `UtterancePayload`
  (the in-process call into WS-01's append surface).
- Cloud handoff to `sample-server/sample_server/backends.py:ClaudeBackend`.
"""

from __future__ import annotations

from typing import Any

__all__ = [
    "stub_stt_complete",
    "stub_llm_complete",
]


# --------------------------------------------------------------------
# /infer/stt non-streaming fallback (R-04, R-13).
# --------------------------------------------------------------------


def stub_stt_complete(request: Any) -> dict[str, Any]:
    """Return a canned transcript for the salmon-script demo fixture.

    The reply shape — `{confirmed, pending, confidence}` — is the same
    shape per-chunk replies use on the streaming `/infer/stt/ws` path so
    that WS-15 only ever has to teach its consumer one parser. `pending`
    is empty on a non-streaming call: the entire utterance is confirmed
    in one shot.

    Args:
        request: Opaque request payload. Stub ignores its contents — the
            real `/infer/stt` handler keys a session-handle table by
            `(call_id, speaker, stream_id)` and decodes WAV/PCM bytes,
            but for mocks-only the canned reply is fine.

    Returns:
        Dict matching WS-07's `SttResponse` Zod twin in
        `packages/api-types/src/infer.ts`.
    """
    return {
        "confirmed": "I need 15 pounds of salmon",
        "pending": "",
        "confidence": 0.95,
    }


# --------------------------------------------------------------------
# /infer/llm one-shot completion (R-05, R-13).
# --------------------------------------------------------------------


def stub_llm_complete(request: Any) -> dict[str, Any]:
    """Return a canned `CactusLMCompleteResult`-shaped completion.

    The shape is intentionally byte-equal to what iOS's
    `CactusLM.complete()` returns through `extractLocalAnalysis` so the
    desktop client can reuse the iOS pipeline unchanged (R-13's stated
    parity goal).

    The fabricated `functionCalls[0]` is shaped like FunctionGemma's
    post-processed output for the salmon-script "negotiating quantity"
    moment: a single `STAGE_CALLS` call carrying a `topic_guess` and a
    one-element `staged_tool_calls` array. Cactus Python SDK already
    decodes `<start_function_call>...<end_function_call>` into this
    array shape, so the stub matches what the real engine emits.

    Args:
        request: Opaque request payload. Stub ignores its contents — the
            real `/infer/llm` handler validates the iOS request shape
            (`{messages, options, tools}`) via `CactusLMCompleteRequest`,
            but for mocks-only the canned reply is fine.

    Returns:
        Dict matching WS-07's `CactusLMCompleteResult` Zod twin in
        `packages/api-types/src/infer.ts`.
    """
    return {
        "response": "",
        "functionCalls": [
            {
                "name": "STAGE_CALLS",
                "arguments": {
                    "topic_guess": "negotiating_quantity",
                    "staged_tool_calls": [
                        {
                            "tool": "check_local_inventory",
                            "args": {"item": "salmon"},
                            "rationale": "Alice asked about salmon quantity",
                        }
                    ],
                },
            }
        ],
        "thinking": None,
        "timeToFirstTokenMs": 234,
        "totalTimeMs": 812,
        "confidence": 0.89,
    }
