/**
 * WS-15 A-CP2 — "It understands" (DEC-027 remediation).
 *
 * Scope pinned by workstreams.md §WS-15 and test-plan-design-ws-15.md
 * §A-CP2. CP2 asserts the desktop client:
 *   1. Serves the AudioWorklet module at /worklets/pcm-chunker.js AND
 *      /worklet.js so `audioWorklet.addModule(...)` can resolve it.
 *      (DEC-027 sacrifice (b) was the missing worklet file — this
 *      test fails loudly if the file regresses.)
 *   2. Exposes the canonical `data-testid` anchors the test-plan pins
 *      for partial/finalized transcript assertions and topic-label
 *      rendering (selectors must exist even when no utterance has
 *      landed yet so a future fixture-replay can exercise them).
 *
 * Driving a full /infer/stt/ws fixture replay requires a WS-07 stub
 * server which is not WS-15's contract to ship — that's deferred to a
 * WS-07 integration pass. This spec exercises every WS-15 surface
 * that CP2 touches in isolation, matching the "per-CP, isolated"
 * reviewer 2 acceptance posture called out in workstreams.md §WS-15.
 */

import { test, expect } from "@playwright/test";

test.describe("A-CP2: It understands", () => {
  test("AudioWorklet module is served at /worklets/pcm-chunker.js and /worklet.js", async ({
    request,
  }) => {
    const canonical = await request.get("/worklets/pcm-chunker.js");
    expect(canonical.ok()).toBe(true);
    const canonicalBody = await canonical.text();
    expect(canonicalBody).toContain("registerProcessor");
    expect(canonicalBody).toContain("pcm-chunker");
    expect(canonicalBody).toContain("AudioWorkletProcessor");

    const alias = await request.get("/worklet.js");
    expect(alias.ok()).toBe(true);
    const aliasBody = await alias.text();
    expect(aliasBody).toContain("registerProcessor");
    expect(aliasBody).toContain("pcm-chunker");
  });

  test("call page exposes transcript-pane + topic-label selectors", async ({
    page,
  }) => {
    await page.goto("/call/test-cp2?mock=1");
    await expect(page.getByTestId("transcript-pane")).toBeVisible();

    // topic-label is rendered as empty text until a topic_changed event
    // lands; the selector must still resolve for the A-CP2 assertion 6
    // anchor to attach to.
    const topicLabel = page.getByTestId("topic-label");
    await expect(topicLabel).toBeAttached();
  });

  test("tool-panel selectors present for partial/finalized transitions", async ({
    page,
  }) => {
    await page.goto("/call/test-cp2?mock=1");
    const toolPanel = page.getByTestId("tool-panel");
    await expect(toolPanel).toBeVisible();

    // No staged cards yet (no dispatcher drive), but the container
    // selector works so future msw/fixture replay can query into it.
    const cards = await toolPanel
      .locator('[data-testid="tool-card"]')
      .count();
    expect(cards).toBe(0);
  });
});
