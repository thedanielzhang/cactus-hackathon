/**
 * Vitest config for `@cactus/desktop` (WS-15).
 *
 * - jsdom environment for the React component tests (TranscriptPane,
 *   ToolPanel, CallHeader, page-level mounts).
 * - Pure-TS tests (chunkPcm) run fine on jsdom too; a separate
 *   `node` environment isn't worth the per-file directive churn.
 * - Workspace path aliases mirror tsconfig so RTL component tests can
 *   import `@cactus/dispatcher/test-utils` etc. without compiled
 *   workspace artefacts on disk.
 */

import { defineConfig } from "vitest/config";
import path from "node:path";

const repoRoot = path.resolve(__dirname, "../..");

export default defineConfig({
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./tests/setup.ts"],
    include: [
      "src/**/*.test.{ts,tsx}",
      "app/**/*.test.{ts,tsx}",
      "tests/ws-15/**/*.test.{ts,tsx}",
      "tests/ws-15/**/*.contract.test.{ts,tsx}",
    ],
    exclude: ["**/node_modules/**", "**/dist/**", "tests/e2e/**"],
  },
  esbuild: {
    // React 18 automatic JSX runtime — without this, vitest's default
    // esbuild transform emits `React.createElement(...)` calls which
    // require an explicit `import React from "react"` in every TSX file.
    // Automatic runtime injects the correct jsx-runtime imports and
    // matches Next.js 15's default App Router behavior.
    jsx: "automatic",
  },
  resolve: {
    alias: [
      {
        find: "@cactus/api-types/events",
        replacement: path.join(repoRoot, "packages/api-types/src/events.ts"),
      },
      {
        find: "@cactus/api-types/infer",
        replacement: path.join(repoRoot, "packages/api-types/src/infer.ts"),
      },
      {
        find: "@cactus/api-types/rest",
        replacement: path.join(repoRoot, "packages/api-types/src/rest.ts"),
      },
      {
        find: "@cactus/api-types/signaling",
        replacement: path.join(repoRoot, "packages/api-types/src/signaling.ts"),
      },
      {
        find: "@cactus/api-types/staging",
        replacement: path.join(repoRoot, "packages/api-types/src/staging.ts"),
      },
      {
        find: "@cactus/api-types/tools",
        replacement: path.join(repoRoot, "packages/api-types/src/tools.ts"),
      },
      {
        find: "@cactus/api-types",
        replacement: path.join(repoRoot, "packages/api-types/src/index.ts"),
      },
      {
        find: "@cactus/dispatcher/test-utils",
        replacement: path.join(repoRoot, "packages/dispatcher/src/test-utils.ts"),
      },
      {
        find: "@cactus/dispatcher",
        replacement: path.join(repoRoot, "packages/dispatcher/src/index.ts"),
      },
      {
        find: "@cactus/rtc",
        replacement: path.join(repoRoot, "packages/rtc/src/index.ts"),
      },
      {
        find: "@cactus/local-tools",
        replacement: path.join(repoRoot, "packages/local-tools/src/index.ts"),
      },
    ],
  },
});
