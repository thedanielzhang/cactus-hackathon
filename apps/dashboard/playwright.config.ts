import { defineConfig, devices } from "@playwright/test";

/**
 * WS-16 Playwright acceptance config.
 *
 * Spawns `next build && next start` on port 3001 (via `webServer`),
 * then runs the specs under `tests/e2e/`. The dashboard's pages are
 * fed by the in-repo fixtures at `src/lib/fixtures/` (mirrored in
 * `public/fixtures/` for reference). No backend, no microphone, no
 * device.
 */
export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:3001",
    trace: "off",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    // `build` guards that the app typechecks + compiles before each
    // acceptance run; `start` serves on port 3001 (set in package.json).
    command: "pnpm build && pnpm start",
    url: "http://127.0.0.1:3001",
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
    stdout: "pipe",
    stderr: "pipe",
  },
});
