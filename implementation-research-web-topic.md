# Implementation research — Web / Topic segmentation

## Summary

**Frame: MAD has a working topic projection lifted from a mafia-game engine. This doc is about what to layer on top if it falls short in a real two-speaker voice conversation, specifically:**

1. MAD's projection was built for a structured game (discrete speech acts, known phases). A salmon sales call has looser structure — boundaries between "stating need" → "negotiating quantity" → "closing" may not trip the MAD heuristics, especially if it keys on game-specific signals (voting, accusing, etc.).
2. The hackathon PRD explicitly calls this risk out in §8: *"Topic detection sensitivity — too coarse → tools fire late; too fine → tools fire constantly. Expose a knob and tune."* The MAD projection may not have such a knob, or its knob may be pitched at a game's timescale rather than a tool-commit-latency timescale.
3. The pattern across the literature is that no single method is perfect: the strongest systems combine a **fast, cheap detector** (embedding similarity over a sliding window) with a **slow, smart confirmer** (LLM prompted with recent turns) and use **hysteresis + minimum dwell time** to suppress chatter.

Below: three concrete supplementary approaches, ranked by ease of bolt-on; real-time considerations; sensitivity-tuning patterns. Every approach can degrade to a no-op if MAD's projection already fires cleanly on the demo scripts.

## Per-requirement analysis

### R-07: Topic projection — supplementary approaches

**Approach (ranked by ease of bolt-on):**

**A1. Embedding sliding-window cosine — drop-in detector (EASIEST).**
- Maintain a rolling buffer of the last N utterances. At each new utterance, compute the embedding of the last `k` utterances (as a concatenated block) and compare cosine similarity to the embedding of the `k` utterances before that. A drop below a threshold → candidate topic boundary.
- This is the embedding-era generalization of TextTiling (NLTK's `TextTilingTokenizer` parameters `w` = pseudosentence size, `k` = block size, defaults `w=20`, `k=10`), modernized by Song et al. 2016 "embedding-enhanced TextTiling" for dialogue, and further by DeepTiling (Ighina) which plugs `sentence-transformers` encoders into the same schema. See https://www.nltk.org/api/nltk.tokenize.texttiling.html and https://github.com/Ighina/DeepTiling.
- For a two-speaker call at conversational speed (~2–4 utterances per 10s), `k=2` or `k=3` on the block side and sentence-level embeddings works; tune threshold on the salmon transcript. LlamaIndex's `SemanticSplitterNodeParser` uses `buffer_size=1` with `breakpoint_percentile_threshold=95` as defaults — i.e. only the top 5% of similarity drops count as boundaries. See https://developers.llamaindex.ai/python/examples/node_parsers/semantic_chunking/ and https://towardsdatascience.com/a-visual-exploration-of-semantic-text-chunking-6bb46f728e30/.
- Embedding options (ranked by fit for on-server CPU inference):
  - **`sentence-transformers/all-MiniLM-L6-v2`** — 22 MB, 384-dim, free, well-benchmarked. Default choice for latency-sensitive local embedding. https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2
  - **OpenAI `text-embedding-3-small`** — 1536-dim, $0.00002/1k tokens, optimized for latency and storage. Use if cloud cost is fine and you want fewer ops. https://developers.openai.com/api/docs/models/text-embedding-3-small
  - **Cohere `embed-english-light-v3.0`** — 384-dim, documented 5ms query encoding latency in VPC. https://docs.cohere.com/docs/cohere-embed and https://huggingface.co/Cohere/Cohere-embed-english-light-v3.0
- This supplements MAD cleanly: run it in parallel, vote. If MAD says "no change" but cosine drop is extreme (e.g. below 5th percentile of the rolling distribution), surface as a topic-change candidate.

**A2. LLM confirmer on top of the fast detector (HYBRID, BEST ACCURACY).**
- When either MAD or A1 flags a candidate boundary, run an LLM pass with a narrow prompt like: *"Here are the last 6 utterances. Did the topic shift between utterance N and N+1? Answer JSON `{changed: bool, new_topic: string, confidence: 0..1}`."* Only emit `topic_changed` if confidence > threshold.
- Rationale: embedding-only methods catch abrupt lexical shifts but miss subtle "bridge entity" shifts; LLMs catch subtle shifts but are too expensive to run on every utterance. Literature review confirms subtle shifts via bridge entities are the hard case for pure embedding methods. See https://arxiv.org/html/2404.03820v1 (CantTalkAboutThis — topic-following is hard on subtle shifts).
- Prompt pattern: few-shot with 2–3 examples of "changed / not changed" demonstrations consistently outperforms zero-shot; give the model multi-turn context rather than single-turn pairs. https://www.promptingguide.ai/techniques/fewshot
- Two prompt patterns for the LLM pass (pick ONE, don't mix in the hackathon):
  - **Boundary check (cheap):** "Did topic change between turns N and N+1? Y/N + label." Runs in ~300–600ms on a small model. Only fires on candidate signals from A1/MAD.
  - **Bucket classify:** "Which topic bucket does utterance N belong to?" Requires a pre-declared topic taxonomy and is less flexible for open-ended calls. Skip this pattern for the hackathon — the MVP demos (salmon, on-call) both have free-form topics.

**A3. Full replacement: dialogue-aware neural segmenter.**
- If MAD's projection is truly unusable, DialSTART (https://arxiv.org/abs/2305.02747) and the utterance-rewriting segmenter (https://arxiv.org/abs/2409.07672) are the strongest unsupervised dialogue-topic-segmentation methods in the 2024–25 literature. Both learn topic-aware utterance representations specifically from dialogue. Overkill for a hackathon — listed only for completeness. Recent survey: https://arxiv.org/pdf/2411.16613 (Ghinassi, "Recent Trends in Linear Text Segmentation").
- BERTopic has an online mode (`.partial_fit`) but the maintainers explicitly say it's not designed for strict real-time — batch-incremental, mini-batch oriented. Not the right tool for per-utterance detection in a live call. https://maartengr.github.io/BERTopic/getting_started/online/online.html and https://bertopic.com/is-bertopic-suitable-for-real-time-applications/

**Ranked recommendation for the hackathon:**
1. Ship MAD as-is; measure on the salmon transcript.
2. If MAD under- or over-fires, add **A1** (embedding sliding window) as a parallel detector. This is ~50 lines of Python plus a sentence-transformers dep. Vote with MAD via OR (either fires → candidate) or AND (both must fire → committed).
3. If accuracy still isn't good enough, add **A2** (LLM confirmer) gated on candidates from step 2. This adds latency but gates only on flagged turns, so average latency stays low.
4. Do NOT reach for A3 during the hackathon.

**External references:**

- NLTK `TextTilingTokenizer` — reference implementation of sliding-window block comparison with `w`, `k`, smoothing, and `cutoff_policy` (`HC` = hysteresis cutoff, `LC` = liberal cutoff). Hysteresis is already baked into the canonical algorithm. https://www.nltk.org/api/nltk.tokenize.texttiling.html
- Hearst 1997, original TextTiling: https://aclanthology.org/J97-1003.pdf
- Song et al. 2016, "Dialogue Session Segmentation by Embedding-Enhanced TextTiling": https://arxiv.org/abs/1610.03955
- Ighina, DeepTiling (TextTiling on `sentence-transformers` embeddings): https://github.com/Ighina/DeepTiling
- Choi 1999, C99 (similarity matrix + rank transform + divisive clustering): https://github.com/logological/C99
- Alemi & Ginsparg 2015, "Text Segmentation based on Semantic Word Embeddings": https://arxiv.org/pdf/1503.05543
- DialSTART (unsupervised dialogue topic segmentation, 2023): https://arxiv.org/abs/2305.02747
- Utterance-rewriting dialogue segmenter (2024): https://arxiv.org/abs/2409.07672
- Ghinassi 2024 survey: https://arxiv.org/pdf/2411.16613
- LlamaIndex `SemanticSplitterNodeParser` — canonical semantic-chunking API with `breakpoint_percentile_threshold` knob: https://developers.llamaindex.ai/python/examples/node_parsers/semantic_chunking/
- LangChain `SemanticChunker` — supports `percentile`, `standard_deviation`, `interquartile` threshold modes: https://www.lancedb.com/blog/chunking-techniques-with-langchain-and-llamaindex
- "Is Semantic Chunking Worth the Computational Cost?" (2024) — the dose-of-reality: semantic chunking doesn't always beat fixed-size, but *this* use case (detecting explicit topic shifts in spoken dialogue) is exactly the high-topic-diversity case where it does. https://arxiv.org/html/2410.13070v1
- BERTopic online mode: https://maartengr.github.io/BERTopic/getting_started/online/online.html
- CantTalkAboutThis (topic adherence in dialogue) — subtle bridge-entity shifts are the hard case: https://arxiv.org/html/2404.03820v1
- "Context is the Key for LLM-Based Text Segmentation": https://link.springer.com/chapter/10.1007/978-3-031-97141-9_10
- Semantic turn detection (Speechmatics) — uses SLM probability of `<|im_end|>` token; similar trick could emit `<|topic_end|>` probability: https://blog.speechmatics.com/semantic-turn-detection

**Gotchas:**

- **Two speakers confound naive embedding models.** The embedding of "How much?" (Bob) vs "I need 15 pounds of salmon" (Alice) will be very different in vector space even within the *same* topic. Mitigation: embed a rolling *block* of the last k utterances (e.g. k=3) on each side, not individual utterances. This is exactly what TextTiling's `k` parameter does.
- **Short-utterance noise.** In a live call, backchannels ("yeah", "mhm", "right") will crater embedding similarity if included as individual units. Filter out utterances below a word threshold (~3 words) before putting them in the segmentation buffer, but keep them in the transcript.
- **Silence is not a topic boundary.** Pauses during thinking ≠ topic shift. VAD-driven silence detection is great for turn-taking (`livekit.com/blog/turn-detection-voice-agents-vad-endpointing-model-based-detection`) but a poor topic-change signal. Use it as a *permissive* signal only: "only consider emitting topic_changed if there's been ≥1s of silence AND the embedding-drop condition fires."
- **Latency budget:** the PRD implies tools should fire within a few seconds of a topic ending. Embedding-only approach adds ~20–50ms per utterance on MiniLM (local CPU). LLM confirmer adds ~300–800ms per candidate (small local model) or 200–500ms (cloud Claude Haiku / Gemini Flash). Both are fine. Budget dies if you run LLM confirmer on *every* utterance — only run it on candidate flags.
- **Hysteresis / anti-chatter is non-optional.** Without it, a noisy similarity signal near the threshold will oscillate, emitting `topic_changed` every few seconds. See below under "Sensitivity tuning."
- **Embedding model warm-up cost.** MiniLM on CPU has a first-inference cost of ~500ms (model load + graph warm). Warm at server startup, not first call.
- **Prompt cost budget for A2.** Boundary-check prompt stays small (last ~6 turns × ~30 tokens = ~200 input tokens, <50 output). At Haiku rates, roughly $0.0001 per candidate check — negligible for the demo; still bound it per call.

**Open questions:**

- Does MAD's existing projection expose a tunable sensitivity knob, or is it hard-coded to mafia-game phases? If it's phase-machine-based, it may simply not fire on the salmon script at all. The IN-REPO MAD expert should answer this; if "no," A1 becomes mandatory rather than supplementary.
- What's MAD's output schema for `topic_changed`? Supplementary detectors need to emit the same event shape to plug in cleanly.
- Is the topic *label* important for downstream R-08 (commit-review prompt), or only the boundary *event*? If the label matters, the LLM confirmer (A2) is also the natural labeler. If only the boundary matters, A1 alone may be enough.
- Do we want `topic_changed` to be authoritative or provisional? If provisional, clients can speculatively commit and roll back; if authoritative, we need higher confidence before emitting. PRD R-08 implies authoritative (commit logic runs on the event), so lean toward higher confidence + minimum dwell.
- How long is a "topic" expected to be on average in the MVP demos? Salmon script: ~3 topics over ~30 seconds of dialogue → ~10 seconds per topic. This sets the lower bound on `minimum_dwell_seconds` (suggest 4–6s).

## Notes for tech lead

**Concrete parameters to start with (tune on salmon transcript):**

- Embedding model: `sentence-transformers/all-MiniLM-L6-v2` (local, 22 MB, free). Fallback: `text-embedding-3-small`.
- Sliding window: embed a block of the last 3 utterances (concat with speaker tag, e.g. `"Alice: ... Bob: ... Alice: ..."`). Compare against the block of the 3 before that.
- Threshold: start with percentile-based, not absolute. Maintain a rolling window of the last 30 similarity scores; flag a boundary when the current score is below the 10th percentile of that window. This auto-adapts to calls that are more or less topically diverse.
- Minimum dwell: `≥ 4 seconds` since last `topic_changed`. Suppresses chatter.
- Hysteresis: require the similarity to stay below the threshold for 2 consecutive utterance-events before firing (debounce). Analogous to the `HC` (hysteresis cutoff) policy in NLTK's TextTiling.
- Short-utterance filter: drop utterances with <3 content words from the segmentation buffer (but keep them in the transcript for the LLM and UI).

**Sensitivity knob for §8 risk:**
Expose ONE user-facing slider labeled something like "topic sensitivity: coarse ↔ fine" that maps to the percentile threshold: coarse = 5th percentile (fires rarely), fine = 25th percentile (fires often). Keep minimum dwell time fixed server-side (don't expose; it's a safety rail). This single knob is sufficient for the demo tuning described in PRD §8.

**Integration shape:**
- Add a new `TopicSegmenter` class next to MAD's existing projection in the cloud server.
- It subscribes to the same `utterance` event stream.
- Emits candidate events to a small decision layer that combines: (MAD's signal) + (embedding signal) + (minimum-dwell gate) → final `topic_changed` event.
- If MAD's projection is working fine on the demo script, the embedding detector runs silently as a sanity check / fallback. Flip it on via a config flag if MAD proves unreliable.

**Demo-day failure mode to prepare for:**
Over-firing (too fine, tools commit mid-thought) is worse than under-firing (topic drags on). Default the sensitivity knob to the COARSE end. If the demo script reliably produces the 3 expected boundaries with the coarse setting, ship that.

**Do NOT bother with:**
- Full neural retraining on dialogue data (DialSTART etc.) — no budget, no training data, wrong shape.
- BERTopic online mode — wrong granularity and explicit non-guarantee of real-time.
- Bucket-classification prompts — the MVP topics are open-ended; no taxonomy to classify into.
- TTS-pause-based segmentation (pause > threshold = topic boundary) — incorrect signal, see gotchas. Use pauses only as a soft gate, not the primary signal.

Sources:
- [NLTK TextTilingTokenizer](https://www.nltk.org/api/nltk.tokenize.texttiling.html)
- [TextTiling (Hearst 1997)](https://aclanthology.org/J97-1003.pdf)
- [Embedding-Enhanced TextTiling for Dialogue](https://arxiv.org/abs/1610.03955)
- [DeepTiling](https://github.com/Ighina/DeepTiling)
- [C99 text segmentation](https://github.com/logological/C99)
- [DialSTART](https://arxiv.org/abs/2305.02747)
- [Utterance-rewriting dialogue segmenter](https://arxiv.org/abs/2409.07672)
- [Ghinassi 2024 linear text segmentation survey](https://arxiv.org/pdf/2411.16613)
- [LlamaIndex SemanticSplitterNodeParser](https://developers.llamaindex.ai/python/examples/node_parsers/semantic_chunking/)
- [LangChain / LlamaIndex chunking comparison](https://www.lancedb.com/blog/chunking-techniques-with-langchain-and-llamaindex)
- [Is Semantic Chunking Worth the Computational Cost?](https://arxiv.org/html/2410.13070v1)
- [BERTopic online mode](https://maartengr.github.io/BERTopic/getting_started/online/online.html)
- [BERTopic real-time suitability](https://bertopic.com/is-bertopic-suitable-for-real-time-applications/)
- [CantTalkAboutThis](https://arxiv.org/html/2404.03820v1)
- [sentence-transformers all-MiniLM-L6-v2](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2)
- [OpenAI text-embedding-3-small](https://developers.openai.com/api/docs/models/text-embedding-3-small)
- [Cohere embed models](https://docs.cohere.com/docs/cohere-embed)
- [Few-shot prompting guide](https://www.promptingguide.ai/techniques/fewshot)
- [LiveKit turn detection](https://livekit.com/blog/turn-detection-voice-agents-vad-endpointing-model-based-detection)
- [AssemblyAI turn detection](https://www.assemblyai.com/blog/voice-agent-turn-detection)
- [Speechmatics semantic turn detection](https://blog.speechmatics.com/semantic-turn-detection)
- [Visual exploration of semantic chunking](https://towardsdatascience.com/a-visual-exploration-of-semantic-text-chunking-6bb46f728e30/)
- [Context is the Key for LLM-Based Text Segmentation](https://link.springer.com/chapter/10.1007/978-3-031-97141-9_10)
