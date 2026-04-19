"use client";

/**
 * WS-15 TanStack Query hooks — contacts + tools.
 *
 * DEC-027 remediation: the previous mocks-only scaffold read fixtures
 * via direct named imports (`MOCK_CONTACTS`). Now each page goes through
 * `useQuery(...)` with a queryFn that returns the fixture asynchronously.
 * When WS-04's REST + WS-13's catalog endpoints land, only the queryFn
 * bodies change — the caller-side hook shape stays stable.
 *
 * The queryFn is exported so Playwright tests and future msw handlers
 * can override it without touching the component tree.
 */

import { useQuery } from "@tanstack/react-query";
import type { ContactOut } from "@cactus/api-types";
import { MOCK_CONTACTS, MOCK_TOOLS, type MockTool } from "../fixtures";

/**
 * Fetcher for the contacts list. Resolves the fixture synchronously
 * (wrapped in `Promise.resolve`) so we exercise the Suspense-style
 * loading transition through one microtask. A real implementation will
 * `fetch('/users/:id/contacts')` and Zod-parse the response.
 */
export async function fetchContacts(_userId: string): Promise<ContactOut[]> {
  // TODO (WS-04 wiring): replace with `fetch` + Zod parse.
  return Promise.resolve(MOCK_CONTACTS);
}

export function useContactsQuery(userId: string) {
  return useQuery({
    queryKey: ["contacts", userId],
    queryFn: () => fetchContacts(userId),
  });
}

export async function fetchTools(_userId: string): Promise<MockTool[]> {
  // TODO (WS-13 wiring): replace with `fetch` + Zod parse of the
  // merged-view catalog response.
  return Promise.resolve(MOCK_TOOLS);
}

export function useToolsQuery(userId: string) {
  return useQuery({
    queryKey: ["tools", userId],
    queryFn: () => fetchTools(userId),
  });
}
