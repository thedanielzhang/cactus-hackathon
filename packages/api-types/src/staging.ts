/**
 * `makeStagingId` — deterministic 12-hex correlation id for staged tool calls.
 *
 * `staging_id = sha256(call_id + "\0" + topic_id + "\0" + tool + "\0" + canonical_args_json)[:12]`
 *
 * Must be bit-identical to `cloud_server/events/staging.py:make_staging_id`.
 * The fixture `packages/api-types/fixtures/staging_ids.json` pins the
 * expected hex for a handful of tuples; both languages assert against
 * the same pins, catching any canonicalization drift.
 *
 * Uses Node's built-in `crypto.createHash('sha256')`. In browser code,
 * the `@cactus/api-types` package is consumed via the same source file;
 * if a browser bundle needs to call this, replace the import with
 * `crypto.subtle.digest("SHA-256", ...)` at the bundler layer. For
 * now, `makeStagingId` is invoked server-side (cloud_server tests) and
 * in node scripts (the roundtrip subprocess), never in the browser.
 */

import { createHash } from "node:crypto";

/**
 * Produce canonical JSON for a tool `args` object.
 *
 * Rules (must match `cloud_server/events/staging.canonical_args_json`):
 *  - Sort keys at every depth.
 *  - No whitespace.
 *  - `null` preserved as `null`.
 *  - Non-ASCII characters preserved as UTF-8 (NOT `\uXXXX`-escaped).
 *  - `null`/`undefined` input coerces to `{}`.
 */
export function canonicalArgsJson(args: Record<string, unknown> | null | undefined): string {
  const value = args ?? {};
  return canonicalStringify(value);
}

function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    // Primitives and null — defer to JSON.stringify.
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const parts = value.map((v) => canonicalStringify(v));
    return "[" + parts.join(",") + "]";
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const parts = keys.map(
    (k) => JSON.stringify(k) + ":" + canonicalStringify(obj[k])
  );
  return "{" + parts.join(",") + "}";
}

/**
 * Compute the 12-hex `staging_id` for a (call_id, topic_id, tool, args) tuple.
 */
export function makeStagingId(
  callId: string,
  topicId: string,
  tool: string,
  args: Record<string, unknown> | null | undefined
): string {
  const canonical = canonicalArgsJson(args);
  const material = `${callId}\u0000${topicId}\u0000${tool}\u0000${canonical}`;
  const hash = createHash("sha256").update(material, "utf8").digest("hex");
  return hash.slice(0, 12);
}
