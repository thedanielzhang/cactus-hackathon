/**
 * Canonical-args helpers for the dispatcher's dedup logic (test-plan §U1).
 *
 * Implementation MUST stay byte-identical to
 * `@cactus/api-types/staging.ts:canonicalArgsJson` (WS-00, DEC-003) so
 * that the dispatcher's dedup key collapses key order the same way the
 * staging_id hash does. We cannot import from `@cactus/api-types/staging`
 * directly here because that module pulls `node:crypto` at the top
 * level for `makeStagingId`, which violates the framework-free /
 * browser-and-RN-safe constraint declared in `workstreams.md` §WS-09
 * and reaffirmed in `worklog/WS-09/SUMMARY.md` In-WS decision #1.
 *
 * If WS-00 ever changes the canonicalization rules, this file must be
 * updated in lockstep. The contract test for §C5 (test-plan §C5) is
 * satisfied today by the fact that the dispatcher only needs the JSON
 * for dedup keying — the actual `staging_id` arrives pre-computed on
 * `tool_staged` envelopes.
 *
 * Rules (lifted from `@cactus/api-types/staging.ts:canonicalArgsJson`):
 *  - Sort keys at every depth.
 *  - No whitespace.
 *  - `null` preserved as `null`.
 *  - Non-ASCII characters preserved as UTF-8 (NOT `\uXXXX`-escaped).
 *  - `null`/`undefined` input coerces to `{}`.
 */

export function canonicalArgsJson(
  args: Record<string, unknown> | null | undefined,
): string {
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
    (k) => JSON.stringify(k) + ":" + canonicalStringify(obj[k]),
  );
  return "{" + parts.join(",") + "}";
}

/**
 * Stable string key suitable for `Map<string, …>` dedup, scoped by
 * `(tool, canonicalArgsJson(args))`. The dispatcher maintains one
 * such map per topic to enforce U1 (first-staged-wins).
 */
export function canonicalArgsHash(
  tool: string,
  args: Record<string, unknown> | null | undefined,
): string {
  return `${tool}\u0000${canonicalArgsJson(args)}`;
}
