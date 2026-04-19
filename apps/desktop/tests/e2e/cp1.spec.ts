/**
 * WS-15 A-CP1 — "It calls" (DEC-027 remediation).
 *
 * Scope pinned by workstreams.md §WS-15 and test-plan-design-ws-15.md
 * §A-CP1. CP1 for WS-15 asserts the in-browser desktop client reaches a
 * "connected" UI state and tears down cleanly on hang-up.
 *
 * WS-02's real signaling server + the headless-Chromium WebRTC stack
 * are not driven end-to-end here — those belong to WS-02/WS-03 once their
 * acceptance specs land. This spec drives the `?mock=1` path so the
 * createPeerMock substitute emits a remote stream, flips the UI to
 * connected, and lets us assert the hangup flow without RTCPeerConnection
 * signaling frames. This mirrors the U-3 unit-test posture (real peer
 * throws in jsdom; mock is safe) but inside a Chromium page where
 * AudioWorklet + browser audio plumbing are real.
 */

import { test, expect } from "@playwright/test";

test.describe("A-CP1: It calls", () => {
  test("single tab mounts, flips to connected, tears down on hangup", async ({
    page,
  }) => {
    await page.goto("/call/test-cp1?mock=1&role=caller");

    // Call-header mounts, then flips to connected once the mock peer
    // emits its remote-stream tick (see createPeerMock semantics).
    await expect(page.getByTestId("call-header")).toBeVisible();
    await expect(page.getByTestId("transcript-pane")).toBeVisible();
    await expect(page.getByTestId("tool-panel")).toBeVisible();

    // window.__debug.peer.iceConnectionState reaches "connected".
    await expect
      .poll(
        async () =>
          await page.evaluate(
            () =>
              (window as unknown as { __debug?: { peer?: { iceConnectionState?: string } } })
                .__debug?.peer?.iceConnectionState,
          ),
      )
      .toBe("connected");

    // data-ice-connected mirrors the debug state for DOM-side assertions.
    await expect(page.getByTestId("in-call-root")).toHaveAttribute(
      "data-ice-connected",
      "true",
    );

    // Hang up — UI routes back to /contacts.
    await page.getByTestId("hangup-button").click();
    await expect(page).toHaveURL(/\/contacts$/);
  });

  test("two tabs can mount the same call id independently", async ({
    browser,
  }) => {
    const contextA = await browser.newContext();
    const contextB = await browser.newContext();
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();

    await pageA.goto("/call/shared-cp1?mock=1&role=caller");
    await pageB.goto("/call/shared-cp1?mock=1&role=callee");

    await expect(pageA.getByTestId("call-header")).toBeVisible();
    await expect(pageB.getByTestId("call-header")).toBeVisible();

    await expect
      .poll(
        async () =>
          await pageA.evaluate(
            () =>
              (window as unknown as { __debug?: { peer?: { iceConnectionState?: string } } })
                .__debug?.peer?.iceConnectionState,
          ),
      )
      .toBe("connected");
    await expect
      .poll(
        async () =>
          await pageB.evaluate(
            () =>
              (window as unknown as { __debug?: { peer?: { iceConnectionState?: string } } })
                .__debug?.peer?.iceConnectionState,
          ),
      )
      .toBe("connected");

    await contextA.close();
    await contextB.close();
  });
});
