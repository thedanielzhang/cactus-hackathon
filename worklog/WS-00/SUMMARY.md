**Status:** complete

# WS-00 — Schema & contract backbone (R-27)

Day-0 root-of-DAG workstream. Pins the canonical event envelope + 8
payload schemas shared across Python (Pydantic) and TypeScript (Zod),
the `makeStagingId` helper, the day-0 pnpm workspace skeleton, and the
CI grep that enforces "no inline event kind literals outside the two
schema files."

## What shipped

### Canonical schemas (both languages)
- `cloud_server/events/schemas.py` — `EventEnvelope` + 8 payload
  Pydantic models (`UtterancePayload`, `TopicChangedPayload`,
  `ToolStagedPayload`, `ToolCommittedPayload`, `ToolDiscardedPayload`,
  `ToolResultPayload`, `CallStartedPayload`, `CallEndedPayload`).
  `ConfigDict(extra="forbid")` on every model. Discriminated union on
  envelope `kind`. `subject == kind` invariant enforced. `seq`
  nullable on producer-side (R-23 DB-assigns).
- `cloud_server/events/staging.py` — `make_staging_id(call_id,
  topic_id, tool, args) -> str` (12-hex), `canonical_args_json(args)`
  helper. NUL-separated material, `ensure_ascii=False` for UTF-8
  parity with TS.
- `cloud_server/events/__init__.py` — re-exports the public surface.
- `packages/api-types/src/events.ts` — Zod twin of schemas.py.
  `.strict()` on every object, `discriminatedUnion` on envelope
  `kind`, `superRefine` for `subject == kind` + `payload.kind ==
  kind` + `ts_ordering`. `z.infer` type exports for consumers.
- `packages/api-types/src/staging.ts` — `makeStagingId(...)` and
  `canonicalArgsJson(...)`. Bit-identical to Python helper.

### Tests + round-trip
- `cloud_server/tests/test_schemas_round_trip.py` — 42 tests, all pass:
  unit rejection + fixture-corpus + intra-language round-trip (8) +
  cross-language round-trip (8) + staging_id parity (7 pinned tuples).
- `packages/api-types/tests/schemas.test.ts` — 30 tests, all pass.
- `packages/api-types/scripts/roundtrip.ts` — deterministic TS Zod
  parse + canonical re-emit, invoked by the Python suite.

### Fixtures
- `packages/api-types/fixtures/events.json` — 8 envelopes, one per kind.
- `packages/api-types/fixtures/staging_ids.json` — 7 pinned
  `(call_id, topic_id, tool, args) -> expected 12-hex` tuples
  including non-ASCII and empty-args guards.

### CI invariant
- `scripts/no-inline-events.sh` — fails on any `kind: "<one of 8>"`
  literal outside the canonical schema files. Verified with
  adversarial injection (rc=1) and clean tree (rc=0).

### Workspace skeleton
- Root `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`
  with `@cactus/*` path aliases.
- `packages/api-types/` live; `packages/dispatcher/`,
  `apps/{mobile,desktop,dashboard}/` placeholder stubs for WS-09/14/15/16.

### Make target
- `Makefile` `test-ws-00` runs pytest -> vitest -> grep. All pass.

## Acceptance signal — met

Quote from workstreams.md §WS-00:
> pytest cloud_server/tests/test_schemas_round_trip.py and
> pnpm --filter api-types test both pass; a fixture envelope encodes
> in Python, parses in TS, re-encodes, parses back in Python —
> byte-identical. `scripts/no-inline-events.sh` CI grep fails on any
> `kind: "utterance"` outside the two schema files.

- 42 Python tests pass.
- 30 TS tests pass.
- Byte-identical Python <-> TS round-trip verified for all 8 event
  kinds.
- Adversarial grep injection -> rc=1; clean tree -> rc=0.

## In-WS design decisions

1. **Payload-level `kind: "local"|"cloud"` renamed to `tool_kind`.**
   PRD §5 R-27 spec shadows the envelope-level `kind` discriminator.
   Renamed on the wire to disambiguate. Semantic set unchanged.
2. **`staging_id` hash material uses NUL separators** between fields.
   Prevents cross-field collisions.
3. **`canonical_args_json` uses `ensure_ascii=False`** parity with TS
   `JSON.stringify`. Locked by unicode fixture.
4. **`subject` + `kind` invariant** enforced by validator on both sides.
5. **`seq` nullable** on producer-side input.
6. **`no-inline-events.sh` has POSIX grep fallback** — works without
   ripgrep and against untracked files.
7. **`pyproject.toml` addopts softened** — `--timeout=30` moved to the
   Makefile target so bare `pytest` works without `pytest-timeout`.

## Open followups (NOT in WS-00 scope)

Day-0 prereqs that require manual user action:

- **Cactus dylib build.** `cactus build --python` on every dev and
  demo machine. Blocks R-04/R-13.
- **Google Cloud project + OAuth consent.** Create project, enable
  Sheets/Tasks/Calendar/Gmail APIs, OAuth clients, consent flow for
  Alice + Bob on demo machine (re-consent on demo morning due to 7-day
  Testing-mode expiry). Blocks WS-11.
- **REST request/response twins** (`UserOut`, `ContactOut`, etc.)
  listed in test-plan-design-ws-00.md §"Contract tests 5". Deferred to
  WS-04 + WS-13 per their ownership; not required for WS-00 acceptance.
- **`fixtures/events/salmon.jsonl` skeleton** — WS-06 owns content.
- **`pytest-timeout`, `pytest-xdist`, `pytest-cov` install.**
  Install via `pip install -e 'cloud_server[test]'` when the full
  infra-plan pinned suite is needed.
- **Pre-commit hook wrapping `no-inline-events.sh`** — not wired yet;
  `make test-ws-00` is the current enforcement point.

## Iteration counter

Iterations used: **1** (out of 7 max).
Phase reached: **C — final verify** (completed in the same pass because
the runtime did not expose an Agent tool for subagent dispatch; the
workstream lead implemented + verified directly).

Acceptance passed: **true**.
Regression passed: **true** (WS-00 has no upstream dependencies).
