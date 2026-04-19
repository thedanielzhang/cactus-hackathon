# Test plan — Workstream WS-16 Dashboard pages

## Workstream summary

WS-16 is the **Next.js dashboard** workstream: three pages built on shadcn/ui + Tailwind + TanStack Query, forked from `Kiranism/next-shadcn-dashboard-starter`, covering PRD R-19 (tool-config), R-20 (contacts), R-21 (call history + per-call detail).

- **R-19** `/dashboard/users/[userId]/tools` — shadcn `<Switch>` + `<Textarea>` per tool; single Save → `PUT /users/:id/tool-config`. Uses react-hook-form + zod.
- **R-20** `/dashboard/users/[userId]/contacts` — shadcn `<DataTable>` (TanStack Table) + `<Dialog>` for add/edit. Optimistic updates via TanStack Query.
- **R-21** `/dashboard/users/[userId]/calls` list + `/calls/[callId]` detail. Detail renders a flat `parts[]` array sorted by `(ts, seq)`, correlating `tool_staged` ↔ `tool_committed`/`tool_discarded`/`tool_result` via the R-27 `staging_id` (12-char sha256 prefix).

**Upstream producers WS-16 consumes:**
- **WS-00** — canonical Zod event + REST schemas from `packages/api-types`; `staging_id` helper.
- **WS-04** — `/users`, `/users/:id/contacts`, `/users/:id/tool-config`, `/users/:id/calls`, `/calls/:id` REST endpoints.
- **WS-13** — `/users/:id/tools` merged-view endpoint.
- **WS-01** — `/calls/:id` projections (`utterance | topic_changed | tool_staged | tool_committed | tool_discarded | tool_result`) rebuilt from the persistent event log.

**Leaf:** WS-16 has no downstream consumers. It has no mock contract to publish.

**Position on DAG:** CP1 needs contacts page only (depends on WS-04 contacts REST). CP3 needs tool-config + call-history (depends on WS-13 and WS-01 projection shape).

**Key load-bearing claims tests must defend:**
1. The call-history detail page correctly groups `tool_staged ↔ tool_committed/discarded/result` by `staging_id` — the reviewer flagged this as the demo-critical correlation to verify **in the DOM** (not visually).
2. The `parts[]` sorter is stable across same-millisecond events (must sort by `(ts, seq)`, not `ts` alone).
3. When WS-04 contact/call shape drifts or WS-01 projection output drifts, WS-16 tests fail loudly — schemas from `packages/api-types` are the single source of truth and we contract-test against them.

**Test stack:** Vitest + React Testing Library + jsdom for unit/integration, msw for REST stubbing, Zod parse for contract, Playwright against `python -m http.server` serving fixture JSON for acceptance, Storybook test-runner for snapshot/a11y.

---

## Unit tests

**File locations:** `apps/dashboard/src/__tests__/unit/` — pure TS, no React, no network.

### 1. shadcn DataTable column renderers (R-20, R-21)

- `contacts.columns.test.ts` — instantiate each `ColumnDef<Contact>['cell']` renderer with a synthetic `{row: {original: {...}}}`; assert the returned ReactElement's children equal expected. Cover `name`, `peer_user_id`, `actions` columns.
- `calls.columns.test.ts` — same for the calls list DataTable: `caller`, `callee`, `started_at` (asserts ISO → human format via the project's `formatDuration` / `formatRelativeTime` helpers), `duration` (seconds → `mm:ss`), `toolsFired` (counts `tool_committed` parts).
- **Assertion style:** pure JSX equality on `.type`, `.props.children`. No `render()` needed for column unit tests; treats them as pure data→JSX mappers.
- **What breaks this test on purpose:** renaming a column accessor key without updating the test. This catches typo drift between `apps/dashboard` and `packages/api-types`.

### 2. `parts[]` sorter (R-21)

- `partsSorter.test.ts` — the load-bearing fixture-driven test for the detail page:
  - **Input:** an unsorted array of synthetic events spanning all six kinds, with deliberately repeated `ts` values differing only by `seq`.
  - **Output:** exact ordering `ts ASC, then seq ASC`.
  - Subcases: (a) empty array → `[]`; (b) single element; (c) all same `ts`, increasing `seq`; (d) ISO timestamp vs epoch ms — pick one and enforce; (e) a `tool_staged` + `tool_committed` at same `ts` but `committed.seq > staged.seq` must render staged before committed.
- **Regression bite:** if WS-01 ever stops emitting monotonic `seq`, this test starts flaking. That's intentional — it is the canary.

### 3. `staging_id` correlation logic (R-21)

- `stagingIdCorrelation.test.ts` — the pure function `correlateByStagingId(parts: Part[]): CorrelatedPart[]`:
  - Input fixture: three `tool_staged` (staging_ids `aaa111`, `bbb222`, `ccc333`), two `tool_committed` (matching `aaa111`, `bbb222`), one `tool_discarded` (matching `ccc333`), one `tool_result` (matching `aaa111`).
  - Expected output: three `CorrelatedPart` records — `aaa111 {staged, committed, result}`, `bbb222 {staged, committed}`, `ccc333 {staged, discarded}`.
  - **Edge case 1:** orphan `tool_committed` with no prior `tool_staged` → surfaced in `orphans` bucket, not silently dropped.
  - **Edge case 2:** duplicate `tool_staged` with same staging_id → dedup to the first; WS-09 dispatcher is supposed to dedup upstream, but we don't trust it.
  - **Edge case 3:** `tool_result` arrives before `tool_committed` in the array (out-of-order) → correlation still works; sorting is the caller's job.
- This is the single most demo-critical piece of WS-16 logic; budget three assertions per edge case.

### 4. Fixture helpers

- `makeStagingId.test.ts` — round-trip the WS-00 `makeStagingId(call_id, topic_id, tool, args)` helper against a golden vector from `packages/api-types/fixtures/events.json`. Asserts the 12-char sha256 prefix matches byte-for-byte. This is technically a WS-00 test, but WS-16 re-imports it and must smoke-check the import.

---

## Contract tests

**File locations:** `apps/dashboard/src/__tests__/contract/` — msw-stubbed REST returning fixture JSON, then parsed by the WS-00 Zod schemas. **WS-16 is a consumer only.**

### 1. `GET /users/:id/contacts` (WS-04 → WS-16)

- `contacts.contract.test.ts` — msw returns `server/fixtures/users_alice_contacts.json`; the dashboard's fetch layer runs, then the response is parsed with `ContactOutSchema.array().parse(...)` from `@cactus/api-types`. If WS-04 changes the shape (e.g., renames `peer_user_id` to `peer_id`), the Zod parse throws and the test fails.
- Assert exact shape: `{id: string, owner_id: string, peer_id: string, display_name: string}`.
- **Why:** this is the regression hook. WS-04 is upstream; its shape drift must break us first, not reach the UI.

### 2. `GET /users/:id/tool-config` (WS-04 → WS-16)

- `toolConfig.contract.test.ts` — fixture `server/fixtures/users_alice_tool_config.json`; parse with `UserToolConfigOutSchema.array().parse(...)`.
- Assert: `{user_id, tool_name, enabled: boolean, trigger_override: string | null}`.

### 3. `GET /users/:id/tools` (WS-13 → WS-16 merged view)

- `tools.contract.test.ts` — fixture with all six hackathon tools (2 local, 4 cloud). Parse with `ToolCatalogEntrySchema.array().parse(...)`.
- Assert: `{name, kind: "local" | "cloud", description, args_schema: JSONSchemaObject, enabled: boolean}`.
- **Trap:** WS-13 could emit `trigger_description` vs `description`; the contract test pins our expected name.

### 4. `GET /users/:id/calls` (WS-04 → WS-16)

- `callsList.contract.test.ts` — fixture `server/fixtures/users_alice_calls.json`. Parse with `CallSummaryOutSchema.array().parse(...)`.
- Assert: `{id, caller_id, callee_id, started_at, ended_at: string | null, status: "ringing" | "connected" | "ended" | "failed", duration_seconds: number | null}`.

### 5. `GET /calls/:id` (WS-01 projections → WS-16)

- `callDetail.contract.test.ts` — fixture `server/fixtures/call_detail.json`; parse with `CallDetailOutSchema.parse(...)`, which internally discriminates the `parts[]` array on `kind` against the eight WS-00 payload Zods (`UtterancePayload`, `TopicChangedPayload`, `ToolStagedPayload`, `ToolCommittedPayload`, `ToolDiscardedPayload`, `ToolResultPayload`, `CallStartedPayload`, `CallEndedPayload`).
- **Regression hook bite:** if WS-01 changes the projection output (e.g., stops emitting `seq`, renames `staging_id`, drops `topic_changed` from the stream), this test fails before anything renders.
- Additional assertion: `parts.every(p => typeof p.seq === "number" && typeof p.ts === "string")` — enforces the ordering fields we depend on.
- Additional assertion: every `tool_committed` / `tool_discarded` / `tool_result` has a `staging_id` that appears on at least one `tool_staged`. Orphans are caught here, not in production.

### 6. `PUT /users/:id/tool-config` request shape (WS-16 → WS-04)

- `toolConfigMutation.contract.test.ts` — RTL `userEvent` drives the form; msw intercepts the PUT; we parse the **request body** with `UserToolConfigInSchema.array().parse(...)`. If our form ever submits a stray field or the wrong shape, this catches it before it reaches a real server.

---

## Mock contract

**WS-16 is a leaf workstream.** It has no downstream consumers and publishes no interface to other workstreams. There is nothing to stub out for dependents.

The "fixtures" we consume (served by `python -m http.server` in acceptance tests) are **test artifacts**, not a mock contract — they are not imported by any other workstream's code.

---

## Integration tests

**File locations:** `apps/dashboard/src/__tests__/integration/` — RTL + jsdom + msw + fixtures. Renders real React components against msw-stubbed REST.

### 1. Contacts page CRUD (R-20)

- `contacts.page.test.tsx` — mount `<ContactsPage userId="alice" />` inside a test QueryClientProvider; msw serves `GET/POST/PUT/DELETE /users/alice/contacts`.
  - Assert rendered rows match fixture.
  - `userEvent.click` "Add contact", fill form, submit → msw sees a POST with the correct body; refetch shows the new row.
  - Delete via `<AlertDialog>` confirm → DELETE is sent; optimistic update removes the row; on msw returning 500, the row reappears (rollback).
- **jsdom only; no browser required.**

### 2. Tool-config page form submit (R-19)

- `toolConfig.page.test.tsx` — mount `<ToolConfigPage userId="alice" />`. Fixture has `check_local_inventory.enabled=true, log_purchase_to_sheet.enabled=false`.
  - Flip the `log_purchase_to_sheet` `<Switch>` on; edit `check_local_inventory.trigger_override` to `"when the user mentions a food item"`.
  - Click Save → intercept PUT body; assert it matches the expected `UserToolConfigInSchema` array with both mutations applied.
  - Simulate msw 500 → toast (sonner) fires with error message; form does not reset.

### 3. Call-history detail page — **the load-bearing WS-16 integration** (R-21)

- `callDetail.page.test.tsx` — mount `<CallDetailPage callId="demo_salmon_001" />`; msw serves `GET /calls/demo_salmon_001` with `server/fixtures/call_detail.json` (the full salmon-script fixture: 8 utterances, 3 topic transitions, 2 staged→committed, 1 staged→discarded, 2 tool_results).
  - **DOM correlation assertion (non-negotiable):** for each staged card in the DOM, query its `data-staging-id` attribute; assert there is exactly one committed-or-discarded card with the same `data-staging-id`. For the two committed ones, assert there is also exactly one result card with the same `data-staging-id`. This is the reviewer-flagged "verify by reading the DOM / React devtools that the staged and committed cards share the same `staging_id` attribute, not just looking visually matched."
  - **Ordering assertion:** grab every `[data-part-index]` in DOM order; read their `data-ts` and `data-seq` attributes; assert monotonic non-decreasing `(ts, seq)` tuple. Catches the `parts[]` sorter regressing in the rendering path.
  - **Salmon-timeline visual-contract assertion:** the Tailwind class `bg-salmon-200` (or whatever the project's salmon class is) is present on at least one topic divider. Confirms the "salmon timeline" visual contract from the workstream spec without asserting pixel layout.
  - **Contradiction variant:** a second fixture `call_detail_tuna_contradiction.json` encodes the salmon→tuna scenario (staged salmon then discarded, staged tuna then committed). Mount with this fixture; assert the discarded card has `data-decision="discarded"` and a visible reason text; the committed card has `data-decision="committed"` and a visible result text.

### 4. Call-list → call-detail navigation (R-21)

- `callsList.page.test.tsx` — mount `<CallsListPage userId="alice" />`; msw serves calls list. `userEvent.click` on a row → assert Next Router `push('/dashboard/users/alice/calls/demo_salmon_001')` was called (router mocked with `next/navigation` test helpers). Don't traverse into the detail page here — that's covered in test 3.

### 5. Tool-config mutation invalidates agent-prompt read (R-19, cross-page sanity)

- `toolConfigInvalidation.test.tsx` — after a PUT succeeds, the TanStack Query key `['user-tools', userId]` is invalidated; a subsequent `GET /users/alice/tools` refetch is observed on msw. Catches a common React-Query bug where mutations don't invalidate related queries.

---

## Acceptance test

**Autonomous only.** Playwright against `python -m http.server` serving fixture JSON, plus Storybook test-runner / snapshot for each page.

### 1. Playwright E2E against fixture server

**Setup** (`apps/dashboard/e2e/setup.ts`):
- Start `python -m http.server 8765 --directory server/fixtures` (or serve via a tiny script that routes `/users/alice/contacts` → `users_alice_contacts.json`, `/calls/:id` → `call_detail.json`, etc.). A rewrite layer mapping REST paths to static JSON files is the simplest shape; we use a ~20-line Node `http` script if `python -m http.server` can't do path rewrites alone.
- Point the dashboard's `NEXT_PUBLIC_API_BASE` env var at `http://localhost:8765`.
- `next build && next start` on port 3001; Playwright baseURL is `http://localhost:3001`.

**Specs** (`apps/dashboard/e2e/`):
- `contacts.spec.ts` — navigate to `/dashboard/users/alice/contacts`; assert `<table>` has at least two rows matching fixture names; add-contact dialog opens and closes on button click (no real POST since the fixture server is read-only).
- `toolConfig.spec.ts` — navigate to `/dashboard/users/alice/tools`; assert six rows (2 local, 4 cloud) with kind badges; assert Switch state reflects fixture `enabled` values.
- `callHistory.spec.ts` — navigate to `/dashboard/users/alice/calls`; assert list renders; click the salmon-demo row; on `/calls/demo_salmon_001`:
  - **Load-bearing check:** use `page.locator('[data-staging-id]')` to enumerate every staged/committed/discarded/result card; group by `data-staging-id`; assert at least one staging_id appears on both a `[data-part-kind="tool_staged"]` and a `[data-part-kind="tool_committed"]` card.
  - Assert the topic divider text contains one of `negotiating quantity` / `closing` / `introducing need` (from salmon-script fixture).
  - Screenshot the detail page to `e2e/__screenshots__/callDetail.png`; pixel diff against committed baseline (Playwright's `toHaveScreenshot` with threshold 0.02).

**No backend, no device, no microphone** — the test setup needs only Node, Python 3 (for the fixture server), and a Playwright browser.

### 2. Storybook snapshot + a11y

- One story per page, parameterized with fixture JSON via MSW addon (`msw-storybook-addon`):
  - `ContactsPage.stories.tsx` — `Default`, `Empty`, `ManyRows` (50 fixture contacts).
  - `ToolConfigPage.stories.tsx` — `Default`, `AllDisabled`, `WithOverrides`.
  - `CallHistoryListPage.stories.tsx` — `Default`, `Empty`.
  - `CallDetailPage.stories.tsx` — `SalmonScript`, `TunaContradiction`, `OnCallDemo` (the three demo fixtures).
- Run `@storybook/test-runner` in CI — this drives Playwright against every story, captures a DOM snapshot per story, and runs `axe-playwright` for a11y. No "visually inspect" step; pass/fail is deterministic.
- Chromatic integration is optional (paid); the test-runner covers the autonomy constraint without it.

---

## Regression hooks

The workstream spec's two non-negotiables reduce to "when upstream shape drifts, WS-16 fails." Concrete hook points:

### Hook 1 — WS-04 call/contact response shape change → WS-16 fails

- **Mechanism:** `packages/api-types` is the single source of truth; WS-04 and WS-16 both import from it. If WS-04 renames `display_name` → `name` on `ContactOut`, WS-04 must update `api-types`; when WS-04 does, **WS-16's contract tests** (`contacts.contract.test.ts`, `callsList.contract.test.ts`) fail because their fixture JSON no longer Zod-parses.
- **Enforcement:** the `scripts/no-inline-events.sh` CI grep from WS-00 is extended to forbid inline type literals for REST shapes in `apps/dashboard/` — every shape reference must go through `@cactus/api-types`.
- **Fixture freshness:** every fixture file (`server/fixtures/users_alice_contacts.json`, etc.) is Zod-parsed at test load time; stale fixtures fail alongside production code.

### Hook 2 — WS-01 projection output shape change → call-history detail fails

- **Mechanism:** WS-01's `build_transcript` / `build_tool_timeline` projections produce the `parts[]` consumed by `/calls/:id`. If WS-01 drops `seq`, renames `staging_id`, or changes `payload.kind` discriminator values, `callDetail.contract.test.ts` fails at Zod parse time; `callDetail.page.test.tsx` fails at the ordering / correlation assertions.
- **Explicit test:** `callDetail.contract.test.ts` does *not* only check that the overall response parses — it asserts the union-tagged `parts[].kind` values are exactly the expected set (`utterance | topic_changed | tool_staged | tool_committed | tool_discarded | tool_result`); a 7th kind without a schema update breaks the test.
- **Cross-workstream fixture:** `server/fixtures/call_detail.json` is the same fixture WS-15 uses for its CP3 stub (per plan.md Phase 0.6 / workstreams.md WS-06 `salmon.jsonl` deliverable). If WS-01's projection emits shapes that diverge from the fixture, BOTH WS-15 and WS-16 tests fail — a desired broad canary.

### Hook 3 — WS-00 schema changes propagate

- `@cactus/api-types` is a workspace package; any schema change forces a type re-check across the workspace. TypeScript's strict mode + Zod's inferred types ensure WS-16's TSX code won't compile if `UtterancePayload.speaker` gains a new enum variant we don't handle in the renderer's switch/exhaustive-match.
- Add `exhaustive-switch.test.ts` — calls the `renderPart(part)` dispatcher with a fixture covering every `kind`; the function uses TypeScript's `never` pattern; compilation fails if a new `kind` is added without a branch. The test itself only needs to compile + run once.

### Hook 4 — WS-13 tool-catalog entry shape change

- `tools.contract.test.ts` pins the merged-view endpoint shape. If WS-13 adds a required field (e.g., `category: "productivity"`), the Zod schema update propagates and any fixture lacking that field fails parse — forcing WS-16 to update its renderer.

---

## Autonomy notes

**Zero human eyeballs required for any test above.** All assertions are deterministic DOM attributes, Zod parse success/failure, or committed snapshot diffs with threshold gates.

**Fixture file paths (committed to the repo):**
- `server/fixtures/call_detail.json` — salmon-script full event list (utterances + topic_changes + staged/committed/discarded/result), ~30 entries, `seq` monotonic 1..N. Source of truth for integration test 3 and acceptance `callHistory.spec.ts`. **Shared with WS-15** per plan.md §0.6.
- `server/fixtures/call_detail_tuna_contradiction.json` — salmon→tuna contradiction variant; drives the discard path assertion.
- `server/fixtures/call_detail_oncall.json` — Demo B (on-call engineers) fixture; smaller, exercises the cloud LLM-reasoning tool path (R-12 `debug_oncall_issue`).
- `server/fixtures/users.json` — `[alice, bob]` minimal user list.
- `server/fixtures/users_alice_contacts.json` — `[{id, owner_id: alice, peer_id: bob, display_name: "Bob"}]`.
- `server/fixtures/users_alice_tool_config.json` — six-entry array with a mix of enabled/disabled and one trigger_override populated.
- `server/fixtures/users_alice_tools.json` — the WS-13 merged view for alice: six tools with metadata + `enabled` joined in.
- `server/fixtures/users_alice_calls.json` — three demo calls (salmon, tuna-contradiction, on-call).
- `packages/api-types/fixtures/events.json` — WS-00-owned one-of-each event kind; imported by `callDetail.contract.test.ts` as a round-trip sanity.

**What runs where:**
- `pnpm --filter dashboard test:unit` — Vitest + jsdom, no network, no Playwright. Runs in < 5s.
- `pnpm --filter dashboard test:contract` — Vitest + msw + Zod. Depends only on committed fixtures.
- `pnpm --filter dashboard test:integration` — Vitest + RTL + msw + jsdom. Reads fixture JSON, mounts real React components, drives via `userEvent`.
- `pnpm --filter dashboard test:e2e` — Playwright; bootstraps `python -m http.server` (or equivalent Node rewrite script); `next build && next start`; runs specs; captures screenshots. **All in CI, no demo machine required.**
- `pnpm --filter dashboard storybook:test` — `@storybook/test-runner` + axe-playwright. Parallel to E2E; runs against storybook-static build.

**What does NOT run:**
- No real cloud server — every REST call is msw-stubbed or fixture-served.
- No real WebRTC / microphone / Cactus runtime — WS-16 never touches them.
- No iOS / React Native — dashboard is browser only.
- No Google API credentials — tool-config fixtures are static; no OAuth round-trips from WS-16.
- **No visual inspection step anywhere.** Every assertion is a deterministic value check or a threshold-gated screenshot diff.

**One watch-out the plan pins for the implementer:** the `data-staging-id` attribute must actually be emitted by the staged/committed/discarded/result card components. This is a new DOM contract WS-16 introduces for its own test suite; callers of `correlateByStagingId` set `data-staging-id={part.staging_id}` on the card's root element. If a future refactor drops this attribute, integration test 3 fails loudly — the attribute is a test-visible commitment, not a styling concern.
