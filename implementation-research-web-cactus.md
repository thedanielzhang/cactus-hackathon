# Implementation research — Web / Cactus + FunctionGemma

## Summary

- **Cactus** is a YC-backed C++ inference engine for mobile/edge with React Native, Flutter, Kotlin, and Python bindings. Stable release train is at v1.12 (April 2026) and the company explicitly ran a DeepMind-sponsored hackathon around FunctionGemma — so the RN+FunctionGemma path is the supported one, not an off-label combination. (https://github.com/cactus-compute/cactus, https://docs.cactuscompute.com/v1.12/)
- **FunctionGemma-270m-it** is Google's specialist tool-calling Gemma-3 variant (270M params, 32K context, 288MB quantized) released under the Gemma license. It uses a **custom special-token format** (not raw JSON) for both tool declarations and tool call outputs, and supports parallel tool calls. Zero-shot accuracy on BFCL Simple is ~61.6%, Live Parallel Multiple only 20.8% — fine-tuning is strongly recommended by Google. (https://ai.google.dev/gemma/docs/functiongemma/model_card, https://huggingface.co/google/functiongemma-270m-it)
- **Cactus Python SDK** exists (`cactus_init` / `cactus_complete` / `cactus_transcribe`), returns structured JSON with `function_calls`, `thinking`, `confidence`, `cloud_handoff`, and per-response timing. It is the natural engine behind `/infer/stt` and `/infer/llm`. There is **no official FastAPI integration** — you wrap it yourself. (https://github.com/cactus-compute/cactus/blob/main/python/README.md)
- For R-08 **commit-review**, the closest named pattern is **Reflexion / Reflection / Critic** (draft → critique → commit) combined with **Plan-and-Execute** staging. No off-the-shelf "stage/commit/discard/defer" prompt template exists in the literature; treat as a custom structured-output task with a Generator-Critic split.

---

## Per-requirement analysis

### R-05: Agent inference tick

**Approach:**
- Use **FunctionGemma-270m-it via Cactus** on iOS. The Cactus RN SDK (`CactusLM.complete({ messages, tools, onToken })`) directly exposes `functionCalls` in the response — this is the primitive you want for `staged_tool_calls`. (https://github.com/cactus-compute/cactus-react-native)
- **Prompt skeleton** required by FunctionGemma (non-negotiable, per Google):
  - First message must be `role: "developer"`, content literally beginning with `"You are a model that can do function calling with the following functions"`. Without this exact trigger the model falls back to plain-text generation. (https://ai.google.dev/gemma/docs/functiongemma/formatting-and-best-practices)
  - Tools are passed through `processor.apply_chat_template(messages, tools=[...])` — the tokenizer inserts `<start_function_declaration>...<end_function_declaration>` blocks using `<escape>` wrapping for all string values. You do **not** hand-build this prompt; you let the tokenizer / Cactus SDK do it.
  - Output for tool calls is emitted as `<start_function_call>call:fn_name{arg:<escape>value<escape>}<end_function_call>`. Cactus parses these tokens and hands you a `function_calls` array — you do not regex-match yourself when using Cactus. (https://huggingface.co/google/functiongemma-270m-it)
- **Mapping to `{topic_guess, staged_tool_calls: [{tool, args, rationale}]}`** — this schema cannot come straight from FunctionGemma: the model emits function calls, not free-form JSON, and the blog post flags that FunctionGemma does not natively emit a "thinking/rationale" channel. Two viable options:
  1. **Two-model split:** FunctionGemma produces `function_calls`. A second, tiny LLM call (Gemma-3 270M/1B base on Cactus) consumes the same transcript and emits `{topic_guess, rationales[]}` as plain JSON. Combine client-side.
  2. **Single-model via synthetic tools:** Declare two bookkeeping tools — `_set_topic(topic: str)` and `_stage(tool: str, args: object, rationale: str)` — and tell the model in the `developer` prompt to **only** call these. FunctionGemma will emit parallel calls which you reinterpret as the schema. Cleaner client code, but stretches a 270M model farther than it likely wants to go; measure.
- **Inference cadence:** fire on every finalized utterance and on each `topic_changed` event. On iPhone 17 Pro, Cactus measures 140 tok/s decode and sub-50ms TTFT for small models; FunctionGemma-270M should comfortably hit >100 tok/s decode even on iPhone 13-class hardware given the LFM2-350M reference (88 tok/s on iPhone 13 Mini). Budget: ~0.3s TTFT + 30–50 output tokens = <1s per tick, well inside a conversational budget. (https://docs.cactuscompute.com/v1.12/blog/gemma4/, https://github.com/cactus-compute/cactus/blob/main/blog/lfm2.5_350m.md)

**External references:**
- Cactus main repo: https://github.com/cactus-compute/cactus
- Cactus React Native SDK: https://github.com/cactus-compute/cactus-react-native
- Cactus v1 launch / performance numbers: https://huggingface.co/blog/rshemet/cactus-on-device-inference (blog — flagged as hypothesis; numbers match company docs)
- Cactus × DeepMind hackathon getting-started (this is directly our setup): https://github.com/cactus-compute/functiongemma-hackathon
- FunctionGemma formatting: https://ai.google.dev/gemma/docs/functiongemma/formatting-and-best-practices
- FunctionGemma full calling sequence: https://ai.google.dev/gemma/docs/functiongemma/full-function-calling-sequence-with-functiongemma
- FunctionGemma model card (Google): https://ai.google.dev/gemma/docs/functiongemma/model_card
- FunctionGemma model card (HF, with exact chat template code): https://huggingface.co/google/functiongemma-270m-it
- Google blog announcement: https://blog.google/technology/developers/functiongemma/
- Cactus-Compute HF org (pre-converted weights): https://huggingface.co/Cactus-Compute/functiongemma-270m-it

**Gotchas:**
- **The `developer` role is not optional.** Using `system` role or omitting the "You are a model that can do function calling..." opener silently degrades to prose output. Multiple sources flag this. (https://ai.google.dev/gemma/docs/functiongemma/formatting-and-best-practices)
- **Zero-shot accuracy is mediocre.** 61.6% on BFCL Simple, 20.8% on parallel multiple, jumps to 85% only after task-specific fine-tuning per Google. For a hackathon demo, expect to need **few-shot examples in the `developer` prompt** demonstrating the salmon-style scenario or accept some misfires. Don't promise perfect tool firing without measuring on your exact tool set.
- **No native "rationale" channel.** If you want `rationale` alongside each staged call, either pre-instruct the model to embed it in a synthetic tool arg (see `_stage(...)` above) or do a second pass with a small non-function-calling model.
- **Context budget is 32K total (input + output combined)**, not per side — watch rolling-transcript length on long calls. (https://ai.google.dev/gemma/docs/functiongemma/model_card)
- **Stop tokens for FunctionGemma are `[1, 106, 50, eos]`** per the Gemma cookbook — if you roll your own sampler loop, use those; if you use Cactus's `complete()` this is handled. (https://deepwiki.com/google-gemini/gemma-cookbook/3.3-functiongemma-(function-calling))
- Cactus's RN docs do not explicitly carry a FunctionGemma example yet (as of v1.12) — expect to adapt from the Python hackathon repo.

**Open questions:**
- Is `CactusLM.complete()` on RN returning `function_calls` in the same JSON shape as Python? The Python side explicitly lists it; RN readme mentions it but no schema dump. Confirm once the RN sample is in hand.
- Can we run two models (FunctionGemma + Gemma-1B) concurrently in one RN process, or do we time-slice? Memory on iPhone 13-class hardware with ~300MB × 2 models is doable but not yet benchmarked.
- Does Cactus's `confidence` score come from FunctionGemma naturally (it's not a standard Gemma output) or is it a Cactus-computed heuristic? Matters for whether we can use it as a staging threshold.

---

### R-08: Commit-review prompt

**Approach:**
- There is **no canonical prompt template** in the literature for `{commit | discard | defer}` over staged tool calls. Closest named patterns:
  - **Reflexion / Reflection (Shinn et al. 2023):** agent drafts, then self-critiques with an explicit structured output (missing/violated checks). (https://www.promptingguide.ai/techniques/reflexion, https://blog.langchain.com/reflection-agents/)
  - **Generator-Critic (Deeplearning.AI "Agentic Design Patterns Part 2"):** a separate critic agent evaluates against hard-coded criteria; failure → routed feedback. (https://www.deeplearning.ai/the-batch/agentic-design-patterns-part-2-reflection/)
  - **CRITIC (Gou et al.):** self-correction using external tool feedback to verify outputs — 10–30pt accuracy lifts.
  - **Plan-and-Execute / LLM Compiler:** plan separately from execution, commit at boundaries. (https://blog.langchain.com/planning-agents/, https://agent-patterns.readthedocs.io/en/stable/patterns/llm-compiler.html)
- **Concrete prompt recipe** (synthesized; backed by structured-output best practice of putting rationale field *before* decision field so the model reasons then commits — https://techsy.io/en/blog/llm-structured-outputs-guide):
  ```
  developer: You are a commit-review agent. For each staged tool call below,
    emit EXACTLY this JSON shape, in array order matching the input:
    [{
      "staged_index": int,
      "rationale": "why this decision given the resolved topic",
      "decision": "commit" | "discard" | "defer"
    }]
    Rules:
    - commit: the topic is now closed and this call is still semantically correct
    - discard: the speaker contradicted/superseded this call within the topic
    - defer: call may still fire but needs next topic's context to disambiguate
  user: <resolved topic label>
  user: <transcript slice for the just-ended topic>
  user: <JSON array of staged calls with args and rationales>
  ```
- **Model choice:** do NOT use FunctionGemma for this pass — FunctionGemma is tuned to emit function calls, not free JSON judgments. Use a small general Gemma (Gemma-3 270M base or Gemma-3 1B) on Cactus, or route to cloud (Claude) if the dispatcher is willing to eat the latency. Cactus's `cloud_handoff` flag + confidence score could drive this automatically. (https://docs.cactuscompute.com/v1.12/blog/gemma4/)
- **Structured output:** constrain via JSON mode if Cactus supports it; otherwise parse + retry on malformed output with one repair prompt.

**External references:**
- Reflexion paper / pattern: https://www.promptingguide.ai/techniques/reflexion
- Reflection Agents (LangChain): https://blog.langchain.com/reflection-agents/
- Agent Patterns — Reflexion: https://agent-patterns.readthedocs.io/en/stable/patterns/reflexion.html
- Plan-and-Execute: https://blog.langchain.com/planning-agents/
- LLM Compiler pattern: https://agent-patterns.readthedocs.io/en/stable/patterns/llm-compiler.html
- Structured output reasoning-first ordering: https://techsy.io/en/blog/llm-structured-outputs-guide
- Agentic design patterns (Part 2, Reflection): https://www.deeplearning.ai/the-batch/agentic-design-patterns-part-2-reflection/

**Gotchas:**
- **Tiny models hallucinate "commit" as a default.** Reflexion literature repeatedly flags that small critics bias toward accepting. Add a one-shot negative example in the developer prompt where a stale call is correctly discarded ("salmon → tuna") to anchor discard behavior.
- **Don't feed the raw staged-call FunctionGemma tokens back in.** Convert to plain JSON first — the critic model is not a function-calling model and will get confused by `<start_function_call>` tokens.
- **Idempotency matters on commit.** If the critic flakes and you retry, the tool must not double-execute. Key each committed call by `(call_id, topic_id, tool, canonical_args_hash)`.
- **Defer is dangerous.** PRD caps at 1-topic carry; enforce this outside the prompt — don't trust the LLM to remember how many times it's already deferred.

**Open questions:**
- Does commit-review run on-device or in the cloud? On-device keeps latency low but a 270M critic is weak; cloud is more accurate but adds a round-trip at the exact moment the user is finishing a topic and wants feedback.
- Do we share the critic LLM with the R-05 inference tick (save memory, reload weights) or keep a second model resident (faster, more RAM)?
- Does Cactus's `cloud_handoff` signal suffice to auto-escalate ambiguous critiques, or do we want a deterministic rule (e.g., always escalate defers)?

---

### R-13: Cactus Python FastAPI wrap

**Approach:**
- **There is no built-in Cactus FastAPI server.** The Python SDK is a set of functions: `cactus_init`, `cactus_complete`, `cactus_transcribe`, `cactus_embed`, streaming variants. You wrap these in FastAPI yourself. (https://github.com/cactus-compute/cactus/blob/main/python/README.md)
- **Install path** per the hackathon repo: clone + `source ./setup` + `cactus build --python` + `cactus download <model>`. Models live under `weights/<name>`. No pip package (as of v1.12). (https://github.com/cactus-compute/functiongemma-hackathon)
- **Recommended server shape** (synthesized from FastAPI best-practice guides):
  ```python
  from contextlib import asynccontextmanager
  from fastapi import FastAPI
  from cactus import cactus_init, cactus_complete, cactus_transcribe, cactus_destroy

  models = {}

  @asynccontextmanager
  async def lifespan(app: FastAPI):
      models["llm"] = cactus_init("weights/functiongemma-270m-it")
      models["stt"] = cactus_init("weights/whisper-small")  # or parakeet/moonshine
      # warm each with a dummy inference to avoid first-request spike
      yield
      cactus_destroy(models["llm"])
      cactus_destroy(models["stt"])

  app = FastAPI(lifespan=lifespan)
  ```
  - Use **lifespan** (the `on_event("startup")` decorator is deprecated as of FastAPI 0.109). (https://fastapi.tiangolo.com/advanced/events/)
  - **Warm at startup**, don't lazy-load — warmup eliminates 10–50× first-request latency spike per ML serving best practices. (https://tildalice.io/fastapi-model-serving-5-steps-inference/, https://apxml.com/courses/fastapi-ml-deployment/chapter-3-integrating-ml-models/loading-models-fastapi)
  - **Run uvicorn with `--workers 1`** and offload CPU-bound inference to a threadpool — multi-worker duplicates model weights across processes. (Loading Models into FastAPI — apxml article above)
- **Two endpoints, same shapes as the iOS on-device path:**
  - `POST /infer/stt`: multipart audio chunk (~500ms PCM) → `{segments: [{speaker?, text, ts_start, ts_end}], confidence, ...timing}`. `cactus_transcribe()` returns this structure directly; pass PCM via its `pcm_data` arg.
  - `POST /infer/llm`: `{messages: [...], tools: [...], options: {...}}` → the exact JSON Cactus's `cactus_complete` already emits (`response`, `function_calls`, `thinking`, `confidence`, `cloud_handoff`, timing). Just pass-through.
- **Fallback:** if Cactus server-side performance is inadequate on a laptop CPU (decode ≈100 tok/s on Mac M4 Pro per Cactus docs — should be fine), fall through to OpenAI Whisper for STT and Claude/Gemini for LLM, matching the PRD's §4 "fallback registry" in sample-server. (https://docs.cactuscompute.com/v1.12/blog/gemma4/)

**External references:**
- Cactus Python SDK README: https://github.com/cactus-compute/cactus/blob/main/python/README.md
- Cactus engine C API docs: https://github.com/cactus-compute/cactus/blob/main/docs/cactus_engine.md
- Cactus v1.12 docs home: https://docs.cactuscompute.com/v1.12/
- Hackathon setup script: https://github.com/cactus-compute/functiongemma-hackathon
- FastAPI lifespan (canonical): https://fastapi.tiangolo.com/advanced/events/
- Loading models in FastAPI: https://apxml.com/courses/fastapi-ml-deployment/chapter-3-integrating-ml-models/loading-models-fastapi
- FastAPI model serving patterns (blog — hypothesis): https://tildalice.io/fastapi-model-serving-5-steps-inference/

**Gotchas:**
- **Model load is sync and slow.** Expect tens of seconds for first load from disk; always hide behind lifespan startup, never lazy-load on first request. (Loading Models into FastAPI guide)
- **Global model handle is not thread-safe by default.** Cactus handles are opaque C objects — concurrent `cactus_complete` calls on the same handle will race. Serialize with an `asyncio.Lock` per model, or hold a small pool of handles.
- **No GGUF.** Cactus uses proprietary weight packaging; you must `cactus download` rather than point at HF GGUFs. Models available: FunctionGemma-270M (via Cactus-Compute HF org), LFM2, Whisper, Moonshine, Parakeet, PyAnnote. (https://huggingface.co/Cactus-Compute)
- **Moonshine requires FP16** per the engine docs — if you use it for STT pick FP16 explicitly. Whisper is the safe default.
- **Memory budget on dev laptops:** FunctionGemma-270M at int8 ≈ 288MB; Whisper-small ≈ 500MB. Both fit easily on a modern laptop; budget ~1GB extra for KV cache and inference scratch per Cactus's typical `ram_usage_mb` ~70–250MB range.
- **RN ↔ Python parity risk:** the PRD's acceptance criterion is "desktop behavior observably identical to iOS." If RN returns subtly different `function_calls` JSON than Python (e.g., arg-name snake_case vs camelCase, missing `thinking` field), the dispatcher diverges. Write a thin response-normalizer layer on top of both SDKs.

**Open questions:**
- Which STT model to standardize on? Whisper-small is the safe choice for parity (runs everywhere); Parakeet/Moonshine are faster but iOS-side may not have them shipped in the RN sample.
- Do we need streaming over HTTP (SSE / chunked) for `/infer/stt` to match `cactus_stream_transcribe_*`, or is 500ms chunked POST with per-request responses sufficient for the demo?
- Does Cactus Python SDK build on Apple Silicon *and* Linux cloud VMs without code changes? The README implies yes (C FFI underneath) but no CI matrix is published — test early if we want the FastAPI server deployable anywhere but a MacBook.

---

## Notes for tech lead

1. **FunctionGemma-270M is weak zero-shot.** BFCL Simple 61.6% / Live Parallel Multiple 20.8%. For the salmon demo to land reliably, plan on **few-shot examples** in the `developer` prompt, or budget time for a mini fine-tune on 50–100 synthetic call-context → tool-call pairs. Google's own demos hit 85% only *after* fine-tuning. Flag this as the biggest accuracy risk to the demo.
2. **The `developer` role is a load-bearing detail.** Triple-check the sample-app's Cactus wrapper passes the role string literally as `"developer"` with the literal content opener "You are a model that can do function calling with the following functions". Failing this silently, the model will output prose.
3. **R-05 schema mismatch:** FunctionGemma emits function calls, not a free JSON `{topic_guess, staged_tool_calls, rationale}` object. Two clean options — either (a) run a second tiny Gemma to produce topic/rationale in parallel with FG's tool-call output, or (b) define bookkeeping tools (`_set_topic`, `_stage`) and reinterpret FG's parallel calls as the staged-schema. Option (b) is simpler code, (a) is more robust. Decide before wiring the dispatcher.
4. **R-08 is a custom pattern.** Closest analogues are Reflexion and Generator-Critic; no library ships a "stage/commit/discard/defer" chain out-of-box. Treat it as a structured-output prompt with a plain Gemma (not FunctionGemma) as the critic. The prompt in R-08 above is a starting point, not validated.
5. **R-13: don't over-engineer.** A ~100-line FastAPI wrapper with lifespan-loaded handles + `asyncio.Lock` per model covers everything the desktop client needs. Skip multi-worker, skip vLLM, skip GPU. Laptop CPU is fine at 100 tok/s for a 270M model.
6. **Confidence / cloud_handoff is a gift.** Cactus bakes in both a `confidence` score and a `cloud_handoff` boolean in every response. Worth wiring to both the staging threshold (R-05) and the commit-review escalation (R-08) so low-confidence calls route to Claude automatically. (https://docs.cactuscompute.com/v1.12/blog/gemma4/)
7. **Benchmark day-1.** PRD §8 flags Cactus iPhone latency as an open risk. Run a measurement harness before CP2 — FunctionGemma-270M should hit <1s per tick on iPhone 13 and up, but validate with the *real* tool-set prompt (~300–800 tokens of tool declarations).
8. **Version pin.** Cactus is at v1.12.0 (April 8, 2026). The SDK is young — lock a specific release in the sample-app / Python deps and don't chase `main` mid-hackathon.
