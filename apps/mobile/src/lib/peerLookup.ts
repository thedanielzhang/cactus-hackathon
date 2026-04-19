/**
 * Resolve a peer's `display_name` for the in-call header (R-17).
 *
 * Calls `GET /users/:peerId` against the WS-04 REST surface (msw stub
 * during regression, real FastAPI at demo time) and parses the response
 * through the WS-00 `UserOutSchema`. Returns the display name on
 * success, `null` on 404 or any other error — the caller falls back to
 * the bare `peerId` which keeps the header readable even when the
 * backend is unreachable.
 *
 * Base URL: `process.env.EXPO_PUBLIC_API_BASE` if set, else relative
 * (msw intercepts wildcard routes matching /users/:peerId).
 */

import { UserOutSchema, type UserOut } from "@cactus/api-types";

function apiBase(): string {
  const env = (globalThis as { process?: { env?: { EXPO_PUBLIC_API_BASE?: string } } }).process
    ?.env?.EXPO_PUBLIC_API_BASE;
  return env ?? "";
}

export async function fetchPeer(peerId: string): Promise<UserOut | null> {
  try {
    const res = await fetch(`${apiBase()}/users/${encodeURIComponent(peerId)}`);
    if (!res.ok) return null;
    const body = await res.json();
    const parsed = UserOutSchema.safeParse(body);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function fetchPeerDisplayName(peerId: string): Promise<string | null> {
  const u = await fetchPeer(peerId);
  return u?.display_name ?? null;
}
