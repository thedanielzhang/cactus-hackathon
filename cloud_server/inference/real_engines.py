"""Real-engine implementations for `LlmEngine` and `SttEngine` (DEC-024 remediation).

These are the production swaps for `StubLlmEngine` / `StubSttEngine`. They are
wired in `cloud_server.app._build_real_llm_engine` /
`cloud_server.app._build_real_stt_engine` and engaged when
`CACTUS_HACK_USE_STUB=0`.

LLM:
    - `CactusLlmEngine` wraps the Cactus C dylib via the `cactus_*`
      ctypes shim that ships in `voice-agents-hack/cactus/python/src/cactus.py`.
    - The dylib is single-tenant per process (the Cactus C ABI is not
      re-entrant), so completions serialize through a global
      `asyncio.Lock`.
    - Default model: FunctionGemma-270M-IT in
      `voice-agents-hack/cactus/weights/functiongemma-270m-it`.
    - The C side returns snake_case JSON (`function_calls`,
      `time_to_first_token_ms`, `total_time_ms`) — this engine maps
      that to the iOS-parity camelCase shape the
      `CactusLMCompleteResult` Pydantic model declares.

STT:
    - `MoonshineSttEngine` runs the encoder + decoder ONNX graphs from
      `onnx-community/moonshine-base-ONNX` directly via `onnxruntime`
      (no cactus wrapper). Per-stream state holds an accumulating PCM
      buffer; each chunk re-runs encode + greedy decode on the
      accumulated audio so partial transcripts strictly grow.
    - Finalization fires when the chunk count crosses
      `final_after_chunks` (default 4) — matches the 5-step canned
      sequence shape so contract tests for `is_final` semantics still
      hold.

Both engines warm at construction (eager init in `__init__`) so the
FastAPI lifespan startup absorbs the model-load latency, NOT the
first request (per `implementation-research-vah.md` §R-13).
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import sys
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from cloud_server.inference.engine import DecodeResult
from cloud_server.inference.schemas import (
    CactusLMCompleteRequest,
    CactusLMCompleteResult,
    SttResponse,
)


__all__ = [
    "CactusLlmEngine",
    "MoonshineSttEngine",
    "default_cactus_weights_path",
    "default_moonshine_weights_path",
]


_LOG = logging.getLogger(__name__)


# Repository-relative defaults. Keep these in sync with the on-disk
# layout under `voice-agents-hack/cactus/weights/`.
_REPO_ROOT = Path(__file__).resolve().parents[2]
_CACTUS_DEFAULT_WEIGHTS = (
    _REPO_ROOT / "voice-agents-hack" / "cactus" / "weights" / "functiongemma-270m-it"
)
_MOONSHINE_DEFAULT_WEIGHTS = (
    _REPO_ROOT / "voice-agents-hack" / "cactus" / "weights" / "moonshine-base-onnx"
)
_CACTUS_PY_SRC = _REPO_ROOT / "voice-agents-hack" / "cactus" / "python" / "src"


def default_cactus_weights_path() -> Path:
    return _CACTUS_DEFAULT_WEIGHTS


def default_moonshine_weights_path() -> Path:
    return _MOONSHINE_DEFAULT_WEIGHTS


# --------------------------------------------------------------------
# CactusLlmEngine.
# --------------------------------------------------------------------


def _ensure_cactus_on_path() -> Any:
    """Import the cactus FFI module from the in-tree wrapper.

    The cactus Python bindings live outside `site-packages` in this
    repo; we prepend the wrapper's `src/` to `sys.path` if not already
    importable.
    """
    if str(_CACTUS_PY_SRC) not in sys.path:
        sys.path.insert(0, str(_CACTUS_PY_SRC))
    import cactus as cactus_mod  # type: ignore  # noqa: WPS433
    return cactus_mod


class CactusLlmEngine:
    """Real LLM engine backed by the Cactus dylib + FunctionGemma weights.

    Construction warms the dylib (`cactus_init`) so the first request
    pays only inference latency, not the ~500ms init cost. Completions
    serialize through a single global `asyncio.Lock` because the
    Cactus C ABI is not re-entrant.

    Parameters
    ----------
    model_path:
        Directory holding the FunctionGemma weights. Defaults to the
        in-tree path.
    """

    def __init__(self, *, model_path: str | os.PathLike[str] | None = None) -> None:
        self._cactus = _ensure_cactus_on_path()
        self._model_path = Path(model_path) if model_path else _CACTUS_DEFAULT_WEIGHTS
        if not self._model_path.exists():
            raise FileNotFoundError(
                f"Cactus weights not found at {self._model_path} — set "
                "CACTUS_HACK_USE_STUB=1 to fall back to the stub engine."
            )
        _LOG.info("CactusLlmEngine: warming dylib at %s", self._model_path)
        self._handle = self._cactus.cactus_init(str(self._model_path), "", False)
        # Cactus dylib is not re-entrant — serialize through a single
        # asyncio.Lock for the lifetime of the engine.
        self._lock = asyncio.Lock()
        # An additional thread lock to bracket the blocking C call when
        # we offload it to a worker thread.
        self._c_lock = threading.Lock()

    async def complete(self, request: CactusLMCompleteRequest) -> CactusLMCompleteResult:
        messages_json = json.dumps(
            [{"role": m.role, "content": m.content} for m in request.messages]
        )
        # Strip None-valued option fields so the C side sees only the
        # explicit options the caller set.
        options_dict = {
            k: v for k, v in request.options.model_dump().items() if v is not None
        }
        options_json = json.dumps(options_dict)
        tools_json = json.dumps(
            [
                {
                    "name": t.name,
                    "description": t.description,
                    "parameters": t.parameters,
                }
                for t in request.tools
            ]
        )

        async with self._lock:
            raw = await asyncio.to_thread(self._complete_blocking, messages_json, options_json, tools_json)

        try:
            parsed = json.loads(raw) if raw else {}
        except json.JSONDecodeError as exc:
            raise RuntimeError(f"cactus_complete returned non-JSON: {raw!r}") from exc

        if not parsed.get("success", True):
            err = parsed.get("error") or "unknown cactus error"
            raise RuntimeError(f"cactus_complete failed: {err}")

        # Map snake_case → iOS-parity camelCase (the schema's wire shape).
        function_calls_raw = parsed.get("function_calls") or []
        function_calls = [
            {"name": fc.get("name", ""), "arguments": fc.get("arguments", {})}
            for fc in function_calls_raw
        ] or None

        result = {
            "response": parsed.get("response", ""),
            "functionCalls": function_calls,
            "thinking": parsed.get("thinking"),
            "timeToFirstTokenMs": float(parsed.get("time_to_first_token_ms", 0.0)),
            "totalTimeMs": float(parsed.get("total_time_ms", 0.0)),
            "confidence": parsed.get("confidence"),
        }
        if parsed.get("cloud_handoff"):
            # Real engine signals fallback via a bool from the C side;
            # synthesize a `CloudHandoff{kind, reason}` payload that
            # downstream parsers expect.
            result["cloud_handoff"] = {
                "kind": "low_confidence",
                "reason": "cactus indicated cloud_handoff",
            }
        return CactusLMCompleteResult.model_validate(result)

    def _complete_blocking(self, messages_json: str, options_json: str, tools_json: str) -> str:
        # `asyncio.to_thread` schedules each call on a fresh worker
        # thread; the C ABI requires single-tenant access so we still
        # bracket with a process-wide threading.Lock as belt-and-braces
        # against stray callers that bypass `self._lock`.
        with self._c_lock:
            return self._cactus.cactus_complete(
                self._handle,
                messages_json,
                options_json,
                tools_json,
                None,
            )

    def close(self) -> None:
        """Release the cactus model handle. Idempotent."""
        h = getattr(self, "_handle", None)
        if h:
            try:
                self._cactus.cactus_destroy(h)
            finally:
                self._handle = None


# --------------------------------------------------------------------
# MoonshineSttEngine.
# --------------------------------------------------------------------


@dataclass
class _MoonshineStreamState:
    """Per-stream accumulator for `MoonshineSttEngine`.

    Holds the running PCM buffer (Int16 LE) and a chunk counter so the
    finalization trigger lives engine-side (matching `StubSttEngine`'s
    contract).
    """

    pcm: bytearray = field(default_factory=bytearray)
    chunks_seen: int = 0
    finalized: bool = False
    last_confirmed: str = ""


class MoonshineSttEngine:
    """Real STT engine backed by Moonshine-base ONNX graphs.

    Loads the encoder + decoder ONNX models eagerly at construction
    (~1-2s cold load) so the FastAPI lifespan absorbs the cost. Each
    `decode_chunk` re-runs encode + greedy decode on the accumulated
    PCM for the stream — partials therefore strictly grow.

    Parameters
    ----------
    model_dir:
        Path holding `onnx/encoder_model_quantized.onnx`,
        `onnx/decoder_model_merged_quantized.onnx`, and `tokenizer.json`.
        Defaults to the in-tree
        `voice-agents-hack/cactus/weights/moonshine-base-onnx` path.
    final_after_chunks:
        Chunks at which the engine flips `is_final=True`. Default 4 to
        match the existing 5-step contract (chunks 1-3 partial, chunk 4
        finalize, chunk 5+ idle).
    """

    # Moonshine-base specials (from generation_config.json).
    _DECODER_START_TOKEN_ID = 1
    _EOS_TOKEN_ID = 2
    _MAX_DECODE_TOKENS = 64
    _SAMPLE_RATE = 16_000

    def __init__(
        self,
        *,
        model_dir: str | os.PathLike[str] | None = None,
        final_after_chunks: int = 4,
    ) -> None:
        # Imported lazily to keep the cloud_server top-level import
        # cheap when the engine is not in use.
        import onnxruntime as ort  # type: ignore  # noqa: WPS433
        import numpy as np  # type: ignore  # noqa: WPS433

        self._ort = ort
        self._np = np

        path = Path(model_dir) if model_dir else _MOONSHINE_DEFAULT_WEIGHTS
        encoder = path / "onnx" / "encoder_model_quantized.onnx"
        decoder = path / "onnx" / "decoder_model_merged_quantized.onnx"
        tokenizer = path / "tokenizer.json"
        for p in (encoder, decoder, tokenizer):
            if not p.exists():
                raise FileNotFoundError(
                    f"Moonshine asset missing: {p} — set CACTUS_HACK_USE_STUB=1 to "
                    "fall back to the stub engine, or re-run the model fetch."
                )
        _LOG.info("MoonshineSttEngine: loading ONNX graphs from %s", path)
        sess_opts = ort.SessionOptions()
        sess_opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
        self._encoder_sess = ort.InferenceSession(str(encoder), sess_opts, providers=["CPUExecutionProvider"])
        self._decoder_sess = ort.InferenceSession(str(decoder), sess_opts, providers=["CPUExecutionProvider"])
        # Tokenizer load — best effort. If `tokenizers` is not
        # available we still emit confirmed/pending fields, just with
        # raw token-id strings instead of decoded text. Engine never
        # crashes on tokenizer load.
        self._tokenizer = self._load_tokenizer(tokenizer)

        self._states: dict[str, _MoonshineStreamState] = {}
        self._final_after_chunks = final_after_chunks
        # Per-engine lock to serialize ONNX session calls — ORT sessions
        # are thread-safe but cheap mutex avoids accidental contention.
        self._lock = asyncio.Lock()

    def _load_tokenizer(self, tokenizer_json: Path) -> Any:
        try:
            from tokenizers import Tokenizer  # type: ignore  # noqa: WPS433
            return Tokenizer.from_file(str(tokenizer_json))
        except Exception as exc:
            _LOG.warning(
                "MoonshineSttEngine: tokenizer load failed (%s); "
                "decoded text will fall back to raw token ids.",
                exc,
            )
            return None

    async def decode_chunk(self, stream_id: str, pcm: bytes) -> DecodeResult:
        state = self._states.setdefault(stream_id, _MoonshineStreamState())
        state.pcm.extend(pcm)
        state.chunks_seen += 1
        chunk_idx = state.chunks_seen

        async with self._lock:
            transcript_text, confidence = await asyncio.to_thread(
                self._decode_blocking, bytes(state.pcm)
            )

        is_final = (
            (not state.finalized)
            and chunk_idx >= self._final_after_chunks
            and bool(transcript_text)
        )
        if is_final:
            state.finalized = True
            state.last_confirmed = transcript_text
            return DecodeResult(
                transcript=SttResponse(
                    confirmed=transcript_text,
                    pending="",
                    confidence=confidence,
                ),
                is_final=True,
            )
        if state.finalized:
            # Idle: per the contract, one finalization per open stream.
            return DecodeResult(
                transcript=SttResponse(confirmed="", pending="", confidence=0.0),
                is_final=False,
            )
        return DecodeResult(
            transcript=SttResponse(
                confirmed="",
                pending=transcript_text,
                confidence=confidence,
            ),
            is_final=False,
        )

    async def close(self, stream_id: str) -> None:
        self._states.pop(stream_id, None)

    # ------------------------------------------------------------------
    # ONNX glue.
    # ------------------------------------------------------------------

    def _decode_blocking(self, pcm_bytes: bytes) -> tuple[str, float]:
        np = self._np
        if not pcm_bytes:
            return "", 0.0

        audio = np.frombuffer(pcm_bytes, dtype=np.int16).astype(np.float32) / 32768.0
        if audio.size < self._SAMPLE_RATE // 10:
            # Less than 100ms of audio — too short for a useful encode.
            return "", 0.0
        # Moonshine encoder takes shape `[batch, samples]` of float32.
        encoder_in = audio[np.newaxis, :].astype(np.float32)
        try:
            encoder_outputs = self._encoder_sess.run(
                None, {self._encoder_sess.get_inputs()[0].name: encoder_in}
            )
        except Exception as exc:
            _LOG.debug("MoonshineSttEngine: encoder failed: %s", exc)
            return "", 0.0
        # `last_hidden_state` is the only output for the encoder graph.
        last_hidden = encoder_outputs[0]

        # Greedy decode using the merged decoder (handles both first
        # token and with-past via the `use_cache_branch` flag).
        try:
            tokens = self._greedy_decode(last_hidden)
        except Exception as exc:
            _LOG.debug("MoonshineSttEngine: decode failed: %s", exc)
            return "", 0.0

        text = self._detokenize(tokens)
        # Moonshine doesn't surface token-level probabilities through
        # the bare ONNX graphs in a cheap way; we report a fixed
        # confidence keyed off whether we got non-empty output. This
        # keeps the wire shape honest (downstream gates on > threshold)
        # while not over-promising.
        confidence = 0.9 if text else 0.0
        return text, confidence

    def _greedy_decode(self, encoder_hidden: Any) -> list[int]:
        np = self._np
        decoder = self._decoder_sess
        input_names = {i.name for i in decoder.get_inputs()}
        output_names = [o.name for o in decoder.get_outputs()]

        # Build empty past_key_values (zero-length cache for the first
        # step). We discover the layer count by counting present-side
        # outputs.
        present_outputs = [n for n in output_names if "present" in n]
        # Each layer contributes 4 present tensors (decoder k/v + encoder k/v).
        num_layers = max(1, len(present_outputs) // 4)
        # Decoder hidden state head dim per Moonshine config (8 heads * 52 head_dim = 416).
        head_dim = 52
        num_kv_heads = 8

        def empty_past() -> dict[str, Any]:
            past: dict[str, Any] = {}
            for layer in range(num_layers):
                past[f"past_key_values.{layer}.decoder.key"] = np.zeros(
                    (1, num_kv_heads, 0, head_dim), dtype=np.float32
                )
                past[f"past_key_values.{layer}.decoder.value"] = np.zeros(
                    (1, num_kv_heads, 0, head_dim), dtype=np.float32
                )
                past[f"past_key_values.{layer}.encoder.key"] = np.zeros(
                    (1, num_kv_heads, 0, head_dim), dtype=np.float32
                )
                past[f"past_key_values.{layer}.encoder.value"] = np.zeros(
                    (1, num_kv_heads, 0, head_dim), dtype=np.float32
                )
            return past

        token_ids: list[int] = []
        cur = self._DECODER_START_TOKEN_ID
        past = empty_past()

        for step in range(self._MAX_DECODE_TOKENS):
            feeds: dict[str, Any] = {}
            if "input_ids" in input_names:
                feeds["input_ids"] = np.array([[cur]], dtype=np.int64)
            if "encoder_hidden_states" in input_names:
                feeds["encoder_hidden_states"] = encoder_hidden
            if "use_cache_branch" in input_names:
                feeds["use_cache_branch"] = np.array([step > 0], dtype=bool)
            for k, v in past.items():
                if k in input_names:
                    feeds[k] = v
            try:
                outs = decoder.run(None, feeds)
            except Exception:
                break
            logits = outs[0]
            next_id = int(np.argmax(logits[0, -1]))
            if next_id == self._EOS_TOKEN_ID:
                break
            token_ids.append(next_id)
            cur = next_id
            # Pull present_* outputs back into past for the next step.
            for idx, name in enumerate(output_names):
                if "present" in name:
                    past_name = name.replace("present", "past_key_values")
                    if past_name in input_names:
                        past[past_name] = outs[idx]
        return token_ids

    def _detokenize(self, token_ids: list[int]) -> str:
        if not token_ids:
            return ""
        if self._tokenizer is None:
            return " ".join(str(t) for t in token_ids)
        try:
            return self._tokenizer.decode(token_ids).strip()
        except Exception:
            return " ".join(str(t) for t in token_ids)
