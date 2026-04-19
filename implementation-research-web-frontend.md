# Implementation research — Web / Frontend (desktop + dashboard)

## Summary

**Bottom-line recommendations for a ~48h hackathon build:**

1. **Use two Next.js apps in a single pnpm workspace** (`apps/desktop`, `apps/dashboard`) alongside the existing RN app (`apps/mobile`). Next.js is fine for a client-side WebRTC app *as long as* every WebRTC component is `"use client"` and any `navigator.mediaDevices` access is deferred to `useEffect`. Vite would also work; the deciding factor is that you already need Next.js for the dashboard (R-19, R-20, R-21), so using Next.js for both avoids a second build system.
2. **Share TS via a plain workspace package (`packages/dispatcher`) — do NOT pull in Solito or React Native Web.** The shared code is pure TS (dispatcher state machine, tool registry types, event schemas). The UI is *not* shared (iOS uses RN primitives, web uses shadcn/Tailwind). Using `.native.ts`/`.web.ts` suffixes handles the few platform-specific branches (storage backend, fetch wrapper). This avoids every single pnpm+Metro+RN-Web pitfall called out in the Callstack / Expo / ecklf writeups.
3. **For "local" browser tools (`update_local_todo`, `check_local_inventory`), use IndexedDB via `idb-keyval`.** OPFS is faster but Safari Incognito and Firefox Private both have edge cases, and you don't need file-system semantics for small JSON blobs. `idb-keyval` is ~600 bytes, zero schema, `get`/`set`/`del` — picks no fights, works in every browser the demo needs.
4. **For the dashboard, use shadcn/ui + Tailwind + the shadcn dashboard-01 starter block.** It already ships with sidebar, data-table (TanStack-powered), and cards. There is a community `shadcn-timeline` block you can drop in for the tool timeline view. Mantine is a credible alternative (more batteries-included forms/tables) but shadcn has better AI-generated code suggestions and better Next.js App Router integration.
5. **For the call-history transcript+tool-timeline view, copy LangChain's `agent-chat-ui` layout pattern** (messages + tool-call cards interleaved, with pending/complete/error states) and the Vercel AI SDK `useChat` `parts` model as the data shape. Both are Next.js + Tailwind, so the idioms transfer directly.

**Biggest risk for R-06 shared dispatcher:** if the dispatcher imports anything from `react-native` or any RN-only package, Next.js will choke. Keep the shared package **framework-free** — pure TS, no React, no RN, just a state machine + pure functions. UIs on each side subscribe to it.

---

## Per-requirement analysis

### R-18: Desktop parity client

**Approach:**

- **Framework: Next.js 15 App Router**, client-side only routing for the in-call flow (`/call/[id]`). No server rendering needed for the desktop client — it's a SPA wrapped in Next.js to share tooling with the dashboard. Use `"use client"` on every WebRTC component and on anything that touches `navigator`, `window`, `RTCPeerConnection`, or `MediaStream`. ([Next.js Server and Client Components docs](https://nextjs.org/docs/app/getting-started/server-and-client-components))
- **Three routes matching iOS:** `/contacts` (R-20's iOS-side list, read-only), `/tools` (R-16 mirror, read-only), `/call/[id]` (R-17 mirror).
- **WebRTC:** plain browser `RTCPeerConnection` + `navigator.mediaDevices.getUserMedia({audio: true})`. No PeerJS / no Simple-Peer / no `react-use-webrtc` — the iOS side is doing ICE by hand against our FastAPI signaling endpoint (R-02), so we do the same here to share the signaling message schema. Pattern: store the peer connection in a `useRef`, run setup in `useEffect(() => { ... }, [callId])`, cleanup on unmount. ([Stackfive: Peer-to-peer video call with Next.js, Socket.io and Native WebRTC APIs](https://www.stackfive.io/work/webrtc/peer-to-peer-video-call-with-next-js-socket-io-and-native-webrtc-apis))
- **Audio capture for `/infer/stt` (R-04):** tee the `localStream` and (for the remote side) the `RTCPeerConnection`'s `ontrack` stream into two `MediaRecorder` instances with `mimeType: 'audio/webm;codecs=opus'`, chunk at ~500ms via `MediaRecorder.start(500)` and `dataavailable`. POST each chunk to `/infer/stt`. Server returns partial+final segments with `{speaker, text, ts}`.
- **LLM calls via `/infer/llm` (R-05):** plain `fetch` POST with the rolling transcript + tools + topic. Response is the `{topic_guess, staged_tool_calls}` JSON; feed it straight into the shared dispatcher.
- **Shared dispatcher with RN (R-06):** import from `@cactus/dispatcher` in `packages/`. The web client provides platform implementations via dependency injection (see R-06 notes below): a browser `fetch` wrapper for cloud tool execution, and an IndexedDB-backed store for local tool state.

**External references:**

- Next.js official guidance: client components are still pre-rendered on the server by default, so raw `navigator.mediaDevices` at module scope will still blow up — always gate behind `useEffect` or `typeof window !== 'undefined'`. ([DEV: Stop "Window Is Not Defined" in Next.js (2025)](https://dev.to/devin-rosario/stop-window-is-not-defined-in-nextjs-2025-394j), [Medium: Next JS ReferenceError Navigator not defined](https://medium.com/@cdtech1628/next-js-referenceerror-navigator-not-defined-4e21cdcbbd4b))
- Working end-to-end example: [Stackfive Next.js + Socket.io WebRTC tutorial](https://www.stackfive.io/work/webrtc/peer-to-peer-video-call-with-next-js-socket-io-and-native-webrtc-apis) — wire-compatible pattern, just swap Socket.io for the FastAPI WebSocket.
- [Google's WebRTC codelab](https://codelabs.developers.google.com/codelabs/webrtc-web/) is still the cleanest reference for hand-rolling `RTCPeerConnection` + signaling.
- [Mux: The state of going live from a browser](https://www.mux.com/blog/the-state-of-going-live-from-a-browser) — recent overview of browser-side audio capture quirks (useful for chunked upload to `/infer/stt`).

**Gotchas:**

- **HTTPS required for `getUserMedia`.** Dev works on `localhost` without HTTPS; any other host needs TLS. If you demo over a LAN IP, either add `next dev --experimental-https` or tunnel via ngrok. ([Mux blog above](https://www.mux.com/blog/the-state-of-going-live-from-a-browser))
- **Hydration mismatches.** Anything rendered conditionally based on a `MediaStream` existing will hydrate with "no stream" then flip — guard with a `mounted` flag returning `null` on first render. ([Medium: Next.js Hydration Errors in 2026](https://medium.com/@blogs-world/next-js-hydration-errors-in-2026-the-real-causes-fixes-and-prevention-checklist-4a8304d53702))
- **Remote track capture for STT.** On the desktop side, the peer's audio comes through `pc.ontrack` as a `MediaStreamTrack`. You can pipe it straight into a `MediaRecorder` wrapping `new MediaStream([track])` — this is the desktop analogue of the iOS `AVAudioEngine` tee in R-03.
- **`dynamic(() => import(...), { ssr: false })`** is your escape hatch for any library that accesses `window` at module scope (none of the recommended libs do, but if you add one).
- **Same-origin deployment.** For the demo, deploy the desktop client and the dashboard on the *same* Next.js app under different routes (`/desktop/*`, `/dashboard/*`) or as two Next projects behind a single host. Having separate origins means CORS + cookies get harder than they need to.

**Open questions:**

- Do we need `sampleRate: 16000` on the `getUserMedia` audio constraints, or does server-side resampling happen in Cactus STT? (Impacts `/infer/stt` contract.)
- Is the desktop client expected to also run the LLM call for R-05 in-browser (WebLLM / transformers.js), or *always* round-trip to `/infer/llm`? PRD says `/infer/llm`, so assume always cloud. Confirm with TL.
- Will there be a TURN server, or are we relying on LAN + public STUN only? (Out-of-scope per §6 but affects demo reliability on coffee-shop networks.)

---

### R-19: Tool config page

**Approach:**

- **Stack: Next.js 15 App Router + shadcn/ui + Tailwind + TanStack Query.** Start from the [Kiranism/next-shadcn-dashboard-starter](https://github.com/Kiranism/next-shadcn-dashboard-starter) — Next 16 + shadcn + Tailwind, already has sidebar + auth-less layout shell + tables. Strip out auth pages, keep the layout.
- **Page shape:** `/dashboard/users/[userId]/tools`. Left: user picker (`<Select>` from shadcn, populated by `GET /users`). Right: one `<Card>` per tool. Each card has a `<Switch>` (enable/disable) and a `<Textarea>` for the trigger-override text. Single `<Button>Save</Button>` at the bottom; on-submit `PUT /users/:id/tool-config` with the whole config payload (simplest — no per-tool dirty tracking).
- **Forms:** `react-hook-form` + `zod` (shadcn's recommended combo). Validation is trivial here (non-empty string, trim).
- **Data fetching:** TanStack Query (`@tanstack/react-query`). `useQuery(['user-tools', userId])`, `useMutation` for save. Toast via shadcn's `sonner` adapter on save success/fail.

**External references:**

- [shadcn/ui dashboard example](https://ui.shadcn.com/examples/dashboard) — layout and card idioms.
- [Vercel's Next.js + shadcn admin dashboard template](https://vercel.com/templates/next.js/next-js-and-shadcn-ui-admin-dashboard) — free, MIT.
- [Kiranism/next-shadcn-dashboard-starter](https://github.com/Kiranism/next-shadcn-dashboard-starter) — most fully-featured OSS starter, actively maintained through 2025–2026.
- [shadcnuikit.com](https://shadcnuikit.com/) — paid but has pre-baked admin blocks if time gets tight.

**Gotchas:**

- shadcn components are **copy-paste** (`npx shadcn@latest add switch card`), not npm installs. Don't panic when they land in `components/ui/` and become your code.
- shadcn's `<Switch>` defaults to controlled; pair with `react-hook-form`'s `<Controller>`. ([Makers Den: React UI libraries in 2025](https://makersden.io/blog/react-ui-libs-2025-comparing-shadcn-radix-mantine-mui-chakra))
- Default Tailwind + shadcn has dark mode wired but you need a `<ThemeProvider>` on the root layout. The Kiranism starter has this.

**Open questions:**

- Who is the "current user"? PRD §4 says "User picker (no auth)" — confirm whether user selection persists in `localStorage` or is always in the URL (`/dashboard/users/[userId]/tools`). URL is easier for linking back from call history.

---

### R-20: Contacts page

**Approach:**

- **Route:** `/dashboard/users/[userId]/contacts`.
- **UI:** shadcn `<DataTable>` (TanStack Table under the hood) with columns `name`, `peer_user_id`, actions (Edit / Delete). Top-right `<Button>Add contact</Button>` opens a shadcn `<Dialog>` with a small form (`name`, `peer_user_id`). Same dialog handles Edit via a prop.
- **Backend:** the four REST endpoints from R-14 (`GET /users/:id/contacts`, `POST`, `PUT /contacts/:id`, `DELETE /contacts/:id`). Optimistic updates via TanStack Query's `onMutate` → `setQueryData`.
- **Shared with iOS:** the iOS Contacts screen (R-15) reads the same `GET /users/:id/contacts`. No code is shared at the UI layer; just the endpoint contract (which lives in `packages/api-types` — Zod schemas auto-generated from the FastAPI side or hand-authored).

**External references:**

- [shadcn Data Table docs](https://ui.shadcn.com/docs/components/data-table) — the canonical CRUD table pattern (sorting, filtering, pagination built in).
- [Shadcn Data Table Components / shadcnspace.com](https://shadcnspace.com/blocks/dashboard-ui/tables) — copy-paste CRUD table variants including inline edit.
- For the minimal-effort route: [Mantine's `<DataTable>`](https://www.subframe.com/tips/mantine-vs-shadcn) ships with filters and pagination out of the box — one `dev.to` writer [switched from shadcn to Mantine](https://dev.to/devforgedev/why-i-chose-mantine-over-shadcnui-for-every-dashboard-project-5fd0) specifically for dashboards. For a hackathon, though, committing to one UI framework matters more than micro-optimizing per-page.

**Gotchas:**

- TanStack Table v8 expects columns as a memoized array — put `columnHelper.accessor(...)` at module scope, not inside the component, or re-renders will thrash. ([shadcn DataTable docs](https://ui.shadcn.com/docs/components/data-table))
- Deleting via a `<DropdownMenuItem>` needs a confirm `<AlertDialog>`; shadcn has a pattern for this (`<DropdownMenuItem onClick={() => setConfirmOpen(true)}>`).

**Open questions:**

- Avatar images? PRD says "display name only" — keep it that way. Don't scope-creep with Gravatar.

---

### R-21: Call history page

**Approach:**

- **Two routes:**
  1. `/dashboard/users/[userId]/calls` — list view. Shadcn `<DataTable>` with columns `caller`, `callee`, `started_at`, `duration`, `# tools fired`. Row click → detail.
  2. `/dashboard/users/[userId]/calls/[callId]` — detail view. Two-column: left 2/3 is the transcript+tool-timeline; right 1/3 is a summary card (participants, duration, topic list, tool count, final commit/discard tallies).
- **Transcript + tool timeline component.** The key insight from Vercel AI SDK and LangChain's agent-chat-ui: **model the view as a single flat array of `parts`, sorted by `ts`**, where each part is one of:
  - `{type: 'utterance', speaker, text, ts}` — rendered as a chat bubble (speaker-labeled, alternating sides).
  - `{type: 'topic_changed', label, ts}` — rendered as a thin divider with a pill ("Topic: negotiating quantity").
  - `{type: 'tool_staged', tool, args, rationale, ts, staging_id}` — rendered as a dimmed card with a "staged" badge.
  - `{type: 'tool_committed', staging_id, result, ts}` — rendered by *mutating* the matching staged card from dimmed→active (or render a fresh "committed" card — simpler).
  - `{type: 'tool_discarded', staging_id, reason, ts}` — strike-through on the staged card or a small "discarded (reason)" note.
  This is exactly the `parts` model that the Vercel AI SDK 5 introduced for `useChat` (`tool-TOOLNAME` parts with `state: 'call' | 'result' | 'error'`), and it's the model LangChain's agent-chat-ui uses. Adopt the same shape and we get free inspiration for component design. ([Vercel: AI SDK 5 blog](https://vercel.com/blog/ai-sdk-5), [AI SDK UI: useChat](https://ai-sdk.dev/docs/reference/ai-sdk-ui/use-chat), [AI SDK: Chatbot Tool Usage](https://sdk.vercel.ai/docs/ai-sdk-ui/chatbot-with-tool-calling))
- **Data source:** `GET /calls/:id` returns the full event log from R-12's event store. Client-side: map events → parts, sort by `ts`, render.
- **Component library:**
  - Transcript messages: shadcn `<Card>` + Tailwind for alternating alignment. Look at [Arun Chalise's shadcn chat tutorial](https://chalise-arun.medium.com/build-your-own-ai-chatbot-for-a-langgraph-agent-in-minutes-using-shadcn-ui-61b8c5c6b92a) for bubble layout.
  - Timeline markers (topic changes): there's a drop-in [shadcn-timeline](https://www.shadcn.io/template/timdehof-shadcn-timeline) component on shadcnio you can steal from.
  - Tool cards: roll your own, model after [agent-chat-ui's tool-call rendering](https://github.com/langchain-ai/agent-chat-ui) (tool name header, args as syntax-highlighted JSON, result body, state badge).

**External references:**

- [langchain-ai/agent-chat-ui](https://github.com/langchain-ai/agent-chat-ui) — Next.js + Tailwind, handles tool calls and results out of the box; closest prior art for the interleaved view. MIT.
- [Vercel AI SDK useChat docs](https://ai-sdk.dev/docs/reference/ai-sdk-ui/use-chat) — the `parts` / `tool-TOOLNAME` data model to copy.
- [Vercel AI SDK tool-use academy](https://vercel.com/academy/ai-sdk/tool-use) — rendering patterns for pending/result/error states.
- [LangSmith trace view](https://docs.langchain.com/oss/python/langchain/ui) — how they lay out "run tree" of LLM/tool/node calls, in case you want a more observability-flavoured view.
- [shadcn Timeline template](https://www.shadcn.io/template/timdehof-shadcn-timeline) — free timeline component.
- [Callstack: agent-chat-ui walkthrough on Sudarshan Koirala](https://medium.com/@sudarshan-koirala/agent-chat-ui-68b693178295) — screenshots of the tool-card layout.

**Gotchas:**

- **Stable sort by `ts`.** Utterances and tool events can share a millisecond; include a monotonic event sequence number from R-12's event store and sort by `(ts, seq)`.
- **Matching `tool_staged` → `tool_committed`/`tool_discarded`.** Use the `staging_id` as the correlation key; don't try to match on `(tool, args)` — args may have been mutated by a `defer`.
- **Long calls.** Render with virtualization if >200 parts. TanStack Virtual or react-window. Probably unnecessary for demo calls but cheap insurance.
- **Streaming for live view (stretch goal §7).** The `parts` model streams naturally — just append to the array and let React reconcile. Use SSE or WebSocket from the same event store that feeds R-12.

**Open questions:**

- Syntax highlighting for tool args JSON: worth it? `shiki` adds ~200KB. Cheap alternative: `<pre className="font-mono text-xs">{JSON.stringify(args, null, 2)}</pre>`. Ship that first.
- Should "defer" show as a distinct visual state, or collapse into "still staged in next topic"? Recommend distinct pale-yellow "deferred" badge so demo viewers can see the carry-over logic.

---

## Notes for tech lead

### The shared-TS-between-RN-and-Next decision (R-06)

This is the highest-leverage decision in the web/frontend scope. Options ranked:

**Option A (recommended): Plain pnpm workspace, framework-free shared package, no RN Web.**

```
cactus-hackathon/
  apps/
    mobile/       # existing Expo RN app
    desktop/      # Next.js
    dashboard/    # Next.js
  packages/
    dispatcher/   # pure TS state machine + tool registry types
    api-types/    # Zod schemas for /infer/*, /tools/*, /calls/*, /users/*
    config/       # tsconfig, eslint, prettier
  pnpm-workspace.yaml
  package.json
```

- `packages/dispatcher` imports **zero** React, zero RN, zero Next. It exports: a `Dispatcher` class (or reducer + functions) that accepts utterance events, topic-change events, and staged tool suggestions; it emits "render state" you subscribe to. The RN side wraps it in a `useSyncExternalStore` hook; the web side does the same.
- Platform differences (local-tool storage backend, fetch) injected as constructor args. Use `.native.ts` / `.web.ts` suffix variants only if you must.
- This side-steps every pnpm+Metro+RN-Web pitfall: no symlink hell, no export-map incompatibility, no duplicate-React, no `node-linker=hoisted` required in the mobile app's `.npmrc`. The [Callstack pnpm monorepo guide](https://www.callstack.com/blog/react-native-monorepo-with-pnpm-workspaces) and the [ecklf.com writeup](https://ecklf.com/blog/rn-monorepo) both document the pain when a shared package imports RN-Web or anything DOM-adjacent; keeping the shared package framework-free dodges all of it.

**Option B: Solito.**
- Solito 5 (April 2024+) dropped RN-Web from the core and now "renders pure HTML + Next.js components" with shared *logic* but not shared UI ([Solito 5 blog](https://dev.to/redbar0n/solito-5-is-now-web-first-but-still-unifies-nextjs-and-react-native-2lek), [Callstack Solito 5 event recap](https://www.callstack.com/events/exploring-solito-5-building-cross-platform-apps-with-react-and-react-native)). This is ideologically aligned with what we want.
- **But:** Solito's value is mostly *shared navigation* (one set of `<Link>` components that maps to React Navigation on mobile and Next Router on web). We aren't sharing screens — the iOS screens are in RN primitives, the desktop screens are shadcn/Tailwind. So Solito's value prop mostly doesn't apply to us.
- Skip it.

**Option C: Expo's own web export + next-with-expo plugins.**
- Works, but means running the desktop client under Expo Router's web export instead of Next.js. Then your dashboard needs a different framework. Don't.

**Option D: One big repo with `react-native-web`, single component tree.**
- Maximum code sharing, maximum pain. ([Callstack guide — pnpm + hoisted linker warning](https://www.callstack.com/blog/react-native-monorepo-with-pnpm-workspaces), [DEV: RN + pnpm dependency hoisting journey](https://dev.to/heyradcode/react-native-pnpm-and-monorepos-a-dependency-hoisting-journey-5809), [Metro symlink issue #1042](https://github.com/facebook/metro/issues/1042)) Not a hackathon move.

**Concrete instructions for Option A setup:**

1. Root `pnpm-workspace.yaml`:
   ```yaml
   packages:
     - "apps/*"
     - "packages/*"
   ```
2. `packages/dispatcher/package.json`:
   ```json
   {
     "name": "@cactus/dispatcher",
     "main": "./src/index.ts",
     "types": "./src/index.ts"
   }
   ```
   No build step — ship TS source. Next.js transpiles via `transpilePackages: ["@cactus/dispatcher", "@cactus/api-types"]` in `next.config.js`. Metro needs it in `watchFolders` + `resolver.extraNodeModules`. ([Expo monorepos guide](https://docs.expo.dev/guides/monorepos/), [byCedric/expo-monorepo-example](https://github.com/byCedric/expo-monorepo-example))
3. Consumers import with `import { Dispatcher } from '@cactus/dispatcher'`.
4. If you want Metro to tolerate pnpm's symlinks at all, set the mobile app's `.npmrc` to `node-linker=hoisted` per the [RN + pnpm DEV guide](https://dev.to/heyradcode/react-native-pnpm-and-monorepos-a-dependency-hoisting-journey-5809) — but if `packages/dispatcher` imports nothing outside the standard library, you may not even hit Metro's resolver limitations.

### Browser storage for "local" tools (R-18 / R-09 on desktop)

- **Use `idb-keyval`** for `update_local_todo` and `check_local_inventory`. Key per tool (`todo`, `inventory`), value is a JSON object. ([idb-keyval vs Dexie vs localforage comparison](https://npm-compare.com/dexie,idb-keyval,localforage), [paultman wrapper comparison](https://paultman.wordpress.com/2021/09/07/best-library-for-indexeddb-localforage-idb-keyval-or-idb/))
- Why not Dexie: overkill for key-value, you don't need schemas or queries.
- Why not OPFS: Safari Incognito doesn't support it, async API is different from IndexedDB, and you don't gain anything for small JSON blobs. OPFS wins only for multi-MB files or fast sqlite-wasm persistence. ([MDN OPFS](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system), [web.dev: Storage for the web](https://web.dev/articles/storage-for-the-web), [RxDB: LocalStorage vs IndexedDB vs OPFS vs sqlite-wasm](https://rxdb.info/articles/localstorage-indexeddb-cookies-opfs-sqlite-wasm.html), [PowerSync: state of SQLite persistence on the web, Nov 2025](https://www.powersync.com/blog/sqlite-persistence-on-the-web))
- Why not `localStorage`: synchronous, 5–10MB cap, blocks the main thread, not partitioned the way you'd want — IndexedDB is strictly better here.
- Browser support for IndexedDB is universal; the one well-known wart is Firefox's Private Browsing mode, which we don't care about for demo. ([web.dev: Storage for the web](https://web.dev/articles/storage-for-the-web))

**Cross-platform "local tool" abstraction** — this is the concrete payoff of the shared dispatcher:

```ts
// packages/dispatcher/src/storage.ts
export interface LocalStore {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T): Promise<void>;
}
```
- RN implements this with `AsyncStorage` or `expo-file-system`.
- Desktop implements this with `idb-keyval` directly:
  ```ts
  import { get, set } from 'idb-keyval';
  export const webStore: LocalStore = { get, set };
  ```

### UI framework choice (R-19, R-20, R-21)

Pick **shadcn/ui + Tailwind** and move on.

- Makers Den's 2025 comparison puts shadcn as the default for new Next.js App Router projects, with Mantine as the strongest alternative when you want "batteries-included" forms. ([Makers Den: React UI libraries in 2025](https://makersden.io/blog/react-ui-libs-2025-comparing-shadcn-radix-mantine-mui-chakra), [Subframe: Mantine vs Shadcn](https://www.subframe.com/tips/mantine-vs-shadcn))
- Dissenters exist — [Why I Chose Mantine Over shadcn for Every Dashboard Project](https://dev.to/devforgedev/why-i-chose-mantine-over-shadcnui-for-every-dashboard-project-5fd0) is worth a read if you prefer more-batteries-less-copy-paste. For three pages in 48h though, the shadcn dashboard starter + a dropped-in Timeline block will beat building forms from scratch in Mantine.
- Chakra: slower runtime (CSS-in-JS), less momentum in 2025–2026. Skip.

### Recommended starter template

Fork [`Kiranism/next-shadcn-dashboard-starter`](https://github.com/Kiranism/next-shadcn-dashboard-starter) — Next 16 + shadcn + Tailwind, auth-less layout shell, sidebar, data-table examples. Delete auth pages, point routes at our API. Delta from empty repo to Tool Config page in < 1 hour.

### Risks I'd flag to TL

1. **If anyone puts `react-native` (not `react-native-web`, the real thing) in the shared package, Next.js will die.** Lint rule: forbid `react-native` and `@react-native/*` imports in `packages/dispatcher`.
2. **Browser MediaRecorder chunking granularity.** 500ms chunks + cloud STT round-trip is ~800ms end-to-end. The PRD wants "~1s" (R-03/R-04 acceptance). This is cutting it close. If STT is too slow, drop chunking to 250ms or switch to a streaming STT endpoint (WebSocket). Whisper HTTP will not hit 1s on realistic CPUs; budget for Deepgram/ElevenLabs as fallback if `/infer/stt` is too slow.
3. **Same-origin deployment for demo.** Don't let desktop + dashboard drift onto different hosts. Easier: one Next.js repo, two route groups (`(desktop)` and `(dashboard)`), one `npm run dev`.
4. **Safari quirks.** `MediaRecorder` on Safari supports only `audio/mp4` (not `audio/webm`) — feature-detect with `MediaRecorder.isTypeSupported` and pick accordingly. Test the desktop client in Safari before Sunday.

Sources:
- [Vite vs Next.js: Complete Comparison for React Developers (2026)](https://designrevision.com/blog/vite-vs-nextjs)
- [Next.js vs Vite in 2026: What you should actually use](https://dev.to/apollo_ag/nextjs-vs-vite-in-2026-what-you-should-actually-use-138m)
- [Reflecting on Code Sharing Between React and React Native](https://matthewwolfe.github.io/blog/code-sharing-react-and-react-native)
- [Expo monorepos guide](https://docs.expo.dev/guides/monorepos/)
- [byCedric/expo-monorepo-example](https://github.com/byCedric/expo-monorepo-example)
- [Callstack: React Native Monorepo With pnpm Workspaces](https://www.callstack.com/blog/react-native-monorepo-with-pnpm-workspaces)
- [2025 Monorepo That Actually Scales: Turborepo + PNPM for Next.js + React Native](https://medium.com/@TheblogStacker/2025-monorepo-that-actually-scales-turborepo-pnpm-for-next-js-ab4492fbde2a)
- [Yogendra84/next-expo-monorepo](https://github.com/Yogendra84/next-expo-monorepo)
- [zpsceo/sega-monorepo (Expo 53 + Next 15 + shadcn starter)](https://github.com/zpsceo/sega-monorepo)
- [Solito 5 blog](https://dev.to/redbar0n/solito-5-is-now-web-first-but-still-unifies-nextjs-and-react-native-2lek)
- [Solito docs](https://solito.dev/)
- [Callstack Solito 5 event recap](https://www.callstack.com/events/exploring-solito-5-building-cross-platform-apps-with-react-and-react-native)
- [ecklf: React Native + Next.js Monorepo](https://ecklf.com/blog/rn-monorepo)
- [DEV: React Native, pnpm, and Monorepos — Dependency Hoisting](https://dev.to/heyradcode/react-native-pnpm-and-monorepos-a-dependency-hoisting-journey-5809)
- [Metro symlink issue #1042](https://github.com/facebook/metro/issues/1042)
- [web.dev: Storage for the web](https://web.dev/articles/storage-for-the-web)
- [MDN: Origin private file system](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system)
- [MDN: IndexedDB API](https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API)
- [RxDB: LocalStorage vs IndexedDB vs OPFS vs sqlite-wasm](https://rxdb.info/articles/localstorage-indexeddb-cookies-opfs-sqlite-wasm.html)
- [PowerSync: state of SQLite persistence on the web, Nov 2025](https://www.powersync.com/blog/sqlite-persistence-on-the-web)
- [npm-compare: dexie vs idb-keyval vs localforage](https://npm-compare.com/dexie,idb-keyval,localforage)
- [paultman: Best wrapper for IndexedDB](https://paultman.wordpress.com/2021/09/07/best-library-for-indexeddb-localforage-idb-keyval-or-idb/)
- [Makers Den: React UI libraries in 2025](https://makersden.io/blog/react-ui-libs-2025-comparing-shadcn-radix-mantine-mui-chakra)
- [Subframe: Mantine vs Shadcn](https://www.subframe.com/tips/mantine-vs-shadcn)
- [DEV: Why I Chose Mantine Over shadcn/ui for Every Dashboard Project](https://dev.to/devforgedev/why-i-chose-mantine-over-shadcnui-for-every-dashboard-project-5fd0)
- [shadcn/ui dashboard example](https://ui.shadcn.com/examples/dashboard)
- [Kiranism/next-shadcn-dashboard-starter](https://github.com/Kiranism/next-shadcn-dashboard-starter)
- [Vercel's Next.js + shadcn admin dashboard template](https://vercel.com/templates/next.js/next-js-and-shadcn-ui-admin-dashboard)
- [Shadcn Timeline block](https://www.shadcn.io/template/timdehof-shadcn-timeline)
- [Shadcn Data Table Components](https://shadcnspace.com/blocks/dashboard-ui/tables)
- [Stackfive: Peer-to-peer video call with Next.js, Socket.io and Native WebRTC APIs](https://www.stackfive.io/work/webrtc/peer-to-peer-video-call-with-next-js-socket-io-and-native-webrtc-apis)
- [Google: Real time communication with WebRTC codelab](https://codelabs.developers.google.com/codelabs/webrtc-web/)
- [Mux: The state of going live from a browser](https://www.mux.com/blog/the-state-of-going-live-from-a-browser)
- [Next.js: Server and Client Components](https://nextjs.org/docs/app/getting-started/server-and-client-components)
- [DEV: Stop "Window Is Not Defined" in Next.js (2025)](https://dev.to/devin-rosario/stop-window-is-not-defined-in-nextjs-2025-394j)
- [Medium: Next JS ReferenceError Navigator not defined](https://medium.com/@cdtech1628/next-js-referenceerror-navigator-not-defined-4e21cdcbbd4b)
- [Medium: Next.js Hydration Errors in 2026](https://medium.com/@blogs-world/next-js-hydration-errors-in-2026-the-real-causes-fixes-and-prevention-checklist-4a8304d53702)
- [Vercel: AI SDK 5 blog](https://vercel.com/blog/ai-sdk-5)
- [AI SDK UI: useChat](https://ai-sdk.dev/docs/reference/ai-sdk-ui/use-chat)
- [AI SDK: Chatbot Tool Usage](https://sdk.vercel.ai/docs/ai-sdk-ui/chatbot-with-tool-calling)
- [Vercel AI SDK tool-use academy](https://vercel.com/academy/ai-sdk/tool-use)
- [langchain-ai/agent-chat-ui](https://github.com/langchain-ai/agent-chat-ui)
- [LangChain docs: Agent Chat UI](https://docs.langchain.com/oss/python/langchain/ui)
- [Sudarshan Koirala: Agent Chat UI walkthrough](https://medium.com/@sudarshan-koirala/agent-chat-ui-68b693178295)
- [Arun Chalise: Build your own AI ChatBot for a LangGraph Agent using shadcn/UI](https://chalise-arun.medium.com/build-your-own-ai-chatbot-for-a-langgraph-agent-in-minutes-using-shadcn-ui-61b8c5c6b92a)
