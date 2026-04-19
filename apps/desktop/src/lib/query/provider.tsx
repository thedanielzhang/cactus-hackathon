"use client";

/**
 * WS-15 TanStack Query provider.
 *
 * DEC-027 remediation: the /contacts and /tools pages now read their
 * data through `useQuery(...)` (see `src/lib/query/hooks.ts`). This
 * provider is mounted at the root layout so every page gets a client.
 *
 * Keeping the `QueryClient` in a module-level singleton here (not inside
 * a `useState`) is deliberate — the WS-15 app is client-rendered (the
 * three pages each declare `"use client"`), and we want cache to persist
 * across same-session navigations. If server-side rendering is
 * introduced later, wrap in `useState(() => new QueryClient(...))` per
 * TanStack's Next.js guide.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

let _client: QueryClient | null = null;

function getClient(): QueryClient {
  if (_client) return _client;
  _client = new QueryClient({
    defaultOptions: {
      queries: {
        // Tests expect a deterministic, non-retrying client.
        retry: false,
        // Fixtures are stable; staleTime infinite avoids re-fetches
        // during jsdom test runs.
        staleTime: Infinity,
        refetchOnWindowFocus: false,
      },
    },
  });
  return _client;
}

export function QueryProvider({
  children,
}: {
  children: ReactNode;
}): JSX.Element {
  return (
    <QueryClientProvider client={getClient()}>{children}</QueryClientProvider>
  );
}

/**
 * Testing helper — build a fresh `QueryClient` bound to a test's
 * lifetime. Used by the U-1 / U-2 page tests to avoid the module-level
 * singleton leaking cache state across `describe` blocks.
 */
export function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Infinity, refetchOnWindowFocus: false },
    },
  });
}
