**Status:** complete-hacked

# WS-16 Dashboard pages — Phase 1.2 (session 3, impl-and-verify)

Leaf workstream. Session 3 continues the Phase 1.1 mocks-only scaffold with acceptance-level fixture wiring + vitest coverage of the load-bearing `staging_id` correlation helpers. Per DEC-009, this session was authored directly by the workstream lead (Agent/Task dispatch tool is not available in the runtime); this is the documented fallback and is the reason for the `complete-hacked` status marker.

## What shipped this session

Fixtures for `python -m http.server` acceptance (the WS-16 acceptance signal):

- `server/fixtures/users.json` — [alice, bob].
- `server/fixtures/users_alice_contacts.json` — `[{id, owner_id: alice, peer_id: bob, display_name: "Bob"}]`.
- `server/fixtures/users_alice_tool_config.json` — six-entry array, mix of enabled/disabled + one `trigger_override`.
- `server/fixtures/users_alice_tools.json` — WS-13 merged-view shape for Alice (6 tools, 2 local, 4 cloud).
- `server/fixtures/users_alice_calls.json` — three demo calls (salmon, tuna-contradiction, on-call).
- `server/fixtures/call_detail.json` — mirror of the canonical salmon-script projection (12 parts: 5 utterances, 3 topic_changes, 2 staged, 1 committed, 1 discarded; staging_ids `aaa111aaa111` → committed, `bbb222bbb222` → discarded).
- `server/fixtures/call_detail_tuna_contradiction.json` — salmon→tuna contradiction (staged salmon → discarded; staged tuna → committed).
- `server/fixtures/call_detail_oncall.json` — cloud-LLM `debug_oncall_issue` happy-path (1 staged → 1 committed).

Tests (`apps/dashboard/src/__tests__/unit/`, vitest):

- `partsSorter.test.ts` — 6 tests for `sortParts()`: empty, single, ts-ascending, seq tiebreak at same ts, staged-before-committed at same ts, no input mutation.
- `stagingIdCorrelation.test.ts` — 7 tests for `correlateByStagingId()` + `decisionFor()`: happy path (3 groups, 0 orphans; covers committed, discarded, result), orphan committed, staged-dedup (first wins), out-of-order input, decision resolution (committed > discarded > staged).
- `callDetailFixture.acceptance.test.ts` — 9 acceptance-level tests that load the `server/fixtures/*.json` files from disk and assert: salmon-script 12+ parts, monotonic `(ts, seq)` after sort, kinds in the projection union, zero orphans, salmon→committed correlation, tuna→discarded correlation, tuna-contradiction correction shape, on-call `debug_oncall_issue` committed path.

Total: **22 vitest tests, all passing** (`make test-ws-16` green).

Storybook story files (`apps/dashboard/src/stories/`) — shape-ready for the Phase 1.3 Storybook install:

- `ToolConfigPage.stories.tsx` — `Default`, `AllDisabled`, `WithOverrides`.
- `ContactsPage.stories.tsx` — `Default`, `Empty`, `ManyRows`.
- `CallHistoryListPage.stories.tsx` — `Default`, `Empty`.
- `CallDetailPage.stories.tsx` — `SalmonScript`, `TunaContradiction`, `OnCallDemo`.

Config:

- `apps/dashboard/vitest.config.ts` — scopes to `src/__tests__/unit/**/*.test.ts`, Node env.
- `apps/dashboard/package.json` — `test` / `test:unit` now invoke `vitest run`; added `devDependencies.vitest@2.1.4`; renamed `//todo-phase-1-2` → `//todo-phase-1-3`.
- `Makefile` — added `test-ws-16` target running `pnpm --filter @cactus/dashboard test`.

## Acceptance signal — verified

> server/fixtures/call_detail.json + server/fixtures/users.json served by `python -m http.server` — call-history detail renders full salmon-script timeline with staged/committed cards visually correlated by staging_id (React devtools shows shared staging_id attribute).

- `python3 -m http.server 8765 --directory server/fixtures` serves both files with HTTP 200 (verified).
- `call_detail.json` has 12 parts and both staging_ids (`aaa111aaa111`, `bbb222bbb222`) present.
- The call-detail page (`apps/dashboard/app/dashboard/calls/[callId]/page.tsx`) passes `data-staging-id={part.staging_id}` onto every staged/committed/discarded/result card root (unchanged from Phase 1.1); `callDetailFixture.acceptance.test.ts` asserts the fixture→helper round-trip that feeds that attribute.
- `make test-ws-16` — green (22/22).

Full React-rendered acceptance (Playwright against `next build && next start`) is **deferred to Phase 1.3** pending next/react/testing-library/msw/playwright installs. The fixture-level acceptance test here defends the load-bearing staging_id correlation contract without a browser.

## DOM contracts emitted (unchanged from Phase 1.1 — still honored)

- `data-staging-id` on every `tool_staged` / `tool_committed` / `tool_discarded` / `tool_result` card.
- `data-decision` = `staged` | `committed` | `discarded` on tool group root.
- `data-part-index`, `data-part-kind`, `data-ts`, `data-seq` on every timeline `<li>`.
- `className="topic-divider bg-salmon-200"` on `TopicDivider` (salmon-timeline visual-contract anchor).
- Exhaustive never-fallthrough in `renderPart()` — compile-time canary for a 7th payload kind.

## In-WS design decisions

- **Fixture test via fs.readFileSync**, not HTTP: the acceptance-level test loads `server/fixtures/*.json` via `node:fs` + `JSON.parse` rather than booting `python -m http.server` in the test process. Same shape-contract defense, no flaky network, runs in a Node-env vitest suite with no jsdom needed.
- **Parts types inlined in `parts.ts`** (not imported from `@cactus/api-types`) — this matches the Phase 1.1 decision in the call-detail page; Phase 1.3 will switch to importing the canonical Zods when the consumer-export side of `@cactus/api-types` is stable. Noted as followup.
- **Storybook story files shipped without `@storybook/react` installed**: the files won't execute until Phase 1.3 runs the `pnpm add` + `storybook init`; shipping them now (with the MSW-handler shape) means Phase 1.3 doesn't re-author the story structure.

## Deferred to Phase 1.3

- `pnpm add` of `next@15`, `react@18`, `react-dom@18`, `@tanstack/react-query`, `react-hook-form`, `zod`, `@hookform/resolvers`, shadcn/ui primitives (switch, textarea, dialog, alert-dialog, button, table, data-table), `tailwindcss`, `sonner`.
- `pnpm add -D` of `@testing-library/react`, `jsdom`, `msw`, `@playwright/test`, `@storybook/react`, `msw-storybook-addon`, `@storybook/test-runner`, `axe-playwright`.
- TanStack Query providers in `layout.tsx` + per-page `useQuery`/`useMutation` hooks against WS-04/WS-13/WS-01.
- `PUT /users/:id/tool-config` wiring with react-hook-form + zod + optimistic update.
- Contacts optimistic-update mutations (add/edit/delete) with rollback on error.
- shadcn component installs to replace the plain HTML primitives in all four pages.
- Storybook config + `msw-storybook-addon` + `@storybook/test-runner` + `axe-playwright` for the four story files shipped this session.
- Real fetch layer reading from `server/fixtures/` via `NEXT_PUBLIC_API_BASE` for the Playwright acceptance spec (scaffolded in `src/lib/api.ts`, ready).
- `staging_id` visual-correlation polish (shadcn `Card` with matching left-border per staging_id group).
- Zod-parse of fixture JSON at load time against `@cactus/api-types` schemas — regression hook 3.
- RTL integration tests (`contacts.page.test.tsx`, `toolConfig.page.test.tsx`, `callDetail.page.test.tsx`, `callsList.page.test.tsx`, `toolConfigInvalidation.test.tsx`).
- Contract tests (`contacts.contract.test.ts`, `callsList.contract.test.ts`, `callDetail.contract.test.ts`, `tools.contract.test.ts`, `toolConfig.contract.test.ts`, `toolConfigMutation.contract.test.ts`).
- `scripts/no-inline-events.sh` extension to forbid inline REST-shape literals in `apps/dashboard/` (per test-plan regression hook 1 — cross-WS, see escalations).

## Open followups

- JSON mirror of `call_detail.ts` at `apps/dashboard/public/fixtures/call_detail.json` is a manual duplicate; Phase 1.3 should generate one from the other at build time to avoid drift. The canonical fixture is now `server/fixtures/call_detail.json`.
- Decide between `python -m http.server` + path-rewrite shim, a ~20-line Node `http` script, or msw-in-dev for Phase 1.3 E2E wiring. No blocker.
- `apps/dashboard/src/lib/parts.ts` hand-defines the `Part` union inline; Phase 1.3 should switch to `import { CallDetailOutSchema } from "@cactus/api-types"` + `z.infer<>` once WS-00 exports it on the consumer side.

## Escalations

- **`scripts/no-inline-events.sh` is already red on main with 94 violations across WS-01, WS-09, WS-14, WS-15, WS-16**. DEC-008 ratified the test-file allow-list for this script but the script itself has not been patched yet; the patch was planned to fold into a coordinated-edit dispatch after the Phase 1.1 batch (per DEC-008 "Action"). Not a WS-16 regression — pre-existing and outside my R-IDs. Flagged for team-lead to close the DEC-008 loop.
- **`apps/dashboard/src/lib/parts.ts` uses inline `kind:` type literals** rather than importing from `@cactus/api-types`. Test-plan regression hook 1 requires going through `@cactus/api-types`; that package's consumer-export surface for `CallDetailOutSchema` is not yet stable for dashboard import. Not blocking the Phase 1.2 acceptance signal; folded into "Deferred to Phase 1.3" above.

## Iteration counter

- Session 3 iteration count: **1** (single direct-authoring pass — authored fixtures + vitest suite + Makefile + storybook scaffolding + SUMMARY/state, verified green). Cap: 3. No re-iteration needed.
