# Implementation research — Web / Audio capture

## Summary

The core question — can we tee a WebRTC call's **remote** audio stream into an on-device STT — has fundamentally different answers on iOS RN and browser:

- **Browser (R-04): clean path.** `RTCPeerConnection`'s `track` event fires with a `MediaStreamTrack`; you wrap it in a `MediaStreamAudioSourceNode` via `audioContext.createMediaStreamSource()` (baseline-supported since 2017, works in Safari) and pipe to an `AudioWorkletNode` that emits 128-frame Float32 blocks. Buffer to ~500 ms, convert to Int16 PCM, POST. WebRTC's `MediaRecorder` route also works (Opus/WebM, `timeslice`-based chunking) but gives compressed audio the server must decode. For low-latency streaming STT, **prefer WebSocket over chunked POST** — most reference implementations (whisper_streaming_web, pipecat, Amazon Transcribe examples) use WS. ([MDN — MediaStreamAudioSourceNode](https://developer.mozilla.org/en-US/docs/Web/API/MediaStreamAudioSourceNode), [MDN — AudioWorkletProcessor.process](https://developer.mozilla.org/en-US/docs/Web/API/AudioWorkletProcessor/process))

- **iOS RN (R-03): blocked in stock `react-native-webrtc`.** The library does not expose a JS-accessible audio sink on `RTCAudioTrack` (only `VideoTrack.addRenderer` is wired up). A PR to add an audio-sink mechanism was **rejected**, and GitHub issue #1552 requesting raw audio access was **closed as not-planned**. ([rn-webrtc discourse](https://react-native-webrtc.discourse.group/t/is-there-any-way-for-me-to-implement-audio-processing/1763), [issue #1552](https://github.com/react-native-webrtc/react-native-webrtc/issues/1552)) Working around this requires **either** patching libwebrtc to attach a custom `AudioTrackSinkInterface` (non-trivial, but precedented — see Android success report in the webrtc-discuss thread) **or** tapping the mixed-output bus via `AVAudioEngine` **after** WebRTC has routed the remote stream to the speaker. The latter is the pragmatic hackathon path but mixes in the local mic echo unless you also use `.voiceChat` mode for AEC.

- **Open source references for "transcribe a WebRTC call" on iOS RN are essentially nonexistent** — every serious attempt I found either recorded the mic only (Medium post), was Android-only (webrtc-discuss thread), or forked libwebrtc.

**Recommendation:** For CP2, run local-mic STT through `whisper.rn`'s existing `RealtimeTranscriber` + `react-native-audio-pcm-stream` and treat remote STT as a stretch — or mirror the remote transcript from the peer's client over the cloud event stream (peer publishes their own local-mic transcript; you subscribe). This sidesteps the iOS remote-stream capture problem entirely and may actually be the right architecture: each endpoint transcribes its own mic, both transcripts flow through the event store, both clients render both. On desktop, do the honest thing (transcribe both local + remote via AudioWorklet).

## Per-requirement analysis

### R-03: iOS dual-stream STT

**Approach:**

Three viable paths, in decreasing order of hackathon-friendliness:

1. **"Each side transcribes itself" (recommended).** Only run STT on the local mic on each endpoint. Both clients publish `utterance{speaker:"self", text}` to the cloud event store; each client subscribes to the call's event stream and renders both speakers' utterances. This dodges every iOS remote-audio-capture problem. The peer's transcript arrives over the WebSocket event channel, not by re-running STT on audio that's already been transcribed on the other device. Matches the PRD's event-sourced architecture (R-12) cleanly.

2. **Mixed-output tap via `AVAudioEngine`.** Set the audio session to `.playAndRecord` with `.voiceChat` mode (enables iOS built-in AEC + AGC + noise suppression; full-duplex speaker and mic both live). `react-native-webrtc` will claim the audio session on `setLocalDescription` and route remote audio to the output. You then `installTap(onBus:0)` on `AVAudioEngine.inputNode` (or a mixer node tapping both). Because `.voiceChat` AEC subtracts the far-end signal, a mic tap gives you mostly-clean **local** audio — not the remote. If you want the remote signal you'd tap the output bus, but `installTap` on `AVAudioEngine.outputNode` is famously unreliable in practice (community consistently reports the tap never fires; works only on `mainMixerNode`). ([Apple devforums — tap not firing on outputNode](https://forums.developer.apple.com/forums/thread/47120), [Metova blog](https://metova.com/audio-manipulation-using-avaudioengine/)) And the WebRTC audio unit doesn't route through `AVAudioEngine`'s graph at all in a way you can tap — WebRTC uses its own VPIO audio unit directly.

3. **Fork + patch libwebrtc.** Add an `AudioTrackSinkInterface` to `RTCAudioTrack`. One developer in the discuss-webrtc thread reports doing this successfully on Android ("making changes in JavaAudioDeviceModule and WebRtcAudioTrack classes and rebuilding"), but no publicly documented iOS equivalent surfaced in any search. The precedent exists (pixiv/webrtc fork), but a hackathon budget for custom libwebrtc builds is risky.

**External references:**
- `whisper.rn`'s `RealtimeTranscriber` exposes an `AudioStreamInterface` abstraction — "You can create custom audio stream adapters by implementing the AudioStreamInterface. This allows integration with different audio sources or custom audio processing pipelines." Default adapter is `AudioPcmStreamAdapter` over `@fugood/react-native-audio-pcm-stream`. If path 3 works, implement a custom adapter that receives PCM from the libwebrtc sink. ([whisper.rn README](https://github.com/mybigday/whisper.rn))
- `react-native-audio-pcm-stream` (iOS uses Audio Queues, configurable sample rate/channels/bit depth, emits base64 PCM chunks via event). ([mybigday/react-native-audio-pcm-stream](https://github.com/mybigday/react-native-audio-pcm-stream))
- Cactus RN's `transcribe()` supports streaming; prompt parameter controls transcription. ([cactus-compute/cactus-react-native](https://github.com/cactus-compute/cactus-react-native))
- `react-native-incall-manager` (from the same org as `react-native-webrtc`) handles the audio session plumbing for a VoIP call (speaker/mic toggle, `.voiceChat` equivalents). Start with `InCallManager.start({media: 'audio'})` in `CallKeep`'s `didActivateAudioSession`. ([react-native-incall-manager](https://github.com/react-native-webrtc/react-native-incall-manager))
- WebRTC discuss-webrtc thread with Android success + iOS unsolved: ([iOS WebRTC remote audio recording](https://groups.google.com/g/discuss-webrtc/c/e-utTeSYe8k))
- Medium post that records mic-only via `AVAudioEngine installTap` during an RN-WebRTC call (authors explicitly do not intercept `RTCAudioTrack`): ([RN-WebRTC Recording Challenge](https://medium.com/@baproactive/react-native-webrtc-recording-challenge-f97154205f5a))

**Gotchas:**
- `AVAudioSessionCategoryPlayAndRecord` with `.voiceChat` mode can **conflict** with WebRTC, which configures the session itself on `setLocalDescription`. Symptoms: mode changes ignored, audio routes to earpiece, `onAudioRouteChanged` reason=3 (`CategoryChange`). Use `RTCAudioSession.sharedInstance().useManualAudio = true` and call `audioSessionDidActivate`/`Deactivate` from your CallKit provider hooks to own the lifecycle. ([rn-webrtc RTCAudioSession proposal #1270](https://github.com/react-native-webrtc/react-native-webrtc/issues/1270), [iOS AudioSession deactivated with callkeep](https://github.com/react-native-webrtc/react-native-callkeep/issues/489))
- `AVAudioSessionModeVideoChat` gives echo cancellation but `AVAudioPlayer` volume drops; `.default` mode restores volume but kills AEC. For VOIP, stick with `.voiceChat` and accept you cannot play unrelated media through `AVAudioPlayer` during a call. ([discuss-webrtc — AEC in playAndRecord](https://groups.google.com/g/discuss-webrtc/c/Ci_PCR6BJ7o))
- `installTap` on `outputNode` effectively never fires. Tap `mainMixerNode` or the specific node you control. ([Metova — AVAudioEngine](https://metova.com/audio-manipulation-using-avaudioengine/))
- iOS 18.4.1–18.7.1 on iPhone 16e: `installTap` callback stops after a phone-call interruption and doesn't recover. Newer phones only — unlikely to hit demo iPhones but worth knowing. ([Apple devforums](https://forums.developer.apple.com/forums/thread/741513))
- Running `react-native-audio-pcm-stream` simultaneously with `react-native-webrtc` on iOS is untested territory. Both want the mic. The mic can only have one consumer at the Audio Queue / `AUHAL` level; if PCM-stream grabs it exclusively, WebRTC's audio unit may be denied input and the call goes silent. Test this integration early — path 1 (cloud-relayed peer transcript) avoids this risk.
- Cactus iOS STT latency on-device is an open question flagged in the PRD itself (§8). Measure before committing architecture.

**Open questions:**
- **Can `react-native-audio-pcm-stream` and `react-native-webrtc` share the mic on iOS, or does the Audio Queue lock it exclusively?** Needs a spike.
- **Does `RTCAudioSession` expose a "post-render" callback that returns the mixed playback buffer** (far-end + any local playback)? Brief search suggests no — `pixiv/webrtc` fork added one for Unity, but not surfaced in stock libwebrtc.
- **Is there a `CactusSTT` API that accepts a raw PCM buffer** (not just `transcribe(file)` or an internal mic)? PRD §R-03 phrases this as "must we tee through AVAudioEngine" — the answer depends on whether Cactus has a `feedAudioChunk(Int16Array)` style method. VAH expert to answer.
- **If path 1 (cloud relay) is taken, how does the desktop-to-iOS case work?** Desktop transcribes its local mic via `/infer/stt`, emits `utterance{speaker:"self"}` event, iOS renders it. Seems clean. Worth confirming with tech lead that this is acceptable architecture.

---

### R-04: Desktop dual-stream STT

**Approach:**

For each of the two streams (local `getUserMedia` mic, and the remote track pulled off `pc.ontrack`):

```
MediaStreamTrack
  → new MediaStream([track])
  → audioContext.createMediaStreamSource(stream)   // MediaStreamAudioSourceNode
  → audioWorkletNode                               // custom PCMDownsampler worklet
  → (drain to DestinationNode only if you need playback — otherwise leave unconnected)
```

The worklet's `process(inputs, outputs)` receives `inputs[0][0]` as a `Float32Array` of 128 samples at `audioContext.sampleRate` (typically 48 kHz in Chrome on modern machines). Accumulate into a ring buffer, downsample to 16 kHz (linear interpolation is fine for STT), convert Float32 `[-1, 1]` → Int16 (`Math.max(-1, Math.min(1, s)) * 0x7FFF`), and `port.postMessage(int16Chunk)` back to the main thread every ~500 ms (8000 samples at 16 kHz).

Main thread then POSTs to `/infer/stt` — but seriously consider a **WebSocket** to `/infer/stt/ws` instead of a POST-per-chunk. Every streaming-STT reference implementation I found (whisper_streaming_web, pipecat's `FastAPIWebsocketTransport`, Amazon Transcribe streaming demos) uses WebSockets for exactly this reason: per-chunk HTTP POST has ~RTT overhead per chunk plus connection setup amortization that only works with HTTP/2 keep-alive, and you still pay CORS preflight on the first request. If you must stay on POST, use `fetch` with `keepalive: true` and send one request per chunk with an `X-Session-Id` header so the server can correlate.

**External references:**
- `MediaStreamAudioSourceNode` baseline-available since Sept 2017, works with RTCPeerConnection remote tracks per MDN: "This media could be from a microphone ... or from a remote peer on a WebRTC call (using the RTCPeerConnection's audio tracks)." ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/MediaStreamAudioSourceNode))
- Reference worklet structure: `PCMProcessor extends AudioWorkletProcessor`, `process()` reads `inputs[0][0]` Float32Array (128 samples per call), posts via `this.port.postMessage`. ([MDN — Using AudioWorklet](https://developer.mozilla.org/en-US/docs/Web/API/Web_Audio_API/Using_AudioWorklet), [AWS — stream multi-channel to Transcribe via Web Audio](https://aws.amazon.com/blogs/machine-learning/stream-multi-channel-audio-to-amazon-transcribe-using-the-web-audio-api/))
- Float32-to-PCM16 conversion recipe: multiply clamped Float32 by 0x7FFF, write as Int16. ([Medium — Streaming 16-bit PCM from browser](https://medium.com/developer-rants/streaming-audio-with-16-bit-mono-pcm-encoding-from-the-browser-and-how-to-mix-audio-while-we-are-f6a160409135))
- WebSocket-based FastAPI STT reference (pre-load model outside endpoint, `websocket.receive_bytes()`, send transcriptions back): ([whisper_streaming_web](https://github.com/ScienceIO/whisper_streaming_web), [demo_fastapi_websocket](https://github.com/Honghe/demo_fastapi_websocket), [Trinesis FastAPI Whisper guide](https://trinesis.com/blog/articles-1/real-time-audio-processing-with-fastapi-whisper-complete-guide-2024-70))
- MediaRecorder alternative (Opus/WebM, timeslice chunking): `new MediaRecorder(stream, {mimeType: 'audio/webm;codecs=opus'}); recorder.start(500); recorder.ondataavailable = e => upload(e.data);`. ([MDN — MediaRecorder](https://developer.mozilla.org/en-US/docs/Web/API/MediaRecorder), [webrtc samples #1153 — 10ms timeslice discussion](https://github.com/webrtc/samples/issues/1153))
- CORS: `from fastapi.middleware.cors import CORSMiddleware; app.add_middleware(CORSMiddleware, allow_origins=[desktop_origin], allow_credentials=True, allow_methods=["*"], allow_headers=["*"])`. Streaming responses work fine with CORS.

**Gotchas:**
- **Safari remote-track quirk:** historically Safari has had a bug where a `MediaStreamAudioSourceNode` built from a remote WebRTC track produces silence/glitchy output — the workaround is to also attach the stream to an `<audio>` element and let that element be the actual playback path, with the AudioContext only used for analysis (no connection to destination). ([WebKit #221334 — delayed/glitchy WebAudio](https://bugs.webkit.org/show_bug.cgi?id=221334), [simple-peer #672](https://github.com/feross/simple-peer/issues/672), [Babylon.js forum thread](https://forum.babylonjs.com/t/webrtc-remote-mediastream-audioenginev2-createsoundsourceasync-produces-no-sound-spatial/62521)) Assume this if the desktop is Safari; it may still affect Chromium-on-Mac in edge cases.
- **`AudioContext` gesture-gating:** `audioContext.resume()` must be called from a real user-input handler (button click), not later in an async chain. Place the "Start call" button as the activation point.
- **Sample rate:** `AudioContext` runs at 48 kHz (or whatever the OS device rate is); you must resample to 16 kHz in the worklet before sending, not on the server — sending 48 kHz triples your bandwidth.
- **Worklet loading:** `await audioContext.audioWorklet.addModule('/pcm-processor.js')` before `new AudioWorkletNode`. The worklet file must be served with correct MIME type; Next.js public dir works.
- **MediaRecorder vs AudioWorklet tradeoff:** MediaRecorder gives you Opus/WebM (good compression, ~6–8× smaller than raw PCM) but the server must decode, and chunk boundaries for WebM are not clean — each chunk after the first has no header, so you either buffer+reassemble or ensure every chunk is self-contained (requires `mimeType: 'audio/webm'` with particular flags and still has reliability issues cross-browser). AudioWorklet → raw PCM is bigger over the wire but much simpler server-side and deterministic. **Pick AudioWorklet.**
- **Insertable Streams / Encoded Transforms** (for low-level access to encoded audio frames before decoding) exists in Chrome but is **not in Safari as of 2025**. Don't rely on it. ([antmedia — WebRTC browser support 2026](https://antmedia.io/webrtc-browser-support/), [MDN — Using Encoded Transforms](https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Using_Encoded_Transforms))
- CORS preflight fires on every cross-origin POST with custom headers; cache with `Access-Control-Max-Age: 86400` or co-locate the client and `/infer/stt` on the same origin in dev.

**Open questions:**
- **Does the cloud `/infer/stt` take raw PCM or an encoded container?** VAH expert to specify. If raw PCM16 at 16 kHz mono, the worklet → WS approach above works unchanged. If it takes wav/webm, you need either a WAV-header wrapper per chunk or MediaRecorder.
- **Session continuity across chunks:** does Cactus server-side STT do streaming decode with rolling context, or is each chunk decoded independently? Affects whether ~500 ms chunks give sensible transcripts at all. Whisper needs at minimum ~1 s of audio + VAD-based chunking for coherent output; Cactus may differ.
- **WebSocket vs POST for `/infer/stt`:** PRD R-04 specifies POST. WebSocket is strongly preferred for streaming; worth raising with tech lead before implementation.

---

## Notes for tech lead

1. **The central cross-cutting decision is R-03 architecture.** Pick one of:
   - (a) Cloud-relayed peer transcript: each client transcribes own mic; peer-side transcript arrives via the call's event stream. Simplest, dodges every iOS remote-audio-capture issue, aligns with the event-sourced architecture already mandated by R-12. Small risk that `{speaker:"peer"}` events arrive slightly after the audio (network RTT + peer-side STT latency), but for a transcript pane this is fine.
   - (b) Native mixed-output tap (iOS only): `.voiceChat` mode + `AVAudioEngine installTap` on mixer node. More complex, requires owning `RTCAudioSession` activation, may collide with `react-native-audio-pcm-stream` for the mic.
   - (c) libwebrtc fork with `AudioTrackSinkInterface`: most "correct" but hackathon-hostile.
   
   **Strongly recommend (a).** It also means R-04 (desktop) becomes symmetric: desktop only transcribes its own mic via `/infer/stt`, receives peer transcript via the same event channel. The PRD can be read as mandating (b)/(c) but (a) satisfies the user-visible acceptance criterion (both speakers' utterances in the transcript pane within ~1s).

2. **If you go with (a), R-04 simplifies considerably:** single `MediaStreamAudioSourceNode` off `localStream`, one AudioWorklet, one WebSocket to `/infer/stt/ws`. No remote-track capture logic at all. Reference implementations abound.

3. **If you go with (b) or (c), budget 1–2 days for the `RTCAudioSession` / `AVAudioEngine` integration spike** before committing the rest of CP2. The failure mode (silent call or no-tap-fires) is binary, not a degradation you can ship around.

4. **Prefer WebSocket over POST for `/infer/stt`.** R-04's "POST" wording is likely a loose spec — the reference implementations in this space (whisper_streaming_web, pipecat, Amazon Transcribe) are all WS-based for good reasons: no preflight per chunk, half-duplex streaming of partial transcripts back, session continuity. Flag this with VAH.

5. **Audio session plumbing is shared infrastructure.** Whoever owns R-01 (WebRTC) needs to also own the `RTCAudioSession.useManualAudio = true` setup, CallKit `didActivateAudioSession` wiring, and `InCallManager.start({media:'audio'})` ordering. If R-03 goes with path (b), R-03 owner and R-01 owner will collide here unless explicitly coordinated.

6. **No open-source "transcribe a WebRTC call" reference for RN iOS found.** All examples either transcribe the mic only, are Android-specific, or are desktop browser. This is a novel integration; plan for it not being copy-paste.

7. **Recommended libraries on RN side (regardless of path):** `whisper.rn`'s `RealtimeTranscriber` + `AudioStreamInterface` is the cleanest streaming-STT abstraction found, and explicitly designed for custom audio sources. Even if the project uses Cactus instead of whisper.cpp, the `AudioStreamInterface` pattern (implement your own adapter that calls `onData(pcmBuffer)`) is the right shape to aim for in Cactus's STT wrapper.
