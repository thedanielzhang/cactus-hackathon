# Test plan — Workstream WS-15 Desktop parity client

## Workstream summary

WS-15 delivers R-18: a Next.js 15 App Router browser client that mirrors the iOS app's three screens (`/contacts`, `/tools`, `/call/[id]`) so desktop↔desktop and desktop↔iOS demos work end-to-end at CP1/CP2/CP3. WS-15 is a pure consumer in the DAG — it produces no public output. It imports:

- `@cactus/api-types` (WS-00) for event/REST Zod schemas.
- `@cactus/rtc` (WS-03) for `createPeer({callId, role, signalingUrl})`.
- `@cactus/dispatcher` (WS-09) for `Dispatcher`, `useDispatcherState(callId)`, `ToolExecutor`, `LocalStore`, and `DispatcherState`.
- `@cactus/desktop-tools` (WS-10) for the `idb-keyval`-backed `LocalStore` + local tool registry.
- WS-04 REST (`GET /users/:id/contacts`), WS-07 inference (`/infer/stt/ws`, `/infer/llm`), WS-13 catalog (`GET /users/:id/tools`).

WS-15-local code is: the three Next routes + their React components, the AudioWorklet PCM chunker, the WebSocket client for `/infer/stt/ws`, the `fetch`-based client for `/infer/llm`, `idb-keyval` persistence glue for local tools, and the transcript + staged/committed/discarded panels that read from `DispatcherState`. Everything under test in WS-15 is browser-side JS/TS; the server side is stubbed.

Per-CP acceptance (from `workstreams.md` WS-15):

- **CP1:** Two Chrome tabs at `localhost:3000/call/test` reach `iceConnectionState === "connected"` via stub signaling + public STUN; clean bidirectional audio over the peer connection for 30s; hang-up tears both sides down.
- **CP2:** Against WS-07 inference-proxy stub + WS-01 fixture-replay event stream + mock dispatcher, transcript + staged panels populate correctly from the salmon fixture; DevTools WebSocket frames show partial-transcript `pending` tail updates from `/infer/stt/ws`.
- **CP3:** Against stub tool invoker (`POST /tools/{name}/invoke` returning canned `ToolResultPayload`), staged cards light up with results; `update_local_todo` via `idb-keyval` persists across tab reload.

Two non-negotiables anchor every test below:

1. **Autonomous-only.** No assertion listens to audio output. The salmon script reaches the app as a WAV fixture fed through `--use-file-for-fake-audio-capture`, piped into the AudioWorklet PCM chunker. Assertions on audio are PCM-byte-hashes of the chunker output, WebSocket frame payload byte comparisons, or DOM queries on rendered confirmed-transcript strings.
2. **Regression sensitivity.** When WS-09 changes `useDispatcherState` or `DispatcherState`, WS-15 must fail. When WS-07 changes `/infer/stt/ws` frame shape, WS-15's STT client must fail. When WS-03 changes `createPeer`'s return signature, WS-15 must fail.

Test-runner stack: vitest + React Testing Library + msw for unit/contract; Playwright (Chromium only) for integration/acceptance; `@pact-foundation/pact` or hand-rolled Zod round-trip for the two WebSocket contracts.

---

## Unit tests

Scope: single component or single pure-function module, rendered under vitest + jsdom (for React pieces) or pure vitest (for the PCM chunker logic). No network, no cross-module integration. Every React test mounts with a `createMockDispatcher(initialState)` from `@cactus/dispatcher/test-utils` — these tests never touch the real dispatcher.

### U-1: `/contacts` page renders and wires navigation

**File:** `apps/desktop/src/app/contacts/__tests__/page.test.tsx`

- Mount `<ContactsPage params={{userId: "alice"}} />` with msw handlers for `GET /users/alice/contacts` returning `[{id:"c1", peer_id:"bob", display_name:"Bob"}, {id:"c2", peer_id:"carol", display_name:"Carol"}]`.
- Assert the page renders two `<li>` rows with `data-testid="contact-row"`, each showing its `display_name`.
- Assert clicking "Bob" row dispatches a navigation to `/call/<generatedCallId>` (spy on `next/navigation`'s `useRouter().push`).
- Assert add-contact dialog opens via "Add contact" button, `POST /users/alice/contacts` is fired with the typed form payload, and the new row appears optimistically.
- Loading-state snapshot: returns a `<Skeleton>` while the query is pending.
- Error-state snapshot: shows an error card when msw returns 500.

### U-2: `/tools` page renders from `GET /users/:id/tools`

**File:** `apps/desktop/src/app/tools/__tests__/page.test.tsx`

- msw stubs `GET /users/alice/tools` with a 6-tool catalog fixture (mixed `kind: "local" | "cloud"`, each with `enabled: true|false`).
- Assert each tool renders with name, kind-badge (`local` vs `cloud`), description, and an "enabled: yes/no" indicator.
- Assert disabled tools render with a greyed-out style (`data-enabled="false"`).
- Assert the page is read-only (no `<button>` labeled "Save", no `<Switch>` — toggling happens in the dashboard per R-11).

### U-3: `/call/[id]` page skeleton regions

**File:** `apps/desktop/src/app/call/[id]/__tests__/page.test.tsx`

- Mount `<CallPage params={{id: "test"}} />` with `createMockDispatcher({utterances: [], staged: [], committed: [], discarded: [], topic: null})` injected via React Context provider `<DispatcherProvider dispatcher={mock}>`.
- Stub `createPeerMock` from `@cactus/rtc/test-utils` returning a fake `pc` in `iceConnectionState: "new"` and a silent-tone `MediaStream`.
- Assert three regions render with their `data-testid`: `call-header`, `transcript-pane`, `tool-panel`.
- Assert header shows "Calling..." while `iceConnectionState !== "connected"` and flips to the peer name + timer when the mock peer transitions to `connected`.
- Assert hang-up button click invokes the mock's `hangup()` and `next/navigation` pushes back to `/contacts`.

### U-4: AudioWorkletNode PCM chunker — Float32 48k → Int16 16k @ 500ms

**File:** `apps/desktop/src/lib/audio/__tests__/pcm-chunker.test.ts`

This is the tightest unit test in WS-15 — the AudioWorklet's `process()` function, extracted into a pure TS function `chunkPcm(inputFloat32: Float32Array, state: ChunkerState): {emit: Int16Array | null, nextState: ChunkerState}`. The worklet wrapper is tested via integration; the core downsample+convert+chunk logic is pure and unit-tested.

- **Downsample correctness.** Feed a 48000 Hz Float32 sine-wave of 24000 samples (0.5s @ 48k) through the chunker. Expect exactly one emitted Int16Array of length 8000 (0.5s @ 16k). Assert the output's FFT peak bin is within ±1 bin of the input's (i.e. downsample preserves frequency). Tolerance: linear interpolation is fine per the research doc.
- **Float32→Int16 conversion boundaries.** Feed `[-1.0, -0.5, 0.0, 0.5, 1.0]` repeated to fill a chunk. Expect Int16 values `[-32767, -16384, 0, 16383, 32767]` (clamp-aware). Feed `[-1.5, 1.5]` (out of range); expect clamped `[-32767, 32767]`.
- **Chunking at exactly 8000 samples.** Feed 7999 samples; expect `emit: null`. Feed one more; expect `emit.length === 8000`. Residual state must reset to empty.
- **PCM byte-hash determinism.** Given a seeded input buffer (fill with `Math.sin(2*PI*440*i/48000)`), the SHA-256 of the emitted Int16 bytes must match a committed golden hash in `pcm-chunker.test.ts`. Regenerating the golden requires a code change — catches accidental drift.
- **Backpressure semantics.** Feed 3 × 8000 samples in one call; expect three separate emissions via the `state.pendingEmit[]` queue. No sample loss; `inputFloat32.length * 16000 / 48000 === sum(emit.length)`.

### U-5: Transcript rendering from DispatcherState

**File:** `apps/desktop/src/components/transcript-pane/__tests__/transcript-pane.test.tsx`

- Mount `<TranscriptPane dispatcher={createMockDispatcher(state)} />`.
- **Empty state:** `state.utterances = []`; assert "(waiting for speech)" placeholder.
- **Speaker labels + side alignment:** `state.utterances = [{speaker:"self", text:"Hi Bob", confirmed:true, ts_started:..., ts_ended:...}, {speaker:"peer", text:"Hi Alice", confirmed:true,...}]`. Assert self-utterance has `data-align="right"`, peer has `data-align="left"`.
- **Pending utterances suppressed from the finalized stream but rendered with a "typing" style.** `confirmed:false` utterances render with `data-confirmed="false"` class `opacity-50`.
- **Sort order.** Utterances sort by `(ts_started, seq)` — reverse the fixture array and assert rendered DOM is still in monotonic `ts_started` order.
- **Scroll sticks to bottom on append.** Render with 5 utterances, append a 6th via `mock.pushUtterance(...)`, assert `scrollTop === scrollHeight - clientHeight` within 1px (simulating the `maintainVisibleContentPosition` shim — if the browser's native behaviour is relied on, assert the library call instead).
- **Regression hook (WS-09):** import `DispatcherState` from `@cactus/dispatcher`. A vitest TypeScript compile check (via `expectTypeOf<TranscriptPaneProps['dispatcher']['getState']>().returns.toEqualTypeOf<DispatcherState>()`) fails loudly if WS-09 renames or restructures `DispatcherState.utterances`.

### U-6: Tool panel rendering — staged, committed, discarded, result

**File:** `apps/desktop/src/components/tool-panel/__tests__/tool-panel.test.tsx`

- Mount `<ToolPanel dispatcher={createMockDispatcher(state)} />`.
- Feed state with one `ToolStagedPayload` (staging_id `abc123`), assert rendered card shows `tool`, `args` (JSON `<pre>`), `rationale`, and `data-state="staged"`.
- Transition state to `committed: [{staging_id:"abc123", tool, args}]`; assert the same staging_id card flips to `data-state="committed"`. No duplicate cards.
- Transition state to include `committed.[0].result: ToolResultPayload`; assert the summary field is rendered inline.
- Feed a `discarded: [{staging_id:"abc123", reason:"...contradiction"}]`; assert card flips to `data-state="discarded"`, shows reason.
- Correlation assertion: both staged and committed cards share the same `data-staging-id` attribute. This is the unit-test mirror of the CP3 dashboard correlation check from the plan.

---

## Contract tests

WS-15 is a **consumer** for five contracts: three WebSocket/HTTP wire contracts (`/infer/stt/ws`, `/infer/llm`, signaling), one TS-API contract (`createPeer`), and one TS-library contract (`DispatcherState` + `useDispatcherState`). Each test fails loudly when the upstream changes its shape.

### C-1: `/infer/stt/ws` WebSocket frame shapes

**File:** `apps/desktop/src/lib/stt/__tests__/stt-client.contract.test.ts`

Contract fixture: `packages/api-types/fixtures/stt-ws-frames.json` — owned by WS-00/WS-07 jointly.

- The fixture has labelled examples: `{open_request}`, `{pcm_frame}`, `{partial_response}`, `{finalized_response}`.
- Test A — **open frame is valid.** The first message our client sends is `{call_id, speaker, stream_id, sample_rate}`; Zod-parse against `InferSttOpenFrame` from `@cactus/api-types`. `.parse(openFrame)` must succeed; this keeps WS-15 in lockstep with WS-07.
- Test B — **PCM frames are Int16 binary.** Assert the WebSocket `send()` payloads our chunker emits are `ArrayBuffer` (not `Blob`, not JSON), with `byteLength === 16000` (8000 samples × 2 bytes). Frame exactly one of the known PCM golden hashes (from the fixture).
- Test C — **partial-response parse.** Take the fixture's `partial_response` (`{confirmed, pending, confidence}`) and run it through our WS-15 handler. Assert it calls `dispatcher.appendUtterance({confirmed: false, text: confirmed + pending, ...})`. Any shape change on the server side (rename `pending` → `draft`, drop `confidence`) fails Zod parse and the test.
- Test D — **finalization.** The fixture's `finalized_response` has a flag (call it `final: true`). Assert our handler calls `dispatcher.finalizeUtterance(stream_id, textFromConfirmed)`.
- **Regression hook (WS-07):** this test file imports Zod schemas from `@cactus/api-types/infer` (owned by WS-07 / WS-00). If WS-07 adds/renames a field, Zod `.strict()` mode fails loudly here.

### C-2: `/infer/llm` request/response

**File:** `apps/desktop/src/lib/agent/__tests__/llm-client.contract.test.ts`

- msw handler registered with `rest.post('/infer/llm', ...)` returning a fixture `CactusLMCompleteResult` from `packages/api-types/fixtures/llm-responses.json`.
- Build a request via the WS-15 agent client: `await llmClient.complete({messages, options, tools: [STAGE_CALLS_TOOL]})`.
- Zod-validate the outbound request body against `InferLlmRequest` (owned by WS-07/WS-00). Fails if WS-15 drifts.
- Zod-validate the inbound response against `CactusLMCompleteResult`. Fails if WS-07 drifts.
- Assert the returned `functionCalls` array is passed unmodified into the staging extractor; staging extractor returns `ToolStagedPayload[]` validated against `@cactus/api-types`.
- Fault injection: msw returns a 503 — assert the client throws a typed `InferError` with `code: "upstream_unavailable"`, not a generic `fetch` error.

### C-3: `createPeer` TS contract

**File:** `apps/desktop/src/lib/rtc/__tests__/peer.contract.test.ts`

Purely a TypeScript + runtime shape contract; no network.

- Import `createPeer` from `@cactus/rtc`.
- Type-level: `expectTypeOf(createPeer).parameter(0).toEqualTypeOf<{callId: string; role: "caller"|"callee"; signalingUrl: string}>()`. If WS-03 changes the opts shape (adds a required field, renames, narrows the literal union), this fails at `tsc --noEmit`.
- Type-level: `expectTypeOf<ReturnType<typeof createPeer>>().toEqualTypeOf<{pc: RTCPeerConnection; localStream: MediaStream; remoteStream$: Observable<MediaStream>; hangup(): void}>()`.
- Runtime: call `createPeer` with a stub signaling URL pointing to a local echo server, verify that `localStream` is a `MediaStream` with exactly one audio track, and that `hangup()` causes `pc.connectionState` to reach `"closed"`.

### C-4: `DispatcherState` + `useDispatcherState` hook contract

**File:** `apps/desktop/src/lib/dispatcher/__tests__/dispatcher.contract.test.tsx`

- Import `{useDispatcherState, DispatcherState, Dispatcher}` from `@cactus/dispatcher`.
- Type-level: `expectTypeOf<ReturnType<typeof useDispatcherState>>().toEqualTypeOf<DispatcherState>()`. If WS-09 renames `staged` to `stagedCalls`, fails at compile.
- Type-level: `expectTypeOf<DispatcherState>().toMatchTypeOf<{utterances: UtterancePayload[]; topic: TopicChangedPayload | null; staged: ToolStagedPayload[]; committed: Array<ToolCommittedPayload & {result?: ToolResultPayload}>; discarded: ToolDiscardedPayload[]}>()`.
- Runtime: construct a real `Dispatcher` (not the mock), feed it a scripted sequence of events from `@cactus/api-types/fixtures/events.json`, hook into `useDispatcherState` via RTL, assert final state matches a golden `DispatcherState` fixture.
- **Regression hook (WS-09):** changing the hook name, moving export paths, or altering state-field types trips this. Test is deliberately brittle.

### C-5: REST consumer contract — msw handlers match WS-04 schema

**File:** `apps/desktop/src/lib/api/__tests__/rest.contract.test.ts`

- WS-00/WS-04 own Zod schemas for REST responses in `@cactus/api-types/rest`.
- This test registers msw handlers for `GET /users`, `GET /users/:id/contacts`, `GET /users/:id/tools`, `GET /calls/:id`, each returning the canonical fixture from `@cactus/api-types/fixtures/rest-responses.json`.
- Round-trip: fixture → msw → fetch in our data layer → Zod `.parse()` succeeds. If WS-04 changes a response shape and updates the fixture, WS-15 code that assumed the old shape fails Zod parse and this test turns red.
- Error shapes: msw returns `{error: "..."}` with 400/404/500; assert our client surfaces a typed error (not a thrown string).

---

## Mock contract

**WS-15 is a leaf.** Per `workstreams.md` WS-15 "Outputs to other workstreams: None (leaf)", WS-15 ships no contract for any downstream consumer. No mock contract section is needed beyond the regression hooks declared in the contract-tests section above.

One concession for dashboard (WS-16) development: WS-15 does publish `apps/desktop/src/routes-manifest.ts` to document the three route paths (`/contacts`, `/tools`, `/call/[id]`) so WS-16 link-back URLs don't drift. This is documentation, not a wire contract; not tested.

---

## Integration tests

Layer between unit and acceptance: single Playwright (Chromium) instance, real Next.js dev server (`next dev`), but every out-of-process upstream is stubbed. The goal is to exercise the React + AudioWorklet + WebSocket + `idb-keyval` integration without any WS-02/WS-07/WS-11 server dependency.

Playwright launch config:
```
chromium.launch({ args: [
  "--use-fake-ui-for-media-stream",
  "--use-fake-device-for-media-stream",
  "--use-file-for-fake-audio-capture=tests/fixtures/salmon.wav",
  "--disable-rtc-smoothness-algorithm",  // deterministic framing
]})
```

Stub servers (all run in-process inside the Playwright fixture `beforeAll`):
- **Stub signaling WS** — a tiny `ws` server that echoes offers/answers between two Playwright pages keyed by `callId`. Produces `call_started` / `call_ended` on the event-log mock.
- **Stub `/infer/stt/ws`** — reads the salmon fixture's pre-computed partial/finalized frames from `packages/api-types/fixtures/stt-ws-frames.json` and replays them on a timer. Ignores client PCM frames except to assert they arrive (see I-2).
- **Stub `/infer/llm`** — responds with canned `CactusLMCompleteResult` fixtures mapped by last-utterance-text (lookup table: `"I need 15 pounds of salmon"` → `functionCalls: [{name:"check_local_inventory", args:{item:"salmon"}}]`).
- **Stub `POST /tools/{name}/invoke`** — returns canned `ToolResultPayload` keyed by tool name.
- **Stub `GET /calls/:id/events/ws`** — replays a `salmon.events.jsonl` fixture (provided by WS-06 per plan.md 0.6) frame-by-frame on a timer; this feeds the dispatcher.

### I-1: Route navigation and data loading

- Open `/contacts?userId=alice`; assert msw-stubbed contact list renders.
- Click "Bob" row; assert URL transitions to `/call/<uuid>` and the Call page mounts.
- Click hang-up; assert URL returns to `/contacts`.
- Open `/tools?userId=alice`; assert the 6-tool fixture list renders.

### I-2: AudioWorklet produces expected PCM frames to the STT WebSocket

- Launch one Playwright page at `/call/test?userId=alice`.
- Mic is the fake audio device populated from `salmon.wav` (48kHz, the salmon script pre-encoded as spoken-aloud audio — but we never assert on audio content, only on PCM bytes).
- Use `page.on('websocket', ws => ws.on('framesent', handler))` to capture every binary frame sent to `/infer/stt/ws`.
- Assert the first text frame is the open frame matching `InferSttOpenFrame` Zod.
- Assert subsequent binary frames are 16000 bytes each (500 ms @ 16kHz Int16).
- Compute SHA-256 of the first 10 PCM frame payloads; compare to golden hashes committed in `tests/fixtures/salmon.pcm-hashes.json`. This is the deterministic assertion — no "does it sound right"; it's a byte-for-byte check that the fake-audio-capture path + the WAV fixture + the worklet chunker produce identical output runs.

### I-3: Transcript pane populates from dispatcher events

- Launch one Playwright page at `/call/test?userId=alice`. Stub WS-01 event stream replaying salmon.events.jsonl (which contains peer utterances).
- Simultaneously, the stub STT WS sends back partial→finalized frames for the self side (derived from salmon.wav).
- Assert DOM query: `[data-testid="transcript-pane"] [data-speaker="self"]` — text content matches the expected confirmed self transcript (string equality; STT stub is deterministic).
- Assert `[data-speaker="peer"]` text content matches the peer side of the fixture.
- Assert ordering: within the pane, entries are monotonic by `data-ts-started` (read as attribute).

### I-4: Staged tool cards populate on `/infer/llm` responses

- With the salmon fixture streaming, after the self-utterance "I need 15 pounds of salmon" finalizes, the stub `/infer/llm` returns `functionCalls: [{name:"check_local_inventory", args:{item:"salmon"}}]`.
- Assert a staged card appears in `[data-testid="tool-panel"] [data-state="staged"]` with `data-tool="check_local_inventory"` and the args JSON rendered.

### I-5: Local tool `update_local_todo` persists across reload via idb-keyval

- Drive the dispatcher (via the event-stream stub) to emit a `tool_committed` for `update_local_todo({item:"buy salmon", status:"done"})` on the desktop page.
- Assert the tool card's `data-state === "committed"` and `[data-testid="tool-result-summary"]` shows the result.
- Call `await page.evaluate(() => (await import('idb-keyval')).get('todo'))`; assert the stored blob contains `{item:"buy salmon", status:"done"}`.
- `page.reload()`.
- Navigate back to the same state; assert the persisted todo is re-read (e.g. a "Recent local todos" debug panel shows the row).

### I-6: Two Playwright pages negotiate a peer connection via stub signaling

- Launch two Playwright browser contexts, each at `/call/test?userId=alice` and `/call/test?userId=bob`.
- Both connect to the stub signaling server keyed by `callId=test`.
- Wait until both pages report `iceConnectionState === "connected"` (expose as `window.__debugIceState` for the test, or query the DOM header).
- Assert the handshake messages flowing through the stub signaling match `SignalingMsg` Zod.
- Hang up on tab A; assert tab B's dispatcher sees `peer_left` and the call UI unmounts.

---

## Acceptance test

One Playwright test suite per checkpoint, mirroring `workstreams.md` WS-15 acceptance verbatim, autonomous-only.

All three CPs use the same Chromium fake-media flags from the Integration section. The key shift vs. Integration is that Acceptance tests exercise the **full WS-15 client** against the **WS-07 inference-proxy stub** + **WS-01 fixture-replay event log** + **WS-02 signaling stub** — i.e. the real seams between WS-15 and its declared upstreams, not per-component mocks.

### A-CP1: "It calls."

**File:** `tests/acceptance/ws15-cp1-calls.spec.ts`

Assertion strategy: WebSocket frame inspection on `/signaling/call_test` + DOM queries for UI state + programmatic read of `pc.iceConnectionState`.

1. Start the WS-02 stub signaling server (it echoes JSON relays between two peers keyed by `callId`, plus emits `call_started`/`call_ended` to the event-log stub).
2. Launch two Playwright browser contexts (isolated storage). Tab A navigates to `/call/test?userId=alice&role=caller`. Tab B navigates to `/call/test?userId=bob&role=callee`.
3. Both tabs' `getUserMedia` is served by `--use-file-for-fake-audio-capture` from `tests/fixtures/silent-30s.wav` (a tone generator, not real speech — CP1 doesn't touch STT).
4. Wait up to 10s for `window.__debug.peer.iceConnectionState === "connected"` on both tabs.
5. **Assertion 1 (handshake correctness):** Parse the captured signaling WS frames and confirm the sequence (offer, answer, ice*, ice*). Each frame Zod-parses as `SignalingMsg`.
6. **Assertion 2 (audio flow, without listening):** On tab A, read `pc.getStats()` and assert `outbound-rtp[kind=audio].packetsSent > 0` and `inbound-rtp[kind=audio].packetsReceived > 0` after 5 seconds. Same on tab B. No audio-quality measurement — just "packets went both ways". This is the autonomous analogue of "clean 30s audio".
7. **Assertion 3 (30s sustained):** Sleep 30s; re-check `packetsSent` increased monotonically on both sides; `iceConnectionState` still `connected`.
8. **Assertion 4 (hang-up tears down cleanly):** Click hang-up on tab A. Within 2s, tab A `pc.connectionState === "closed"`, tab B dispatches `peer_left`, both UIs route back to `/contacts`. Event-log stub records a `call_ended` envelope matching `CallEndedPayload`.

### A-CP2: "It understands."

**File:** `tests/acceptance/ws15-cp2-understands.spec.ts`

Assertion strategy: WebSocket-frame inspection on `/infer/stt/ws` + DOM query for confirmed-transcript strings + DOM query for staged-tool cards. Never listens to audio.

Setup adds to CP1:
- `--use-file-for-fake-audio-capture=tests/fixtures/salmon.wav` (the salmon script pre-recorded).
- WS-07 inference stub (`cloud_server/inference/stub.py` analogue) — returns partial/finalized STT frames keyed by the salmon timeline, and `/infer/llm` functionCalls keyed by last utterance.
- WS-01 event-stream stub replaying `salmon.events.jsonl` for peer utterances (tab A sees Bob's utterances, tab B sees Alice's).

1. Launch two tabs as in CP1, both navigate to `/call/test`. Wait for ICE connected.
2. Both tabs begin streaming PCM to `/infer/stt/ws` via the AudioWorklet.
3. **Assertion 1 (WS open frame):** First client message on `/infer/stt/ws` Zod-parses as `InferSttOpenFrame` with `{call_id:"test", speaker:"self", stream_id, sample_rate:16000}`.
4. **Assertion 2 (PCM frame cadence):** After 3 seconds of streaming, at least 5 binary frames have been sent, each 16000 bytes. SHA-256 of the first frame matches the golden in `salmon.pcm-hashes.json`.
5. **Assertion 3 (partial-transcript arrival):** DOM query `[data-testid="transcript-pane"] [data-speaker="self"][data-confirmed="false"]` shows the pending tail "I need 15 pounds of salmon..." within 2s of the utterance's audio position in the fixture. This confirms the pending-tail update UI is wired.
6. **Assertion 4 (finalized transcript):** After finalization, `[data-confirmed="true"][data-speaker="self"]` contains the exact string `"I need 15 pounds of salmon."` (case-sensitive string equality — STT stub is deterministic). The peer transcript from the event-stream replay also renders on tab B's pane as `[data-speaker="peer"]`.
7. **Assertion 5 (staged tool populates):** Within 2s of the salmon utterance finalizing, `[data-testid="tool-panel"] [data-state="staged"][data-tool="check_local_inventory"]` exists; its args JSON DOM text equals `{"item":"salmon"}`.
8. **Assertion 6 (topic label renders):** Event-stream replay contains a `topic_changed` envelope; `[data-testid="topic-label"]` text equals `"negotiating quantity"`.
9. **Assertion 7 (schema adherence):** A Playwright network-layer observer Zod-parses every inbound `/infer/stt/ws` frame and every inbound `/calls/test/events/ws` frame. Any parse failure fails the test — this catches WS-07 or WS-01 drift in a CP2 run.

### A-CP3: "It acts."

**File:** `tests/acceptance/ws15-cp3-acts.spec.ts`

Setup adds to CP2:
- Stub `POST /tools/{name}/invoke` returns canned `ToolResultPayload`.
- `idb-keyval` state cleared on each test run.

1. Same two-tab setup as CP2. Run the full salmon fixture end-to-end.
2. After the `topic_changed` to "closing", the event-stream stub emits `tool_committed` envelopes for `update_local_todo` and `log_purchase_to_sheet`.
3. **Assertion 1 (committed card renders with result):** `[data-testid="tool-panel"] [data-staging-id="<expected>"][data-state="committed"]` exists; `[data-testid="tool-result-summary"]` within the same card contains the canned summary text.
4. **Assertion 2 (staged→committed correlation):** the `data-staging-id` attribute on the committed card equals the `data-staging-id` of the earlier staged card (regex match on DOM; this is the "not just looking visually matched" requirement from the CP3 dry-run).
5. **Assertion 3 (`update_local_todo` persisted):** `await page.evaluate(() => (await import('idb-keyval')).get('todo'))` returns an object containing `{item:"buy salmon", status:"done"}`.
6. **Assertion 4 (persistence across reload):** `page.reload()`. Navigate back into the call detail (stub WS-01 still has the event log). Assert `[data-testid="tool-result-summary"]` re-renders the same result (served from cached event log + idb-keyval for local state).
7. **Assertion 5 (discarded flow):** Run the contradiction variant fixture (`salmon-tuna.events.jsonl`). Event-stream emits `tool_discarded` for the salmon staging_id, `tool_committed` for the tuna one. Assert the salmon card renders `data-state="discarded"` with reason text; the tuna card renders `data-state="committed"`.

---

## Regression hooks

The requirement line: WS-09 changes dispatcher → WS-15 breaks. WS-07 changes STT frames → WS-15 breaks. WS-03 changes createPeer → WS-15 breaks.

Concrete mechanisms:

| Upstream change | Which WS-15 test fails | How |
|---|---|---|
| WS-09 renames `DispatcherState.staged` → `stagedCalls` | C-4 (type-level `toMatchTypeOf`), U-5 (runtime state read), U-6 (same), A-CP2/A-CP3 (DOM tool panel) | `tsc --noEmit` fails at C-4's `expectTypeOf`; runtime fails at state destructure. |
| WS-09 removes `useDispatcherState` or moves its export | C-4, U-3 (call page mounts with provider), every RTL test that imports it | Compile fails; Next.js build fails. |
| WS-09 changes event semantics (e.g. a staged call no longer dedupes by `staging_id`) | U-6 (correlation test), A-CP3 assertion 2 | Multiple cards with same `staging_id` would break `data-staging-id` lookup; A-CP3 DOM regex mismatch. |
| WS-07 renames `/infer/stt/ws` frame field `pending` → `draft` | C-1 Test C (Zod parse), A-CP2 assertion 3 + 7 | Zod `.parse()` throws; partial-tail DOM never updates. |
| WS-07 changes sample_rate requirement from 16000 → 24000 | U-4 (golden hash), I-2 (PCM byte-length), A-CP2 assertion 2 | Chunker outputs wrong sample count; byte-length mismatch; golden SHA-256 fails. |
| WS-07 changes `/infer/llm` response to drop `functionCalls` | C-2 (Zod parse), A-CP2 assertion 5 | Parse throws; staged card never appears. |
| WS-03 changes `createPeer` opts to require `turnUrl` | C-3 (type-level), U-3, I-6, A-CP1 | `tsc --noEmit` fails; runtime call errors without required arg. |
| WS-03 changes `createPeer` return `remoteStream$` → `remoteStreams$` (Observable<readonly MediaStream[]>) | C-3, U-3 | Compile mismatch. |

Additional regression surfaces:

- **Fixture drift.** All contracts pin against fixtures in `packages/api-types/fixtures/` (owned by WS-00). A CI step `scripts/verify-fixtures-match-schemas.sh` runs Zod parse over every fixture on every WS-15 build; if WS-00 publishes a schema that invalidates a fixture, WS-15 CI fails.
- **Inline-literal ban.** WS-15 source is scanned by `scripts/no-inline-events.sh` (from the plan's R-27 guarantee). Any `kind: "utterance"` string literal outside imports from `@cactus/api-types` fails the build. This prevents WS-15 from shadow-forking the contract.
- **Stale-mock detection.** `tests/fixtures/stt-ws-frames.json` carries a header `{schema_version: "..."}`. CI asserts the version matches `@cactus/api-types`'s declared contract version. When WS-07 bumps contract version, the fixture must be regenerated or CI fails — WS-15 cannot silently keep using an old mock.

---

## Autonomy notes

The entire test suite is autonomous. No assertion anywhere depends on a human ear.

**Deterministic audio capture — the two-tabs acceptance technique.** Chromium's test flags cooperate to make WebRTC audio reproducible:

```
--use-fake-ui-for-media-stream           # auto-grant mic permission dialog
--use-fake-device-for-media-stream       # synthesize a fake mic device
--use-file-for-fake-audio-capture=<wav>  # make the fake device play this WAV
--disable-rtc-smoothness-algorithm       # stable frame timing
```

`salmon.wav` is checked into `tests/fixtures/` — a pre-synthesized (text-to-speech at build time, but that's a one-time generation step — the WAV itself is the canonical fixture) rendering of the salmon script. Every Playwright run replays identical PCM. Combined with a deterministic STT stub server (frame-replay from `stt-ws-frames.json` rather than running real inference), both transcript strings and staged-tool args are string-identical run-to-run.

**How to assert without "listening".**

1. **WebSocket frame inspection.** Playwright's `page.on('websocket', ws => ws.on('framesent'|'framereceived', ...))` exposes every frame. Binary frames → byte-length + SHA-256. Text frames → JSON + Zod parse. This is the authoritative check for "the right audio left the client" and "the expected transcript arrived from the server".
2. **PCM hashes.** The output of the AudioWorklet chunker is deterministic given the input WAV + the downsample algorithm. Golden SHA-256 of the first N PCM frames locks down the whole audio pipeline (`getUserMedia` → `MediaStreamAudioSourceNode` → `AudioWorkletNode` → `port.postMessage` → `ws.send`). If any stage drifts, the hash diverges.
3. **Confirmed-transcript string equality.** Because the stub STT server replays canned partial/finalized frames from a fixture (not real inference), the text rendered in `[data-confirmed="true"]` DOM nodes is exactly the strings in the fixture. `expect(page.locator('[data-speaker="self"][data-confirmed="true"]').first()).toHaveText("I need 15 pounds of salmon.")` is a stable assertion.
4. **`pc.getStats()` RTCOutboundRtpStreamStats.** "Audio is flowing" becomes `packetsSent > 0` and `packetsSent_t1 > packetsSent_t0`. No audio content is measured; only that the pipes moved bytes.

**LLM determinism.** `/infer/llm` is stubbed end-to-end in tests via a small FastAPI TestClient that maps last-utterance-text to canned `CactusLMCompleteResult` fixtures. Real FunctionGemma is never invoked in WS-15 tests — that's WS-06's problem. WS-15 only needs to prove it handles the spec'd response shape, which is the Zod + msw round-trip in C-2.

**Salmon fixture provenance.** `salmon.wav` and `salmon.events.jsonl` are owned by WS-06 (per plan.md 0.6 deliverable). WS-15 imports them read-only. If WS-06 regenerates the fixtures, WS-15 golden PCM hashes and expected-transcript strings must be regenerated; the regeneration script is committed at `scripts/regen-salmon-fixtures.sh` and is the single supported path for that change.

**Playwright-Chromium only.** The CP1/CP2/CP3 acceptance tests target Chromium only. Firefox and Safari compatibility is out of WS-15 scope (and out of the MVP per PRD §6). Safari-specific audio quirks called out in the research doc (MediaRecorder mime-type, `MediaStreamAudioSourceNode` silence bug) are acknowledged in code comments but not asserted.

**Run cadence.**
- Unit + contract: on every commit (`pnpm --filter apps/desktop test`).
- Integration: on every commit, gated behind `WS15_INTEGRATION=1` env flag to avoid sandboxed CI killing Playwright.
- Acceptance: on pre-merge + nightly; slower (~2 min/CP) but fully autonomous — no human review needed to interpret pass/fail.
