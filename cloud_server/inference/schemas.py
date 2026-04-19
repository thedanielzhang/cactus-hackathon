"""Pydantic schemas for `/infer/llm`, `/infer/stt`, `/infer/stt/ws` (R-04, R-13, R-25).

Twin of `packages/api-types/src/infer.ts` Zod schemas. The two sides
are kept in lock-step by hand for the hackathon (the cross-language
contract test in `packages/api-types/tests/infer-ws-contract.test.ts`
parses Python-emitted fixtures with the Zod schema, catching drift in
the wire shape).

Design pin (DEC-noted in WS-07 SUMMARY):
- LLM request shape mirrors iOS's `CactusLM.complete` argument set
  exactly — `{messages, options, tools}` — so the desktop client can
  reuse the iOS `extractLocalAnalysis` 3-tier parser unchanged. See
  `sample/sample-app/src/lib/localAnalysis.ts:buildLocalAnalysisRequest`.
- LLM response shape is iOS's `CactusLMCompleteResult`. Optional
  fields (`functionCalls`, `thinking`, `confidence`, `cloud_handoff`)
  may all be absent / `None` — older clients tolerate.
- STT reply shape is the same on the one-shot `POST /infer/stt` and
  the per-chunk `WS /infer/stt/ws`: `{confirmed, pending, confidence}`.
  WS-15 only ever has to teach its consumer one parser.
- STT WebSocket session-open frame schema is `SttSessionOpen` —
  required first frame from the client, mirrored back as
  `{type:"session_open", stream_id}`.

Strictness posture (matches Zod side):
- Request models validate strictly enough to catch drift but allow
  forward-compatible fields on the response side. We use
  `ConfigDict(extra="ignore")` on responses (so the real engine can
  add per-token telemetry without breaking older clients) and
  `ConfigDict(extra="forbid")` on requests (so a typo'd field fails
  at the gateway, not five frames later).
"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field


__all__ = [
    "CactusLMCompleteRequest",
    "CactusLMCompleteResult",
    "CactusLMOptions",
    "CloudHandoff",
    "FunctionCall",
    "InferLlmMessage",
    "PartialTranscript",
    "SttPostRequest",
    "SttResponse",
    "SttSessionOpen",
    "ToolDefinition",
]


# --------------------------------------------------------------------
# /infer/llm — request side (matches iOS `CactusLM.complete` args).
# --------------------------------------------------------------------


class InferLlmMessage(BaseModel):
    """One message in the chat-style prompt list.

    Mirrors `{role, content}` from iOS's `buildLocalAnalysisRequest`.
    `role` is open-ended (system/user/assistant/tool/function/...) — we
    do NOT pin a `Literal` here because iOS bumps roles for new
    conversation styles ahead of the server.
    """

    model_config = ConfigDict(extra="forbid", strict=True)

    role: str
    content: str


class CactusLMOptions(BaseModel):
    """Options block — exact wire shape iOS posts.

    All fields are optional so the gateway can accept iOS request
    captures from any historical build. Defaults match the iOS-default
    `localAnalysis` request profile.

    `strict=True` rejects Pydantic's default loose coercion (e.g., string
    `"0"` for `temperature`) — drift in the wire shape fails at the
    gateway with 422, not silently five frames later. Pydantic still
    accepts JSON integers for `float` fields under strict mode (JSON
    doesn't distinguish int from float), so the canonical iOS fixture
    with `temperature: 0` parses cleanly.
    """

    model_config = ConfigDict(extra="forbid", strict=True)

    temperature: float | None = None
    topK: int | None = None
    topP: float | None = None
    maxTokens: int | None = None
    stopSequences: list[str] | None = None
    forceTools: bool | None = None
    telemetryEnabled: bool | None = None
    enableThinking: bool | None = None


class ToolDefinition(BaseModel):
    """A tool schema the LLM may call.

    Shape is the FunctionGemma-friendly `{name, description, parameters}`
    triple. `parameters` is a JSON-schema-like dict — kept opaque on the
    wire because iOS authors per-tool schemas client-side.
    """

    model_config = ConfigDict(extra="forbid", strict=True)

    name: str
    description: str
    parameters: dict[str, Any]


class CactusLMCompleteRequest(BaseModel):
    """Full `/infer/llm` request body — `{messages, options, tools}`.

    Required: `messages` (≥1) and `tools` (may be empty list). `options`
    is required as a block but each field inside is optional. This
    matches the iOS `buildLocalAnalysisRequest` invariant.
    """

    model_config = ConfigDict(extra="forbid", strict=True)

    messages: list[InferLlmMessage] = Field(min_length=1)
    options: CactusLMOptions
    tools: list[ToolDefinition]


# --------------------------------------------------------------------
# /infer/llm — response side (`CactusLMCompleteResult`).
# --------------------------------------------------------------------


class FunctionCall(BaseModel):
    """A FunctionGemma-style function call decoded from the model output.

    `name` is the tool the model selected; `arguments` is an arbitrary
    JSON dict (the tool's args). The Cactus Python SDK already parses
    `<start_function_call>...<end_function_call>` envelopes into this
    shape, so callers see a uniform `functionCalls` array.
    """

    model_config = ConfigDict(extra="ignore")

    name: str
    arguments: dict[str, Any]


class CloudHandoff(BaseModel):
    """Marker payload returned when the server fell back to the cloud.

    Set on the LLM response when on-device confidence dropped below
    threshold and the server routed the prompt to `ClaudeBackend`. The
    desktop client surfaces this in the dashboard timeline so the
    operator can audit which calls were satisfied locally vs.
    cloud-handed-off (R-13 fallback path).
    """

    model_config = ConfigDict(extra="ignore")

    kind: str
    reason: str


class CactusLMCompleteResult(BaseModel):
    """`/infer/llm` response — exact iOS `CactusLMCompleteResult` shape.

    `extra="ignore"` so the real engine may add forward-compatible
    telemetry fields (e.g., `tokensPerSecond`, per-stop-reason bookkeeping)
    without breaking older clients. Optional fields are emitted as
    `null` when absent (matching the iOS wire convention).
    """

    model_config = ConfigDict(extra="ignore")

    response: str
    functionCalls: list[FunctionCall] | None = None
    thinking: str | None = None
    timeToFirstTokenMs: float
    totalTimeMs: float
    confidence: float | None = None
    cloud_handoff: CloudHandoff | None = None


# --------------------------------------------------------------------
# /infer/stt + /infer/stt/ws — shared reply shape.
# --------------------------------------------------------------------


class SttResponse(BaseModel):
    """Per-chunk and one-shot transcript reply.

    Same shape on both surfaces; consumer parses once. Field names are
    non-negotiable — rename drift = consumer test failure (the
    `infer-ws-contract.test.ts` Zod parser pins them).
    """

    model_config = ConfigDict(extra="ignore")

    confirmed: str
    pending: str
    confidence: float


# Alias so callers can disambiguate "this is a per-chunk WS reply" vs
# "this is the one-shot POST reply" without changing the wire shape.
PartialTranscript = SttResponse


# --------------------------------------------------------------------
# /infer/stt POST — request side (non-streaming fallback).
# --------------------------------------------------------------------


class SttPostRequest(BaseModel):
    """`POST /infer/stt` request body.

    Session key triple is identical to the WebSocket first frame so
    the server's stream-handle table is shared across both surfaces.
    `pcm_b64` carries Int16 LE PCM @ 16 kHz mono, base64-encoded.
    """

    model_config = ConfigDict(extra="forbid", strict=True)

    call_id: str
    speaker: Literal["self", "peer"]
    stream_id: str
    sample_rate: int = 16_000
    pcm_b64: str


# --------------------------------------------------------------------
# /infer/stt/ws — first-frame schema.
# --------------------------------------------------------------------


class SttSessionOpen(BaseModel):
    """First frame on the streaming STT WebSocket — `{call_id, speaker, stream_id, sample_rate}`.

    Same session-key triple as `POST /infer/stt`. `sample_rate` is
    advisory; the server resamples internally if the value is not 16k.
    A malformed first frame closes the socket with code 1008 (per the
    contract test `test_ws_first_frame_schema`).
    """

    model_config = ConfigDict(extra="forbid", strict=True)

    call_id: str
    speaker: Literal["self", "peer"]
    stream_id: str
    sample_rate: int
