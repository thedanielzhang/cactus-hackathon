/**
 * WS-08 contract tests.
 *
 * Coverage map (test-plan-design-ws-08.md §"Contract tests"):
 *   C-1 reviewStagedCall return shape pinned (structural)
 *   C-6 REVIEW_STAGED_CALL_TOOL shape round-trip (structural)
 *
 * C-2/C-3/C-7 (envelope shape, staging_id stability) are covered by the
 * commit-loop test file (ws-08-commit-loop.test.ts) since they require
 * actually emitting an envelope through the loop.
 *
 * C-4/C-5 (dispatcher signature) are compile-time pins enforced by the
 * `CommitLoopDispatcher` interface in commit-loop.ts plus the
 * createMockDispatcher conformance smoke test in
 * ws-08-commit-loop.test.ts.
 *
 * Also includes a fixture-validation test for
 * `packages/api-types/fixtures/commit_review_fixtures.json` per the
 * "Mock contract" section's fixture-validation requirement.
 */

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import {
  REVIEW_STAGED_CALL_TOOL,
  type CommitReviewResult,
} from "../commitReview.js";
import {
  ToolCommittedPayload,
  ToolDiscardedPayload,
  ToolStagedPayload,
  TopicChangedPayload,
} from "@cactus/api-types";

const FIXTURES_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../packages/api-types/fixtures",
);

interface CommitReviewFixturesEntry {
  staged: unknown;
  resolved_topic: unknown;
  critic_raw: unknown;
  expected_envelope: { kind: string; payload: unknown };
}

interface CommitReviewFixtures {
  salmon_commit: CommitReviewFixturesEntry;
  tuna_contradiction_discard: CommitReviewFixturesEntry;
}

// -----------------------------------------------------------------
// C-1 — return shape (structural)
// -----------------------------------------------------------------

describe("ws-08 C-1: CommitReviewResult shape", () => {
  it("CommitReviewResult literal is assignable from {decision, confidence, reason}", () => {
    const sample: CommitReviewResult = {
      decision: "commit",
      confidence: 0.9,
      reason: "ok",
    };
    expect(sample.decision).toBe("commit");
  });

  it("decision is restricted to commit | discard at the type level", () => {
    // This is a compile-time check; tsc would reject `decision: "yes"`.
    // We exercise the runtime shape by constructing both valid options.
    const a: CommitReviewResult = { decision: "commit", confidence: 0.9, reason: "x" };
    const b: CommitReviewResult = { decision: "discard", confidence: 0.1, reason: "y" };
    expect(a.decision).not.toBe(b.decision);
  });
});

// -----------------------------------------------------------------
// C-6 — REVIEW_STAGED_CALL_TOOL shape round-trip
// -----------------------------------------------------------------

describe("ws-08 C-6: REVIEW_STAGED_CALL_TOOL shape", () => {
  it("has name, description, parameters with required object schema", () => {
    expect(REVIEW_STAGED_CALL_TOOL.name).toBe("review_staged_call");
    expect(typeof REVIEW_STAGED_CALL_TOOL.description).toBe("string");
    expect(REVIEW_STAGED_CALL_TOOL.parameters.type).toBe("object");
    expect(Array.isArray(REVIEW_STAGED_CALL_TOOL.parameters.required)).toBe(true);
  });

  it("decision enum is exactly ['commit','discard'] in two-option mode", () => {
    expect(REVIEW_STAGED_CALL_TOOL.parameters.properties.decision.enum).toEqual([
      "commit",
      "discard",
    ]);
  });
});

// -----------------------------------------------------------------
// Mock-contract fixture validation
// -----------------------------------------------------------------

describe("ws-08 mock contract: commit_review_fixtures.json", () => {
  it("loads and Zod-parses every staged + expected_envelope payload", () => {
    const raw = readFileSync(
      `${FIXTURES_ROOT}/commit_review_fixtures.json`,
      "utf8",
    );
    const fixtures = JSON.parse(raw) as CommitReviewFixtures;

    for (const key of ["salmon_commit", "tuna_contradiction_discard"] as const) {
      const entry = fixtures[key];

      // staged must parse
      const staged = ToolStagedPayload.parse(entry.staged);
      expect(staged.staging_id).toMatch(/^[a-f0-9]+$/);

      // resolved_topic must parse
      const topic = TopicChangedPayload.parse(entry.resolved_topic);
      expect(topic.kind).toBe("topic_changed");

      // expected_envelope.payload must parse against the right schema
      if (entry.expected_envelope.kind === "tool_committed") {
        const payload = ToolCommittedPayload.parse(entry.expected_envelope.payload);
        expect(payload.staging_id).toBe(staged.staging_id);
      } else if (entry.expected_envelope.kind === "tool_discarded") {
        const payload = ToolDiscardedPayload.parse(entry.expected_envelope.payload);
        expect(payload.staging_id).toBe(staged.staging_id);
        expect(payload.reason.length).toBeGreaterThan(0);
      } else {
        throw new Error(`unexpected envelope kind: ${entry.expected_envelope.kind}`);
      }
    }
  });
});
