"""WS-07 inference proxy package — wraps Cactus Python runtime in FastAPI
endpoints (`/infer/llm`, `/infer/stt`, `/infer/stt/ws`).

Phase 1.2 surfaces (this pass):
- `schemas`           — Pydantic twins of `packages/api-types/src/infer.ts`.
- `engine`            — `LlmEngine` / `SttEngine` Protocols + stub impls.
- `session`           — `SessionRegistry` for `/infer/stt/ws`.
- `router`            — FastAPI router builder + `register(app, ...)`.

Real Cactus dylib bindings (FunctionGemma-270M-IT lifespan warm-up,
Moonshine-base streaming session) drop in behind the same protocols
in Phase 1.3 / hardening pass.

The day-0 mocks-only `stub.py` module is preserved for direct import
by callers that want canned dicts without instantiating an engine
(WS-15's CP2-phase dev loop calls `stub_llm_complete` directly when
running offline of the FastAPI process).
"""

from cloud_server.inference.engine import (
    DecodeResult,
    LlmEngine,
    SttEngine,
    StubLlmEngine,
    StubSttEngine,
)
from cloud_server.inference.router import build_router, register
from cloud_server.inference.schemas import (
    CactusLMCompleteRequest,
    CactusLMCompleteResult,
    CactusLMOptions,
    CloudHandoff,
    FunctionCall,
    InferLlmMessage,
    PartialTranscript,
    SttPostRequest,
    SttResponse,
    SttSessionOpen,
    ToolDefinition,
)
from cloud_server.inference.session import (
    DuplicateStreamError,
    Session,
    SessionRegistry,
    UnknownStreamError,
)
from cloud_server.inference.stub import (
    stub_llm_complete,
    stub_stt_complete,
)

__all__ = [
    "CactusLMCompleteRequest",
    "CactusLMCompleteResult",
    "CactusLMOptions",
    "CloudHandoff",
    "DecodeResult",
    "DuplicateStreamError",
    "FunctionCall",
    "InferLlmMessage",
    "LlmEngine",
    "PartialTranscript",
    "Session",
    "SessionRegistry",
    "SttEngine",
    "SttPostRequest",
    "SttResponse",
    "SttSessionOpen",
    "StubLlmEngine",
    "StubSttEngine",
    "ToolDefinition",
    "UnknownStreamError",
    "build_router",
    "register",
    "stub_llm_complete",
    "stub_stt_complete",
]
