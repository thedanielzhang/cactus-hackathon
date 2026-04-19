/**
 * WS-04 contacts REST client (R-15).
 *
 * Pure async functions — no React. Keeps the screen components thin
 * and the unit tests fast (no rendering needed to test fetch wiring).
 *
 * Endpoints consumed (per workstreams.md §WS-04 + the published msw
 * handlers in `@cactus/api-types/msw`):
 *   - `GET  /users/:userId/contacts`           → `ContactOut[]`
 *   - `POST /users/:userId/contacts`           → `ContactOut` (201)
 *
 * Every response is parsed through the Zod schemas (`ContactOutSchema`
 * etc.) so a contract drift in WS-04 surfaces as a runtime error in
 * tests rather than silently corrupting screen state.
 */

import {
  ContactCreateSchema,
  ContactOutListSchema,
  ContactOutSchema,
  type ContactCreate,
  type ContactOut,
} from "@cactus/api-types";

function apiBase(): string {
  const env = (globalThis as { process?: { env?: { EXPO_PUBLIC_API_BASE?: string } } }).process
    ?.env?.EXPO_PUBLIC_API_BASE;
  return env ?? "";
}

export async function fetchContacts(userId: string): Promise<ContactOut[]> {
  const res = await fetch(`${apiBase()}/users/${encodeURIComponent(userId)}/contacts`);
  if (!res.ok) {
    throw new Error(`fetchContacts(${userId}) failed: ${res.status}`);
  }
  const body = await res.json();
  return ContactOutListSchema.parse(body);
}

export async function createContact(
  userId: string,
  input: ContactCreate,
): Promise<ContactOut> {
  // Validate the request body before sending so client-side bugs surface
  // as a Zod error rather than a 422 from the server.
  const validated = ContactCreateSchema.parse(input);
  const res = await fetch(`${apiBase()}/users/${encodeURIComponent(userId)}/contacts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(validated),
  });
  if (!res.ok) {
    throw new Error(`createContact(${userId}) failed: ${res.status}`);
  }
  const body = await res.json();
  return ContactOutSchema.parse(body);
}
