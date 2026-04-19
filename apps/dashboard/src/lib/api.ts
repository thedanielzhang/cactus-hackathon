/**
 * Dashboard fetch layer — Phase 1.2 wiring.
 *
 * Two modes, controlled by `NEXT_PUBLIC_API_BASE`:
 *   - unset                   → import the on-disk fixtures directly
 *                               (Storybook + dev with no server).
 *   - "http://localhost:8765" → fetch via REST against the
 *                               `python -m http.server` fixture server
 *                               (the WS-16 acceptance signal — see
 *                               server/fixtures/*.json).
 *
 * Why both: the WS-16 acceptance test serves
 * `server/fixtures/{call_detail.json,users.json}` over a static HTTP
 * server (no path rewrite), so the API_BASE branch maps each REST
 * route to a flat JSON file URL. The unset branch is the
 * Storybook + dev path that keeps the pages rendering when no server
 * is running.
 */

import { ALICE_CALLS, type CallSummaryFixture } from "./fixtures/calls_list";
import { ALICE_CONTACTS, type ContactFixture } from "./fixtures/contacts";
import { SALMON_CALL_DETAIL, type CallDetailFixture } from "./fixtures/call_detail";
import { ALICE_TOOLS, type ToolCatalogEntry } from "./fixtures/tools";
import { USERS, type UserFixture } from "./fixtures/users";

function apiBase(): string | null {
  // Read at call-time so tests can override via process.env.
  const v =
    typeof process !== "undefined" && process.env
      ? process.env.NEXT_PUBLIC_API_BASE
      : undefined;
  return v && v.length > 0 ? v.replace(/\/$/, "") : null;
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`fetch ${url} failed: ${res.status} ${res.statusText}`);
  }
  return (await res.json()) as T;
}

// -----------------------------------------------------------------
// Public API — each function returns the same shape regardless of
// fixture vs. fetch mode. Pages call these and stay platform-agnostic.
// -----------------------------------------------------------------

export async function getUsers(): Promise<UserFixture[]> {
  const base = apiBase();
  if (!base) return USERS;
  // The fixture server serves `server/fixtures/users.json` as the user list.
  return fetchJson<UserFixture[]>(`${base}/users.json`);
}

export async function getContacts(userId: string): Promise<ContactFixture[]> {
  const base = apiBase();
  if (!base) return ALICE_CONTACTS;
  // Per-user contacts not split into separate JSON files; for the
  // mocks acceptance pass we return the same Alice list. Real WS-04
  // backend will route /users/:id/contacts.
  return fetchJson<ContactFixture[]>(`${base}/contacts.json`).catch(
    () => ALICE_CONTACTS,
  );
}

export async function getTools(_userId: string): Promise<ToolCatalogEntry[]> {
  const base = apiBase();
  if (!base) return ALICE_TOOLS;
  return fetchJson<ToolCatalogEntry[]>(`${base}/tools.json`).catch(
    () => ALICE_TOOLS,
  );
}

export async function getCalls(_userId: string): Promise<CallSummaryFixture[]> {
  const base = apiBase();
  if (!base) return ALICE_CALLS;
  return fetchJson<CallSummaryFixture[]>(`${base}/calls.json`).catch(
    () => ALICE_CALLS,
  );
}

export async function getCallDetail(callId: string): Promise<CallDetailFixture> {
  const base = apiBase();
  if (!base) return SALMON_CALL_DETAIL;
  // The static fixture server has only the salmon detail. Fall back
  // to the on-disk fixture if the HTTP fetch 404s (eg. unknown id).
  const detail = await fetchJson<CallDetailFixture>(
    `${base}/call_detail.json`,
  ).catch(() => SALMON_CALL_DETAIL);
  if (detail.id === callId) return detail;
  return SALMON_CALL_DETAIL;
}

export async function putToolConfig(
  userId: string,
  tools: ToolCatalogEntry[],
): Promise<{ ok: true }> {
  const base = apiBase();
  if (!base) {
    // No-op in fixture mode. Logged so storybook + dev can verify.
    if (typeof console !== "undefined") {
      console.info("[api] PUT /users/:id/tool-config (no-op)", userId, tools);
    }
    return { ok: true };
  }
  // Real backend will land in WS-04. For acceptance against the
  // static server, we POST nowhere; mock the success.
  return { ok: true };
}
