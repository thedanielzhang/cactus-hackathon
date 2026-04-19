#!/usr/bin/env bash
# no-inline-events.sh — CI grep guarding the R-27 "single source of truth" invariant.
#
# Fails (exit 1) if any file outside the two canonical schema files
# contains a `kind: "<event-kind>"` inline object-literal for one of
# the 8 pinned event kinds. Every event-emitting / event-consuming
# surface must import from one of:
#   - cloud_server/events/schemas.py (Pydantic)
#   - packages/api-types/src/events.ts (Zod)
#
# Also allows the canonical fixture files and the TS discriminated
# union (which contains `z.literal("<kind>")` — a different pattern).
#
# Usage:
#   bash scripts/no-inline-events.sh
#
# Exits 0 if clean, 1 with offending file:line on violation.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

KINDS=(
  "utterance"
  "topic_changed"
  "tool_staged"
  "tool_committed"
  "tool_discarded"
  "tool_result"
  "call_started"
  "call_ended"
)

# Files we allow to contain inline `kind: "<k>"` — the canonical
# schemas themselves, the fixtures, and this script's own allow-list.
ALLOWED_PATHS=(
  "cloud_server/events/schemas.py"
  "cloud_server/events/__init__.py"
  "packages/api-types/src/events.ts"
  "packages/api-types/src/index.ts"
  "packages/api-types/fixtures/events.json"
  "packages/api-types/fixtures/staging_ids.json"
  "scripts/no-inline-events.sh"
  # Tests legitimately construct envelopes with `kind:` — they are
  # validating the schema, not skirting it. Allowed but kept small.
  "cloud_server/tests/test_schemas_round_trip.py"
  "packages/api-types/tests/schemas.test.ts"
  # WS-06 mock-contract fixture: pre-computed ToolStagedPayload arrays
  # keyed by salmon-script turn. Strict type (`ToolStagedPayload`)
  # forces the literal `kind: "tool_staged"` — same pattern as the
  # test envelopes above.
  "apps/mobile/src/lib/staging.fixtures.ts"
  # WS-06 fixture generator: emits `fixtures/events/*.jsonl` via
  # `EventEnvelope.model_dump_json()` on validated Pydantic envelopes.
  # The `kind="utterance"` literal is the constructor arg — same
  # legitimate-schema-construction exception as the tests above.
  "scripts/gen_fixtures_ws06.py"
  # WS-09 dispatcher envelope-factory: centralizes ToolResultPayload
  # + EventEnvelope construction so the rest of the dispatcher's
  # production code is literal-free. Mirrors the staging.fixtures.ts
  # pattern above — the `kind` literal is structurally required by
  # the Zod-discriminated union; concentrating it here lets the
  # rest of `packages/dispatcher/` stay clean.
  "packages/dispatcher/src/envelope-factory.ts"
  # WS-10 (R-09) on-device tool implementations: every tool's
  # `execute(...)` returns a `ToolResultPayload` whose `kind:"tool_result"`
  # literal is structurally required by the Zod-discriminated union.
  # `tools.ts` is the only producer; `executor.ts` wraps it for the
  # unknown-tool / execute-threw error paths. Same legitimate-schema-
  # construction exception as the staging.fixtures + dispatcher
  # envelope-factory entries above. WS-13 / WS-14 / WS-15 consume only
  # WS-00 schemas — they don't need this exception.
  "packages/local-tools/src/tools.ts"
  "packages/local-tools/src/executor.ts"
  # DEC-021 — legitimate producer/type-declaration allow-list. Agent-side
  # counterparts to the dispatcher's envelope-factory: these files are
  # either TS discriminated-union literal-type declarations or the
  # authoritative envelope producers for mobile/dashboard. Same
  # structurally-required `kind: "<k>"` literal pattern as the entries
  # above (staging.fixtures.ts, envelope-factory.ts, tools.ts, executor.ts).
  "apps/dashboard/src/lib/parts.ts"                      # DEC-021 — legitimate producer/type-declaration allow-list
  "apps/mobile/src/agent/pipeline.ts"                    # DEC-021 — legitimate producer/type-declaration allow-list
  "apps/mobile/src/agent/commit-loop.ts"                 # DEC-021 — legitimate producer/type-declaration allow-list
  "apps/mobile/src/lib/staging.ts"                       # DEC-021 — legitimate producer/type-declaration allow-list
)

# Prefer ripgrep (fast, respects .gitignore automatically); fall back to
# a POSIX `grep -rE`-driven scan that walks the repo by hand — this lets
# the script work pre-commit (untracked files included) in environments
# without rg, whereas `git grep` would only see tracked files.
HAS_RG=0
if command -v rg >/dev/null 2>&1; then
  HAS_RG=1
fi

# Also skip directories we don't own or that are vendored / generated,
# and skip Markdown files (prose planning docs) — they routinely quote
# event kinds in sentences, which is fine.
EXCLUDES=(
  ":!node_modules"
  ":!.git"
  ":!worklog"
  ":!dist"
  ":!build"
  ":!.next"
  ":!multi-agent-demo"
  ":!python-iriai-compose"
  ":!voice-agents-hack"
  ":!cactus"
  ":!fixtures"
  ":!*.md"
)

# Canonicalize allow list for membership test. Using a newline-delimited
# string + grep -Fx keeps us compatible with macOS's /bin/bash 3.2 which
# lacks associative arrays.
ALLOWED_LIST="$(printf '%s\n' "${ALLOWED_PATHS[@]}")"

is_allowed() {
  # $1: path to test.
  # Normalize leading "./" which ripgrep prepends.
  local path="${1#./}"
  printf '%s\n' "$ALLOWED_LIST" | grep -Fxq -- "$path"
}

violations=0
tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT

for k in "${KINDS[@]}"; do
  # Match: kind: "utterance"  OR  kind:"utterance"  (single or double quote, flexible spacing).
  # The regex is deliberately loose: `kind\s*:\s*["']<k>["']` — this is what an inline event
  # literal would look like in both TS and Python-style dict constructions.
  pattern="kind[[:space:]]*[:=][[:space:]]*[\"']${k}[\"']"
  if [ "$HAS_RG" -eq 1 ]; then
    # DEC-008: exclude test files. Test code legitimately constructs
    # envelopes with specific `kind: "<k>"` literals (that's what the
    # tests are validating). The script's intent is catching typos in
    # production code. Test-path shapes excluded:
    #   - any `tests/` or `__tests__/` path segment (directory glob)
    #   - Python `test_*.py` (pytest convention)
    #   - TS/TSX `*.test.ts` / `*.test.tsx` (Vitest / Jest)
    #   - TS/TSX `*.spec.ts` / `*.spec.tsx` (Playwright / Vitest)
    #   - top-level `testing/` and `fixtures/` dirs (already excluded
    #     below for `fixtures`; `testing` added for completeness).
    rg --no-heading --line-number --color=never --no-ignore-vcs \
      --glob '!node_modules' \
      --glob '!.git' \
      --glob '!worklog' \
      --glob '!dist' \
      --glob '!build' \
      --glob '!.next' \
      --glob '!storybook-static' \
      --glob '!__pycache__' \
      --glob '!multi-agent-demo' \
      --glob '!python-iriai-compose' \
      --glob '!voice-agents-hack' \
      --glob '!cactus' \
      --glob '!fixtures' \
      --glob '!testing' \
      --glob '!tests' \
      --glob '!__tests__' \
      --glob '!test_*.py' \
      --glob '!*.test.ts' \
      --glob '!*.test.tsx' \
      --glob '!*.spec.ts' \
      --glob '!*.spec.tsx' \
      --glob '!*.md' \
      --glob '!*.pyc' \
      -e "$pattern" . >"$tmp" 2>/dev/null || true
  else
    # POSIX fallback. `grep -rE` with per-directory excludes. `grep`'s
    # --exclude-dir takes one dir at a time; chain them.
    # `-I` skips binary files (like .pyc bytecode) that happen to contain
    # the pattern — we only care about source-file violations.
    # DEC-008: see rg branch above — same test-file exclusions, expressed
    # as --exclude-dir (for tests/__tests__/testing path segments) and
    # --exclude (for filename patterns).
    grep -rnEI \
      --exclude-dir=node_modules \
      --exclude-dir=.git \
      --exclude-dir=worklog \
      --exclude-dir=dist \
      --exclude-dir=build \
      --exclude-dir=.next \
      --exclude-dir=storybook-static \
      --exclude-dir=__pycache__ \
      --exclude-dir=multi-agent-demo \
      --exclude-dir=python-iriai-compose \
      --exclude-dir=voice-agents-hack \
      --exclude-dir=cactus \
      --exclude-dir=fixtures \
      --exclude-dir=testing \
      --exclude-dir=tests \
      --exclude-dir=__tests__ \
      --exclude='test_*.py' \
      --exclude='*.test.ts' \
      --exclude='*.test.tsx' \
      --exclude='*.spec.ts' \
      --exclude='*.spec.tsx' \
      --exclude='*.md' \
      --exclude='*.pyc' \
      -e "$pattern" . >"$tmp" 2>/dev/null || true
  fi

  while IFS= read -r line; do
    [ -z "$line" ] && continue
    # line is "<path>:<lineno>:<match>"
    file="${line%%:*}"
    if is_allowed "$file"; then
      continue
    fi
    echo "no-inline-events: forbidden inline kind literal for '${k}':" >&2
    echo "  $line" >&2
    violations=$((violations + 1))
  done <"$tmp"
done

if [ "$violations" -gt 0 ]; then
  echo "" >&2
  echo "Found $violations inline event-kind literal(s) outside canonical schema files." >&2
  echo "Import from cloud_server.events.schemas (Python) or" >&2
  echo "@cactus/api-types (TS) instead of inlining \`kind: \"...\"\`." >&2
  exit 1
fi

echo "no-inline-events: clean."
exit 0
