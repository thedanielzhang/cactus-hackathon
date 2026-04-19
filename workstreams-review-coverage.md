# Review: coverage + correctness

**Lens:** R-ID coverage, contract consistency with PRD, owner-profile fit, acceptance signals testable in isolation.

**Baseline:** PRD §5 R-IDs = R-01…R-27. R-03 is superseded and must remain uncovered. Every other R-ID should appear exactly once per draft.

## R-ID coverage matrix

| R-ID | Draft A (17 WS) | Draft B (5 WS) | Draft C (9 WS) | Status |
|---|---|---|---|---|
| R-01 | WS-03 | WS-03 | WS-01 | OK |
| R-02 | WS-02 | WS-01 | WS-01 | OK |
| R-03 | — (superseded) | — (superseded) | — (superseded) | OK (expected gap) |
| R-04 | WS-07 | WS-03 | WS-05 | OK |
| R-05 | WS-06 | WS-02 | WS-05 | OK |
| R-06 | WS-09 | WS-03 | WS-06 | OK |
| R-07 | WS-05 | WS-01 | WS-04 | OK |
| R-08 | WS-08 | WS-02 | WS-05 | OK |
| R-09 | WS-10 | WS-03 | WS-07 | OK |
| R-10 | WS-11 (direct) + WS-12 (LLM) | WS-01 (server) + WS-03 (client-side invoke) | WS-07 | OK (A splits intentionally; B splits by surface) |
| R-11 | WS-13 | WS-01 + WS-03 + WS-04 (split by surface, flagged by author) | WS-07 | OK (B splits across three WS — flagged as an intentional bent rule) |
| R-12 | WS-01 | WS-01 | WS-02 | OK |
| R-13 | WS-07 | WS-01 | WS-04 | OK |
| R-14 | WS-04 | WS-01 | WS-02 (minus UserToolConfig) + WS-07 (UserToolConfig) | OK in A/B; **split in C** (flagged by author; R-ID "shared") |
| R-15 | WS-14 | WS-03 | WS-03 | OK |
| R-16 | WS-14 | WS-03 | WS-06 (author flags WS-03 alternative) | OK |
| R-17 | WS-14 | WS-03 | **WS-03 (CP1 header) + WS-06 (CP2/CP3 transcript/panel)** | OK in A/B; **split in C** (flagged by author) |
| R-18 | WS-15 | WS-03 | **WS-03 (CP1 shell) + implicit continuation** | OK in A/B; C only names CP1 slice under WS-03, CP2/CP3 desktop work implicitly sits in WS-05 (browser PCM pump) + WS-06 (in-call UI). See C defects below. |
| R-19 | WS-16 | WS-04 | WS-08 | OK |
| R-20 | WS-16 | WS-04 | WS-08 | OK |
| R-21 | WS-16 | WS-04 | WS-08 | OK |
| R-22 | WS-12 | WS-01 | WS-07 | OK |
| R-23 | WS-01 | WS-01 | WS-02 | OK |
| R-24 | WS-06 | WS-02 | WS-05 | OK |
| R-25 | WS-07 | WS-01 | WS-05 (client) + WS-04 (server) | OK in A/B; **split in C** (flagged by author) |
| R-26 | WS-08 | WS-02 | WS-05 | OK |
| R-27 | WS-00 | WS-00 | WS-00 | OK |

**Summary:** All three drafts cover R-01 through R-27 except R-03 (correct). No R-ID is fully dropped in any draft. Multiple R-IDs are intentionally split in Drafts B and C — these are declared by the authors as aggressive/bent cuts, not accidents. Those splits create coordination risk (see per-draft defects below) but not coverage gaps.

---

## Draft A — defects list

**Coverage defects:**
- None. 17 workstreams, each R-ID appears in exactly one workstream. R-03 absent (correct). The only intentional split (R-10 into WS-11 direct-API / WS-12 LLM-reasoning) is explicit in the PRD itself (§R-10 describes two flavors) and the handoff is explicitly called out (WS-11 owns `POST /tools/{tool_name}/invoke` router, WS-12 registers its handler).

**Contract inconsistencies:**
- **WS-00 envelope omits `kind`.** Draft A's `EventEnvelope` Pydantic excerpt shows `subject: str` plus a typed `payload` union, but does NOT carry a top-level `kind` discriminator. PRD R-27 and the round-trip acceptance signal rely on event kinds ("utterance", "topic_changed", etc.); Draft B adds an explicit `kind: Literal[...]` field; Draft A's schema would force consumers to discriminate the payload union on its shape alone, or to read `subject` which PRD §R-12 describes more loosely. Minor — consumers can still work, but the schemas-on-both-sides round-trip is tighter with an explicit discriminator. Flag for correction.
- **WS-05 sensitivity knob not contract-pinned.** WS-05 says "expose one sensitivity knob" but the knob's shape (percentile? float 0..1? enum?) is not declared. R-07 PRD acceptance ("emit `topic_changed` events with reasonable labels and timing") is satisfiable without it, so not a blocker.
- **WS-07 finalize-path ambiguity.** Acknowledged by the author in "Things I couldn't fully decide": server-side direct append inside the `/infer/stt/ws` finalize vs. client posts via append hook. Author picked server-side for WS-07 but WS-06 emits `utterance{speaker:"self"}` via client-side append (REST). This is consistent (self-side client appends, peer-side server appends at finalize), but nothing forces that choice contractually — if WS-07 decides differently, WS-06 may emit duplicate utterances. Flag as a wire-ordering contract that should be pinned in WS-00's docs, not in loose prose in WS-07.

**Owner-profile mismatches:**
- None critical. WS-03 (WebRTC) rightly asks for "RN+browser generalist" matching PRD's implied RN/iOS networking depth. WS-06 ("RN+Cactus expert (VAH)") matches the PRD's VAH tag for R-24/R-05. WS-12 ("Python backend (iriai)") matches PRD's IRIAI tag for R-22/R-10 LLM. WS-11 ("Python backend (Google APIs)") is a narrow specialty — acceptable for a 17-person decomposition but flags that the Google-API subspecialty is only ~1 ticket's worth of work; could be combined with WS-04 if the team doesn't have a Google specialist spare.

**Non-isolated acceptance signals:**
- **WS-14 acceptance ("On a physical iPhone with mock signaling/dispatcher, all three screens render")** requires a physical iPhone + Expo dev-client install. Not full e2e, but requires platform setup beyond pure unit tests. Borderline.
- **WS-15 acceptance ("Open two tabs at `localhost:3000/call/test`; full demo dry-run runs end-to-end")** — explicitly requires the full e2e system ("full demo dry-run"). **This is a non-isolated acceptance signal and violates the user's explicit requirement.** Flag: WS-15 needs a narrower per-CP acceptance signal (e.g. CP1: two tabs reach `connected` via mock signaling; CP2: transcript pane populates from a fixture-replay event stream; CP3: commit-render updates from injected `tool_committed` events).
- **WS-11 acceptance ("appends a row to the demo Sheet within 3s")** requires real Google creds + real Sheet. OK in isolation (no other WS running) but requires out-of-process setup. Acceptable — it's a real API integration.

---

## Draft B — defects list

**Coverage defects:**
- **R-11 is split across three workstreams (WS-01 server half, WS-03 client half, WS-04 dashboard surface).** Author explicitly flags this as bending their own rule. The PRD treats R-11 as one requirement (tool catalog + per-user config + fetch-at-call-start). Having three owners means any schema change to `UserToolConfig` or the merge-view `GET /users/:id/tools` endpoint needs three coordinated PRs. **Correctness fix-up required:** either consolidate (author's own recommendation: fold into WS-01 with a trivial dashboard toggle page) or name an explicit integration checkpoint owner for R-11.
- **R-10 split across WS-01 (server handlers) and WS-03 (client-side invoke at commit).** This is reasonable as "server defines the endpoint, client calls it," but the PRD's R-10 acceptance ("All four cloud tools complete end-to-end within ~5s of commit") is an e2e signal that neither WS-01 nor WS-03 alone can satisfy. The author doesn't name who owns the e2e verification.
- R-03 correctly absent.

**Contract inconsistencies:**
- **WS-00 adds `kind: Literal[...]`** as an explicit discriminator alongside `subject`. Good — Draft A is missing this. However, Draft B's envelope has **both** `subject` and `kind`, and they carry overlapping semantics (subject = "utterance" in the fixture; kind = "utterance"). PRD R-27 / R-23 only requires one of these. Two fields doing the same job invites drift. Flag.
- **WS-03 says "Dispatcher publishes... `utterance` (pass-through from WS-02's STT)".** But WS-02's scope says: "WS-02 publishes `utterance` events to the cloud event log but does **not** publish `tool_staged` / `tool_committed` / `tool_discarded` itself — that's WS-03's dispatcher. WS-02 only returns candidate data to WS-03 in-process." There is a real contradiction: WS-02 explicitly publishes `utterance` events; WS-03 explicitly passes through `utterance` from WS-02. Either WS-02 or WS-03 should emit, not both. If both emit, you get duplicate utterance events per turn. **Correctness defect — needs resolution.**
- **WS-04 (dashboard) reads `GET /users/:id/tools` as the tool catalog source**, but "operationally: WS-04 completing means `UserToolConfig` rows can be mutated" — this sits uneasy with WS-01 owning the server half of R-11. Who owns the merged view endpoint? Unclear.
- **CP1 merge requires WS-01 signaling + REST + `/health`** AND WS-03 WebRTC + iOS shell + desktop shell. With WS-01 owning 10 R-IDs on the critical path, CP1 is entirely gated on WS-01's acceptance progression. Not a contract defect per se, but the cross-workstream contract (CP1 gate) puts all the weight on one owner.

**Owner-profile mismatches:**
- **WS-01 is 10 R-IDs wide** (R-02, R-07, R-10 server, R-12, R-13, R-14, R-22, R-23, R-25, plus parts of R-11 and OAuth server endpoints). Profile says "Python/FastAPI backend owner, comfortable porting from `multi-agent-demo` and vendoring `iriai-build-v2`." That profile covers MAD + IRIAI + FastAPI + Google OAuth + Cactus Python bindings + topic ML — **six distinct skillsets**. PRD experts tag these as VAH (R-13, R-25), MAD (R-07, R-12, R-23), IRIAI (R-22, R-10 LLM), and TL (R-14, R-10 direct API, OAuth). Collapsing six expert-tagged surfaces onto one owner is the author's explicit aggressive cut, but from a PRD-fit standpoint this owner-profile is under-specified. **Owner-profile mismatch flagged.**
- **WS-03 is 8 R-IDs wide** (R-01, R-04, R-06, R-09, R-11 client, R-15, R-16, R-17, R-18). "Full-stack frontend lead, RN + Next.js + TS monorepo" — RN, Next.js, WebRTC audio session, Expo config plugin, browser AudioWorklet, shadcn dashboard knowledge, IndexedDB, expo-file-system. Author flags this as "single owner needs RN + Next + TS monorepo comfort." That's a rare profile. PRD tags R-01 as TL, R-04 as TL+VAH, R-06 as TL, R-15/16/17 as TL, R-18 as TL — PRD expects the TL to share that load with delegates. Draft B hands it all to one person.

**Non-isolated acceptance signals:**
- **WS-01 CP1/CP2/CP3 acceptance signals are all e2e-shaped.** E.g. "CP2 slice: replay `server/tests/fixtures/salmon.jsonl` via `--replay`, subscribe to `/calls/test/stream`, observe `topic_changed` events... `curl` `/infer/llm` with a canned prompt returns a non-empty `response`; `wscat` onto `/infer/stt/ws`..." — this is an end-to-end slice test that requires the full server stack to be running. **Violates the user's isolation requirement.** Each R-ID inside WS-01 needs its own isolated acceptance signal (e.g., R-07 = topic projection accepts fixture, emits ≥3 topic_changed envelopes; R-13 = `/infer/llm` passes canned prompt; R-23 = kill+restart, `GET /calls/:id` identical; etc.). Conflating these into "the CP2 slice" is exactly the coverage-test-visibility defect the user warned against.
- **WS-03 CP1 slice ("two desktop tabs open at `/contacts`, pick different users, place a call via a mocked signaling WebSocket (echo server), hear clean two-way audio for 30s")** requires signaling + audio routing + UI to all be in place inside WS-03. That's technically within-WS ("no other WS running" — the signaling is mocked), but the workstream's internal surfaces are so broad that the "isolated" signal IS an e2e demo. Flag.
- **WS-04 acceptance** is isolated (uses fixture files served by `python -m http.server`). Good.
- **WS-02 acceptance** is isolated (unit test harness, fixture feed). Good.

---

## Draft C — defects list

**Coverage defects:**
- **R-17 is split across WS-03 (CP1 header + hang-up) and WS-06 (CP2 transcript + staged panel + CP3 commit render).** Author flags this as an intentional aggressive cut. PRD §R-17 defines three regions as one requirement. Two owners editing "the in-call screen" risks Expo Router + navigation conflicts. Not a coverage gap (all regions covered) but a correctness/ownership defect. Author explicitly accepts the awkwardness.
- **R-18 (desktop parity client) is only explicitly assigned to WS-03 as "CP1 slice: shell, contacts, call screen header."** The desktop CP2/CP3 slices (transcript render, staged/committed panel, desktop STT capture, `/infer/llm` wiring, local tool execution) are not explicitly named under a single workstream — they are implicitly absorbed into WS-05 (desktop STT client), WS-06 (dispatcher + in-call UI, which is shared iOS+desktop in this draft), and WS-07 (local tools). **This is a real coverage-visibility gap:** R-18's acceptance ("Desktop ↔ iOS call works end-to-end at CP3") has no single owner. When something breaks on desktop at CP3, it is unclear whether WS-05, WS-06, WS-07, or WS-03 owns the fix.
- **R-25 is split between WS-04 (server side of streaming STT WS) and WS-05 (client-side PCM pump + `/infer/stt/ws` WebSocket client).** R-25 per PRD is one requirement (streaming STT, client + server sharing session-key convention with R-04). Split is reasonable by surface but the shared session-handle contract is a cross-WS responsibility.
- **R-14 is split** — WS-02 owns users/contacts/calls REST, WS-07 owns `UserToolConfig` + tool-config REST. Author flags this intentionally ("tool catalog + per-user overrides read/write as one unit"). Defensible but splits a named R-ID.
- **Other R-IDs:** R-01/R-02 (call transport) in WS-01, R-03 absent, R-04/R-24/R-25/R-05/R-08/R-26 in WS-05, R-06 in WS-06, R-07/R-13 in WS-04, R-09/R-10/R-11/R-22 in WS-07, R-12/R-23 in WS-02, R-15 in WS-03, R-16/R-17 in WS-06, R-18 in WS-03+, R-19/R-20/R-21 in WS-08, R-27 in WS-00. **One coverage finding**: R-18's scope past CP1 is un-owned in the workstream table.

**Contract inconsistencies:**
- **Server-side vs. client-side utterance emission asymmetry.** Author flags this as compression move 3: iOS appends utterances via `POST /calls/:id/events` (REST); desktop utterances are appended by the server on `/infer/stt/ws` finalize. Two different code paths produce the same event kind. Author accepts the asymmetry explicitly. This is a real contract split: consumers (dispatcher, dashboard) must trust that both paths produce `UtterancePayload`-shaped events equivalently, but any subtle field drift (e.g. `ts_started` precision, `confirmed` semantics) will only show up at CP2 integration.
- **Event subject/kind convention drift.** Draft C uses `"utterance.event.committed"`, `"topic.event.changed"`, `"tool.event.staged"` — hierarchical subjects with "event" infix. PRD R-27 lists payload types as `UtterancePayload`, `TopicChangedPayload`, etc.; R-12 lists event kinds as `utterance`, `topic_changed`, `tool_staged`, etc. (flat). Drafts A and B use flat names (`"utterance"`, `"tool_staged"`). **Draft C's naming does not match PRD §R-12's event-kind list.** This is a real inconsistency with the PRD canonical spec — if WS-00 adopts Draft C's dotted convention, it will not match the PRD. Flag.
- **R-08/R-26 commit events emitted by WS-05 (iOS) OR by WS-07 (commit-path wiring).** Draft C's WS-05 says it emits "tool.event.committed" / "tool.event.discarded" via REST append; WS-07 says "on `tool.event.committed` observed on the bus, trigger execution and append `tool.event.result`." OK — WS-05 emits committed/discarded, WS-07 subscribes and emits result. But WS-07 also says "This is the dispatcher→WS-07 commit path: commit events emitted by WS-05 are picked up by a WS-07 worker that routes to local-or-cloud." But in Draft C, the dispatcher (WS-06) is the one that should route commits to tool backends, not WS-05 directly. There's a three-way ambiguity (WS-05 commit critic, WS-06 dispatcher, WS-07 tool worker) that the author does not pin down.
- **CP1 gate references "WS-02 Contacts REST"** but WS-02's scope explicitly states "Does NOT own `UserToolConfig` — that's WS-07." Contacts REST is in WS-02, correctly. No defect here — just verifying.

**Owner-profile mismatches:**
- **WS-05 is labeled "VAH — Cactus + FunctionGemma expert"** and covers R-04, R-24, R-25 (client), R-05, R-08, R-26. R-04 (desktop browser-side PCM pump via `AudioWorkletNode`) is a browser audio API skill, not Cactus/FunctionGemma expertise. PRD tags R-04 as "TL (browser audio capture + chunking), VAH (server-side `/infer/stt` implementation)." Draft C gives the browser-audio half to VAH. **Owner-profile mismatch flagged** — VAH's skillset is iOS Cactus, not `AudioWorkletNode`. Fix: either split WS-05 or change the owner profile to include browser audio.
- **WS-04 "Python/ML; also owns LLM proxy"** covers R-07 (topic projection, MAD-tagged in PRD) + R-13 (Cactus/VAH-tagged). Draft C gives both to one owner. "Python/ML" is a reasonable generalist but PRD explicitly tags R-13 as VAH (Cactus Python bindings, lifespan-warming, ctypes over `cactus_init`). Not a strict mismatch, but the owner needs to learn Cactus Python binding gotchas + `cactus build --python` + model weight management. Flag as moderate.
- **WS-01 "Full-stack w/ WebRTC + FastAPI WebSocket experience"** matches PRD tags for R-01 (TL) + R-02 (VAH + MAD). Profile is reasonable.
- **WS-02 "Backend/Python; MAD lift owner"** — solid profile fit for R-12, R-23, R-14 (partial).
- **WS-07 "Backend generalist w/ OAuth patience"** covers R-09 (on-device tools, TS/expo-file-system/idb-keyval), R-10 (cloud tools), R-11, R-22 (iriai runtime wiring). **On-device tools in R-09 are TS RN code + browser code — that's not "backend generalist" work.** PRD tags R-09 as TL. Draft C's owner profile for WS-07 does not cover `expo-file-system` + `idb-keyval` work. **Owner-profile mismatch.**

**Non-isolated acceptance signals:**
- **WS-03 CP1 slice acceptance ("Two Chrome tabs: open `/contacts`, pick different users, tap each other, land on `/call/[id]`, hear each other, hang-up cleanly. This is the CP1 demo.")** is explicitly labeled "the CP1 demo" — i.e. this IS the full e2e CP1 acceptance signal, not an isolated one. Requires WS-01 signaling + WS-02 REST + WS-03 both shells running together. **Violates the isolation requirement.**
- **WS-06 acceptance ("Point WS-06 at WS-05's `salmon.jsonl` fixture replayed into a stub event stream")** — isolated, uses fixture. Good.
- **WS-04 acceptance** — isolated (fixture-driven). Good.
- **WS-05 acceptance ("iPhone dev-client: record mic, see confirmed transcripts appear in logs, see `utterance` events posted to a stub server.")** — requires iPhone + dev-client. Isolated from other workstreams (stub server) but requires platform hardware. Borderline; acceptable for the R-24 half of the ticket.
- **WS-07 acceptance** — isolated (curl tests against the endpoint). Good.
- **WS-08 acceptance ("Point dashboard at a backend seeded with the salmon fixture")** — isolated via fixture. Good.

---

## Smallest fix-up burden

**Draft A has the smallest correctness fix-up burden.**

**Rationale:**

1. **Coverage is cleanest.** Draft A has every non-R-03 R-ID in exactly one workstream (except R-10, which the PRD itself splits into two internal flavors, so the WS-11/WS-12 split tracks the PRD's own structure). Draft B splits R-11 across three workstreams (author admits bending their rule); Draft C splits R-14, R-17, R-18 (implicit), and R-25 across multiple workstreams. Each split is a future coordination tax.

2. **Contract consistency is tight.** Draft A's one contract defect (envelope missing explicit `kind` discriminator) is a one-line fix in WS-00's Pydantic model. Draft B has a real duplicate-emission contradiction between WS-02 and WS-03 on `utterance` events — that's an architectural conflict, not a field addition. Draft C has a naming-convention inconsistency with the PRD (dotted `utterance.event.committed` vs PRD's flat `utterance`) that propagates through every event emitter and consumer — a rename across many files.

3. **Owner-profile fit is sharpest.** Draft A's 17 narrower workstreams map cleanly onto PRD expert tags (VAH, MAD, IRIAI, TL) with minimal stretching. Draft B requires two unicorns (WS-01 = MAD+IRIAI+VAH+TL skillset; WS-03 = TL+RN+browser expert). Draft C has WS-05 giving browser `AudioWorkletNode` to VAH (wrong skillset per PRD R-04 tag) and WS-07 giving on-device `expo-file-system`/`idb-keyval` to a "backend generalist" (wrong skillset per PRD R-09 tag).

4. **Isolated acceptance signals.** Draft A has one clear violation (WS-15 "full demo dry-run end-to-end"), fixable by decomposing WS-15's acceptance per-CP with fixture-replay inputs. Draft B has a systemic violation (WS-01's CP1/CP2/CP3 acceptance signals are each themselves e2e slices inside a 10-R-ID workstream); fixing requires splitting each CP slice's acceptance signal into per-R-ID signals, which is structurally similar to what Draft A already does. Draft C's WS-03 acceptance is literally labeled "the CP1 demo" — again a structural e2e signal requiring decomposition.

5. **Fix delta summary:**
   - Draft A: 1 schema field add (+ `kind` discriminator on `EventEnvelope`) + 1 acceptance-signal rewrite (WS-15 split by CP). ~0.5 day of fix-up.
   - Draft B: 1 architectural rewrite (WS-02 vs WS-03 utterance emission ownership) + 1 R-11 consolidation decision + 2 owner-profile resolutions (split WS-01 and WS-03, or explicitly assign co-owners) + N acceptance-signal rewrites (every R-ID inside WS-01 and WS-03 needs an isolated signal). ~2–3 days of fix-up, plus the ownership discussion is blocking.
   - Draft C: 1 naming convention correction across all event emitters/consumers (`.event.` infix → PRD flat names) + R-17/R-18/R-14/R-25 split reconciliation + 2 owner-profile corrections (WS-05 and WS-07) + WS-03 acceptance-signal decomposition. ~1.5–2 days of fix-up.

Draft A's defects are surgical; Drafts B and C have structural defects requiring architectural discussions before fix-up can begin.
