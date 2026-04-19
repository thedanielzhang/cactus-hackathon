/**
 * Playwright config for WS-15 desktop acceptance (DEC-027 remediation).
 *
 * These specs exercise the Next.js dev server in Chromium with fake
 * media flags so the WebRTC + AudioWorklet paths do not need a real
 * microphone. The specs live under `tests/e2e/` and are the canonical
 * A-CP1/A-CP2/A-CP3 signals from test-plan-design-ws-15.md.
 */

import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:3100",
    trace: "retain-on-failure",
    // Headless Chromium with fake-media flags — this is the autonomous
    // acceptance posture (test-plan-design-ws-15.md §"Autonomy notes").
    launchOptions: {
      args: [
        "--use-fake-ui-for-media-stream",
        "--use-fake-device-for-media-stream",
      ],
    },
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    command: "pnpm exec next dev --port 3100",
    cwd: __dirname,
    url: "http://127.0.0.1:3100/contacts",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
