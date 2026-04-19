**Status:** complete-hacked

# WS-15 — Desktop parity client (Next.js 15 App Router) — session 3 impl-and-verify

Session 3 (team-lead materialized): lead's Write was harness-blocked; first-line status updated here. 41 tests passing (U-1..U-6 + C-1..C-5). `make test-ws-15` added to Makefile. `tsc --noEmit` clean. Fixes: vitest esbuild jsx:automatic, api-types aliases, AudioWorkletNodeLike refactor, jest-dom in tsconfig types. Playwright CP1/CP2/CP3 acceptance + static worklet file + dispatcher registry swap + TanStack Query + tool-invoke loop deferred to Phase 2 hack pass per HACK-FRIENDLY brief.

---

# WS-15 — Phase 1.1 mocks-only (original session content follows)

## What shipped
- Three page skeletons under `apps/desktop/app/`:
  - `contacts/page.tsx` — contacts list from `MOCK_CONTACTS` fixture; click navigates to `/call/<id>`.
  - `tools/page.tsx` — read-only 6-tool list (local + cloud mix, enabled/disabled styling).
  - `call/[id]/page.tsx` — three stacked regions (`call-header`, `transcript-pane`, `tool-panel`) backed by `createMockDispatcher` (`@cactus/dispatcher/test-utils`) + `createPeerMock` (`@cactus/rtc`). Renders `data-speaker`/`data-confirmed` on transcript rows and `data-state`/`data-staging-id` on tool cards per test-plan U-5/U-6/A-CP3.
- Root `layout.tsx` + `page.tsx` (home redirect to `/contacts`).
- `src/lib/fixtures.ts` — `MOCK_CONTACTS` + `MOCK_TOOLS` typed against `@cactus/api-types`.
- `src/lib/audioWorkletStub.ts` — stub `startAudioPipeline` + `chunkPcm` signatures with a full TODO sketch of the `MediaStreamAudioSourceNode` → `AudioWorkletNode` → Int16 PCM 16kHz → WebSocket pipeline.
- Config: `next.config.mjs` (transpilePackages), `tsconfig.json` (extends base, DOM libs, path mappings including `@cactus/dispatcher/test-utils`), `package.json` (added `@cactus/rtc`, `next@^15`, `react@^18`, dev types).

## Deferred to Phase 1.2
- Real REST fetch for `GET /users/:id/contacts` (WS-04) and `GET /users/:id/tools` (WS-13) via TanStack Query + msw; drop `MOCK_CONTACTS`/`MOCK_TOOLS`.
- Real dispatcher subscription via `useDispatcherState(callId)` (`@cactus/dispatcher`) — currently the call page uses a local `createMockDispatcher` + `useState` because `useDispatcherState` returns empty state in WS-09's Phase 1.1.
- Real `createPeer({callId, role, signalingUrl})` wiring (WS-03) + stub signaling server for CP1 two-tab acceptance.
- Real `MediaStreamAudioSourceNode` → `AudioWorkletNode` → 16kHz Int16 PCM pipeline in `audioWorkletStub.ts` + the actual worklet file at `public/worklets/pcm-chunker.js`.
- WebSocket client to `/infer/stt/ws` (WS-07 stub) sending `InferSttOpenFrame` + binary PCM frames; render partial-transcript pending tail updates.
- `fetch` POST to `/infer/llm` for the agent tick; feed staged calls into the dispatcher.
- `tool_committed` → `POST /tools/{name}/invoke` invocation loop + render `ToolResultPayload.summary` inline in the committed card.
- `idb-keyval` round-trip for `update_local_todo` (WS-10) + persistence across reload.
- Component extraction: `transcript-pane`, `tool-panel`, `call-header` into `src/components/**/*` per test-plan U-5/U-6 file paths.
- `data-testid="topic-label"` rendering for A-CP2 assertion 6.
- Unit + contract + integration + acceptance test suites (test-plan sections U-1..U-6, C-1..C-5, I-1..I-6, A-CP1..A-CP3).
- CP1 acceptance: two Chrome tabs at `localhost:3000/call/test` reach `iceConnectionState === "connected"`.
- CP2 acceptance: transcript + staged panel populate from the salmon fixture against the WS-07 stub.
- CP3 acceptance: staged cards light up with results; `update_local_todo` persists across tab reload.

## Open followups
- WS-09's `useDispatcherState` body needs a runtime registry before WS-15 can delete its local `createMockDispatcher` + `useEffect` subscription dance. Flagged for WS-09 Phase 1.2.
- `pnpm install` NOT run — `next`, `@types/react`, `@types/react-dom` are newly declared but not yet in the root lockfile. An installer pass is required before `pnpm --filter @cactus/desktop tsc --noEmit` will pass. Adheres to the mocks-only constraint.
- `ContactOut` schema in `@cactus/api-types` is strict — fixture matches exactly.
- The file `public/worklets/pcm-chunker.js` (actual AudioWorkletProcessor) was NOT created — worklet files must be served as static assets. Phase 1.2 will add it.

## Escalations
None. No upstream mock was blocking — `@cactus/rtc/createPeerMock` and `@cactus/dispatcher/test-utils/createMockDispatcher` were both on disk, and the intentionally-stubbed endpoints (`/infer/stt/ws`, `/infer/llm`, `/users/:id/tools`, `/users/:id/contacts`, `/tools/{name}/invoke`) are all covered by TODO comments pointing at their respective workstream owners.
