# Review: parallelism + critical path

## Draft A (maximum parallelism) — evaluation

**Real vs. claimed parallelism:** The headline claim — "WS-01 through WS-16 can all start the moment WS-00 lands" — is mostly real, but materially overstated. WS-00 ships concrete Pydantic+Zod twins plus a `staging_id` helper and fixture JSON; that is a genuine day-0.5 unblock. However, four of the 17 workstreams cannot actually execute for days past WS-00:
- WS-09 (dispatcher) explicitly depends on WS-10/11/12 via `ToolExecutor` (injected), and renders state from WS-01's `/events/ws`. It can stub these, but real integration waits for all four.
- WS-13 lists three upstream metadata producers (WS-10, WS-11, WS-12) — it's a merge point, not an independent lane.
- WS-08 commit-review's "needs WS-06 runtime" is load-bearing: the second Gemma co-resides in the *same Cactus runtime instance* that WS-06 initializes. This is not a pure interface dep; it's shared-process coupling.
- WS-05 topic projection and WS-07 inference proxy both need `SubjectBus`/`EventLog`, available day 0.5 via stub. The stub works; the real dep is real.

Net: parallel surface is genuine at ~10–12 lanes day 1, degrading to ~6 true lanes by day 3 as the cross-links activate. The draft's self-characterization ("17 workstreams go parallel") is marketing; the Gantt reality is "wide at the trunk, fans in sharply at CP2 integration."

**Spot checks (3 workstream pairs):**
1. **WS-02 (signaling) ↔ WS-05 (topic projection)** — claimed independent post-WS-00+WS-01. Verified independent: signaling writes `call_started`/`call_ended`; topic projection subscribes to `utterance` kinds. Zero ordering constraint beyond shared event log (which is mocked). *Clean.*
2. **WS-06 (iOS STT + tick) ↔ WS-08 (commit-review)** — claimed WS-08 "depends on WS-06 (tool shape)" only. **Hidden coupling.** WS-08 loads a second Gemma in the same Cactus runtime as WS-06's FunctionGemma — not a contract surface, a shared RN process. The day-1 co-residency benchmark *is* the blocker; if it OOMs, WS-06's model loading path must change, forcing a WS-08↔WS-06 redesign. This is not captured in the "Depends on" column.
3. **WS-11 (cloud direct tools) ↔ WS-12 (cloud LLM-reasoning)** — claimed parallel; both register on `POST /tools/{tool_name}/invoke`. Hidden serialization: the draft resolves it by saying "WS-11 owns the router, WS-12 registers a handler" — that *is* an ordering constraint. WS-12 cannot acceptance-test its endpoint until WS-11's router is mergeable. Not fatal (a stub router is trivial), but the parallelism costs an extra contract.

**Critical path:** Draft A's claim is "WS-00 (0.5d) → WS-01 (1d) → WS-02 (1d) → WS-03 (2d) → WS-14/15 (1d) = ~5.5 days to CP1". The WS-01→WS-02 link is not actually serial if WS-02 uses the day-0.5 `InMemoryEventLog` stub (as the draft itself notes). Effective CP1 chain: WS-00 (0.5d) → WS-02 stub (1d, parallel to WS-01 real) → WS-03 (2d) → WS-14/15 (1d) = ~4.5 days. The real gating link is WS-03 iOS Expo-dev-client + `react-native-webrtc` install, which the draft correctly flags. CP2 chain: WS-00 → WS-06 → WS-09 → WS-14 render. Believable at ~5 post-CP1 days given the WS-06 prompt-engineering risk. CP3 chain: WS-00 → WS-06 → WS-09 → WS-08. Believable at ~2 post-CP2 days.

**Mock contract score: 5/5.** WS-00's envelope is fully typed with Pydantic class body. WS-01 ships an `EventLogProtocol` stub usable day 0.5. WS-02 publishes `SignalingMsg` union for WS-03. WS-06 ships `staging.fixtures.ts` with salmon-keyed canned outputs. WS-09 ships `createMockDispatcher(initialState)` test-util. WS-11 ships a stub `{mocked: true}` handler day 1. Every mock is a specific artifact at a specific path with example JSON. Highest specificity of the three drafts.

**Hidden serialization:** Three to flag.
1. **WS-06 itself** has an internal sequence: load FunctionGemma → wire STT → wire agent tick → FunctionGemma prompt-tune → salmon fixture pass. That's 4 serial sub-steps. The draft bundles R-24 + R-05 into one workstream explicitly; fine, but the "WS-06 can start day 0.5" framing hides a 3–4 day serial chain inside a single owner.
2. **WS-11** bundles OAuth plumbing + three Google-API tools. OAuth must land first (day-0 test-users consented), then the three tool handlers serialize on a single owner's Google credential setup.
3. **WS-13** is a merge point disguised as a workstream — it cannot produce `GET /users/:id/tools` until WS-10, WS-11, WS-12 have all registered their metadata. Draft mitigates with a day-1 stub, but the *real* deliverable is gated.

---

## Draft B (tight cohesion) — evaluation

**Real vs. claimed parallelism:** Draft B is honest about its tradeoff: 4 lanes + WS-00. The parallelism is genuine but narrow. WS-01 is intentionally a monster (signaling, event store, topic projection, inference proxies, dashboard REST, tool handlers, OAuth) — 9 R-IDs under one owner. WS-03 is also a monster (dispatcher, iOS + desktop clients, WebRTC, all client screens, on-device tools) — 8 R-IDs. With a 3–4 person team these are *two-people workstreams*; at that scale the cohesion argument holds. With a 6–8 person team the monsters become hard bottlenecks.

**Spot checks (3 workstream pairs):**
1. **WS-02 (iOS brain) ↔ WS-03 (client runtime)** — claimed decoupled via two TS function exports (`produceStagedCalls`, `reviewStaged`). Hidden coupling: both live inside `apps/mobile/`, consume the same Cactus runtime, share navigation and store. Swappable-at-boundary in theory; in practice one owner touching `apps/mobile/src/lib/` and one touching `apps/mobile/app/` will collide on the RN lifecycle (where does Cactus init? who owns the error surface when dual-Gemma OOMs?). The draft even flags this under "Things I couldn't decide." *Genuinely parallel only if the monorepo structure is respected religiously.*
2. **WS-01 (cloud) ↔ WS-04 (dashboard UI)** — claimed WS-04 is a leaf consumer. Mostly true: WS-04 reads REST + event log, emits nothing. The OAuth flow split (WS-01 owns server routes, WS-04 owns the button) is a real handoff the draft flags. Acceptable.
3. **WS-01 (cloud) ↔ WS-03 (client runtime)** — claimed parallel with WS-03 developing against fixtures. **Hidden serialization surface the draft understates:** WS-03 needs `/signaling`, `/events/ws`, `/events/{call_id}` POST, `/infer/stt/ws`, `/tools/.../invoke`, `/users/...` — six server surfaces. The fixture + `--replay` flag mitigates, but WS-01 is the sole provider of *all* of them. If WS-01 slips, WS-03's CP2/CP3 slices block. This is the draft's deliberate design, but the "WS-01 runs in parallel with WS-03" framing undersells how much of WS-03 transitively depends on WS-01.

**Critical path:** Draft B's CP1 chain is "WS-00 → WS-01 (signaling + REST contacts + /health) → WS-03 (WebRTC + iOS shell + desktop shell)." Three links. Plausible at 3–4 days. CP2: WS-01 (topic + infer + event-stream WS) AND WS-02 (STT + staging) parallel → WS-03 renders. The four-way merge at CP2 is real. CP3: five-way merge. **Believable, but longer than Draft C's claim**: the CP2 merge risk is highest here because four heterogeneous surfaces must converge on one WS-03 owner who has to integrate them all. If WS-01's `/infer/stt/ws` and WS-02's `produceStagedCalls` land the same day, WS-03's owner is bottlenecked on single-threaded integration.

**Mock contract score: 4/5.** WS-00's schemas are fully specified. WS-02 publishes both `produceStagedCalls` and `reviewStaged` type signatures and a fixture file. WS-01 ships `server/fixtures/call_detail.json` + `tool_result_sheets.json` as concrete JSON. WS-03 publishes `EventSink` + `InMemoryEventSink`. The deduction: the contracts are less granular than Draft A's — there's no per-endpoint mock for WS-01's six-surface output, just "run fixtures via `--replay`." That works but front-loads more per-dependent guessing than Draft A's per-endpoint stubs.

**Hidden serialization:** The big one.
1. **WS-01 internally has a 4-deep serial chain:** signaling → event store → topic projection → inference proxies → tool handlers. The draft explicitly says "WS-01's owner ladders through CP1→CP3." That's a 7+ day internal chain sold as "one workstream." If the WS-01 owner hits a blocker on any step, everything downstream fans out.
2. **WS-03 internally** has: Expo-dev-client install → WebRTC wire on iOS → WebRTC wire on desktop → dispatcher → transcript UI → staged panel UI → commit render → local tool exec. 6+ serial steps for one owner.
3. **WS-01's OAuth pre-consent** is buried as a day-1 sub-item; Draft C makes this explicit (and critical-path), Draft B leaves it in the monster lane.

---

## Draft C (shortest CP1) — evaluation

**Real vs. claimed parallelism:** Draft C's 9 workstreams sit between A and B. The core compression moves — splitting cloud server in half (WS-02 event store + REST vs. WS-04 topic + infer proxies), splitting R-17 by CP (WS-03 CP1 slice vs. WS-06 CP2/3 slice), splitting MAD work from VAH work — are legitimate and buy real parallelism. The claim that WS-01 (call transport) and WS-02 (event log) run parallel days 1–2 is accurate given the `EventLogStub` that WS-01 mocks against. The claim that WS-05 (STT/agent/critic) can start day 1 in parallel with WS-01/WS-02/WS-04 is *mostly* accurate but has a real constraint: WS-05 needs `/infer/llm` from WS-04 for desktop parity, which the draft handles by saying WS-05 "depends on WS-04" — conceded, not hidden.

**Spot checks (3 workstream pairs):**
1. **WS-01 (call transport) ↔ WS-02 (event store + REST)** — claimed parallel days 1–2 via `EventLogStub`. Verified parallel: WS-01's signaling emits `call_started`/`call_ended` through an injected append interface. Stub is trivial. *Clean.*
2. **WS-04 (topic + infer) ↔ WS-05 (STT + agent + critic)** — claimed WS-05 depends on WS-04 for `/infer/llm`. But WS-05 also has an asymmetric emission: iOS self-mic appends via REST (WS-02 owned), desktop appends happen server-side inside `/infer/stt/ws` finalization (WS-04 owned). So WS-05's full scope requires both WS-02 AND WS-04 endpoints live. Draft C acknowledges this asymmetry as "compression move 3." *Constraint is real and named.*
3. **WS-03 (client shells CP1 slice) ↔ WS-06 (dispatcher + in-call UI CP2/3)** — claimed WS-06 starts "after WS-03 shell is live" day 3. But WS-06 owns R-17's CP2/3 regions which mount inside the in-call route WS-03 created. Both workstreams edit `apps/mobile/app/call/[callId].tsx` and its zustand store. The draft's mitigation is "WS-03 exports a `useCallStore` placeholder with `utterances: []` that WS-06 populates." Clean in theory. **Hidden risk:** the owner swap mid-file is a merge-conflict magnet. Not a blocker, but a real friction point.

**Critical path:** Draft C's claim: CP1 day 3, CP2 day 6, CP3 day 8. The CP1 chain (WS-00 0.5d → WS-01 signaling 1d → WS-01 WebRTC 1d → WS-03 shell 1d) = ~3 days is tight but believable *only if* WS-01 ships the signaling relay and WebRTC glue in 2 days on one owner; the draft assumes "full-stack w/ WebRTC + FastAPI WebSocket experience." That's a strong skill requirement. If the owner is weaker on either side, this slips. CP2 at day 6 leans on the salmon fixture compression (WS-05 ships the fixture, WS-06 develops against it before STT is real). Believable. CP3 at day 8 requires OAuth pre-consent to have run day 1 in the background inside WS-07 — explicit in the draft. Overall: **this is the shortest credible CP1 of the three, by about 0.5–1 day vs. Draft A**, primarily because WS-01's scope is narrow (signaling+WebRTC only, no event store, no inference) and it runs parallel with WS-02/WS-04/WS-05 from day 1.

**Mock contract score: 4/5.** WS-00 is fully specified with code blocks. WS-01 publishes `connectSignaling` TS helper and ICE frame examples. WS-02 publishes `GET /calls/:id` response JSON. WS-04 publishes `/infer/llm` request/response shapes and topic event payload. WS-05 publishes `tool.event.staged` payload. WS-06 publishes `DispatcherState` interface. WS-07 publishes tool result JSON. The deduction: contracts are a hair less granular than Draft A — e.g. WS-07's `GET /users/:id/tools` shape is a JSON example but the TS type isn't explicitly exported in the workstream, and the `POST /events/{call_id}` semantics are described but the client-side helper isn't typed. Close to A's specificity, slightly less complete.

**Hidden serialization:** Two.
1. **WS-05 is a 5-step serial chain:** R-24 self-mic STT → R-04/R-25 desktop STT client → R-05 agent tick → R-08 commit logic → R-26 second Gemma load. Draft C lists days 2–5 for R-24/R-04/R-05 and days 5–7 for R-08/R-26 — so in practice WS-05 is two workstreams in a trench coat, with the critic work serialized behind the staging work. Draft acknowledges this in the Gantt but doesn't split.
2. **WS-07 is a 3-way merge inside one owner:** OAuth plumbing + 3 direct Google tools + 1 iriai-compose LLM-reasoning tool + tool catalog + `UserToolConfig` REST. The draft lists days 1–6 for WS-07, which is essentially "all of Phase 3 on one owner." The OAuth day-1 kickoff is a nice compression, but the owner is carrying ~5 sub-deliverables serially.

---

## Ranked recommendation

1. **(best) Draft C — shortest CP to CP1, pragmatic splits where they matter.** C's CP1 compression is the most defensible: splitting WS-01 (call transport) from WS-02 (event store) lets two owners run in parallel days 1–2 instead of serialized behind one monster server workstream (Draft B's weakness). Splitting R-17 across WS-03 (CP1 shell) and WS-06 (CP2/3 in-call) is awkward but buys the claimed day of CP1 savings. The critical path for CP2/CP3 is believable given the named compressions (salmon fixture, server-side utterance finalization, day-1 OAuth pre-consent). The decomposition is honest about its asymmetric boundaries (iOS appends via REST; desktop appends via WS finalization) and explicitly names them as tradeoffs.

2. **(second) Draft A — maximum parallelism, best mock contracts.** A's 17-lane decomposition has the highest *theoretical* CP1 throughput and — importantly — the most specific mock contracts (score 5/5). If the team is 6–8 implementers and day-1 coordination discipline is high, A is plausibly faster than C. It ranks second because (a) the "17 lanes parallel day 1" framing overstates the real parallelism (fans-in by day 3 to ~6 real lanes), (b) splitting R-11 across WS-13 creates a 3-producer merge point that the draft itself flags as risky, and (c) the WS-08↔WS-06 shared-Cactus-runtime coupling is hidden behind a "tool shape" dep.

3. **(third) Draft B — tight cohesion, long internal chains.** B is a solid decomposition for a 3–4 person team. At that scale, the monster workstreams are manageable because each is genuinely one owner's domain. The problem at hackathon scale: WS-01's 7-day internal serial chain (signaling → event store → topic → infer → tools → OAuth) and WS-03's 6-step client chain each become single-point-of-failure critical paths *inside* a single workstream. The 4-way CP2 merge point is the highest-risk integration day of the three drafts. Ranks third because the parallelism surface is narrow and the critical path runs through two monster lanes.

## Hybrid suggestion

**Use Draft C as the spine. Lift three things:**

1. **Lift WS-00 from Draft A** (or either A or C — they are essentially identical at the schema level, but A's WS-00 includes the REST request/response Zod/Pydantic twins for WS-04 endpoints and a concrete `ToolStagedPayload` fixture file). C's WS-00 covers R-27 and day-0 prereqs; A's adds more dependent-facing fixture breadth. Merge both specs.

2. **Lift Draft A's WS-10 and WS-11/WS-12 split into C's WS-07.** C bundles all tool execution (local + cloud direct + cloud LLM-reasoning + OAuth + catalog) into one WS-07 owner. That's a 5-deliverable serial chain. Splitting per A's approach — WS-10 (local tools), WS-11 (cloud direct + OAuth), WS-12 (LLM-reasoning), WS-13 (catalog) — adds parallelism on the exact workstream Draft C made too wide. The cost (an extra router-ownership handoff between WS-11 and WS-12) is small.

3. **Lift Draft A's WS-05 topic projection as a standalone lane.** Draft C merges topic projection (R-07) with inference proxies (R-13) in WS-04; Draft A carves topic projection into WS-05 because it's the single most demo-risky server-side component (sensitivity tuning). Pulling this out of the combined WS-04 lets one owner focus on the presenter-override backstop and sensitivity knob — which are demo-day risks — while a different owner hardens the `/infer/*` proxies. WS-04 shrinks to just inference proxies.

**Why C as spine:** C gets CP1 right (narrow WS-01, parallel WS-02, shared skeleton in WS-03). C's asymmetric utterance-emission decision (iOS REST, desktop server-side) is the right call and is explicitly named. C's day-1 OAuth pre-consent is the right critical-path move.

**Why lift from A:** A's tool-layer split and topic-projection isolation are genuine parallelism wins that C forgoes. A's mock contract specificity (per-endpoint, per-module, per-fixture) should be the standard for every lifted workstream in the hybrid.

**Skip Draft B:** Its cohesion argument is correct at 3–4 headcount but wrong at hackathon scale. The monster WS-01 lane is where critical-path risk concentrates, and splitting it (as both A and C do) is the right move.

**Resulting shape (~10 workstreams):** WS-00 (schemas, from A/C merge) + WS-01 (call transport, from C) + WS-02 (event store + dashboard REST, from C) + WS-03 (client shells CP1, from C) + WS-04 (inference proxies only, narrowed C) + WS-05 (topic projection standalone, from A) + WS-06 (STT + agent + critic, from C's WS-05) + WS-07 (dispatcher + in-call CP2/3, from C's WS-06) + WS-08 (local tools, from A's WS-10) + WS-09 (cloud direct tools + OAuth, from A's WS-11) + WS-10 (cloud LLM-reasoning + iriai runtime, from A's WS-12) + WS-11 (tool catalog + per-user config, from A's WS-13) + WS-12 (dashboard UI, from C's WS-08). Net ~12 lanes — shorter CP than B, tighter cohesion than A's 17.
