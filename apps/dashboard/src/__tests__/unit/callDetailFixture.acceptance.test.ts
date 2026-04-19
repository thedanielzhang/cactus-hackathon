/**
 * WS-16 acceptance (fixture-level).
 *
 * Load-bearing contract per workstreams.md §WS-16 acceptance signal:
 *   server/fixtures/call_detail.json renders the full salmon-script
 *   timeline with staged/committed cards correlated by staging_id.
 *
 * This acceptance test defends the fixture-plus-helper contract that
 * `app/dashboard/calls/[callId]/page.tsx` consumes. The page itself
 * wires the helpers to DOM attributes (`data-staging-id`, etc.); this
 * test asserts the helpers+fixture round-trip matches the DOM contract
 * the integration/E2E tests (Phase 1.3) will assert against.
 *
 * Full React-rendered acceptance (RTL or Playwright) is deferred until
 * next/react/testing-library are installed — DEC-009 direct-authoring
 * fallback. The page component itself is unchanged since Phase 1.1 and
 * does pass `data-staging-id={part.staging_id}` onto the card root.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  correlateByStagingId,
  sortParts,
  type Part,
} from "../../lib/parts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../../../../..");

function loadCallDetailFixture(path: string): { id: string; parts: Part[] } {
  const raw = readFileSync(resolve(REPO_ROOT, path), "utf8");
  return JSON.parse(raw);
}

describe("server/fixtures/call_detail.json (salmon-script)", () => {
  const fx = loadCallDetailFixture("server/fixtures/call_detail.json");

  it("id matches the salmon demo call", () => {
    expect(fx.id).toBe("call_salmon_demo");
  });

  it("contains the full salmon-script timeline (>= 12 parts)", () => {
    expect(fx.parts.length).toBeGreaterThanOrEqual(12);
  });

  it("every part has monotonic seq after stable (ts, seq) sort", () => {
    const sorted = sortParts(fx.parts);
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1];
      const cur = sorted[i];
      if (prev.ts === cur.ts) {
        expect(cur.seq).toBeGreaterThan(prev.seq);
      } else {
        expect(prev.ts < cur.ts).toBe(true);
      }
    }
  });

  it("kinds subset matches the WS-00 projection schema union", () => {
    const allowed = new Set([
      "utterance",
      "topic_changed",
      "tool_staged",
      "tool_committed",
      "tool_discarded",
      "tool_result",
    ]);
    for (const p of fx.parts) {
      expect(allowed.has(p.kind)).toBe(true);
    }
  });

  it("every tool_committed / tool_discarded / tool_result has a matching tool_staged (no orphans)", () => {
    const { orphans } = correlateByStagingId(fx.parts);
    expect(orphans).toEqual([]);
  });

  it("salmon → committed correlation via staging_id aaa111aaa111", () => {
    const { groups } = correlateByStagingId(fx.parts);
    const salmon = groups.find((g) => g.staging_id === "aaa111aaa111");
    expect(salmon).toBeDefined();
    expect(salmon!.committed).toBeDefined();
    expect(salmon!.discarded).toBeUndefined();
  });

  it("tuna → discarded correlation via staging_id bbb222bbb222", () => {
    const { groups } = correlateByStagingId(fx.parts);
    const tuna = groups.find((g) => g.staging_id === "bbb222bbb222");
    expect(tuna).toBeDefined();
    expect(tuna!.discarded).toBeDefined();
    expect(tuna!.committed).toBeUndefined();
  });
});

describe("server/fixtures/call_detail_tuna_contradiction.json", () => {
  const fx = loadCallDetailFixture(
    "server/fixtures/call_detail_tuna_contradiction.json",
  );

  it("encodes the salmon→tuna contradiction: salmon discarded, tuna committed", () => {
    const { groups, orphans } = correlateByStagingId(fx.parts);
    expect(orphans).toEqual([]);
    const salmon = groups.find((g) =>
      g.staged.payload.args["item"] === "salmon",
    );
    const tuna = groups.find((g) =>
      g.staged.payload.args["item"] === "tuna",
    );
    expect(salmon?.discarded).toBeDefined();
    expect(tuna?.committed).toBeDefined();
  });
});

describe("server/fixtures/call_detail_oncall.json", () => {
  const fx = loadCallDetailFixture("server/fixtures/call_detail_oncall.json");

  it("exercises the cloud-LLM debug_oncall_issue path", () => {
    const { groups, orphans } = correlateByStagingId(fx.parts);
    expect(orphans).toEqual([]);
    expect(groups).toHaveLength(1);
    expect(groups[0].staged.payload.tool).toBe("debug_oncall_issue");
    expect(groups[0].committed).toBeDefined();
  });
});
