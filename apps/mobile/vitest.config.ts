import { defineConfig } from "vitest/config";

/**
 * Combined WS-06 + WS-10 + WS-14 vitest config.
 *
 * - WS-06 / WS-10 tests live under `src/**\/__tests__/**\/*.test.ts`
 *   and run in node (no React, no DOM, no RN runtime).
 * - WS-14 tests live under `src/screens/__tests__/`,
 *   `src/contract/__tests__/`, `src/integration/__tests__/`, and
 *   `src/integration/cp{1,2,3}.acceptance.test.tsx`. They render
 *   React components using the lightweight `react-native` shim under
 *   `test/__shims__/react-native.tsx` (per
 *   `test-plan-design-ws-14.md` §Autonomy notes — the autonomous
 *   regression suite never touches the iOS native runtime).
 *
 * The shim aliases `react-native`, `expo-router`, and `expo-keep-awake`
 * to web-DOM equivalents. Component bugs in the WS-14 surface (testID,
 * accessibilityRole, prop wiring from `DispatcherState` to render,
 * navigation calls, hang-up callback firing, fixture parsing) all
 * reproduce against this shim.
 *
 * `make test-ws-14` selects WS-14 tests via the literal `ws-14`
 * filename token — every WS-14 test file is named
 * `ws-14-<slug>.test.ts(x)`.
 */
export default defineConfig({
  test: {
    include: [
      "src/**/__tests__/**/*.test.ts",
      "src/**/__tests__/**/*.test.tsx",
      "src/**/__integration__/**/*.test.ts",
      "src/integration/cp1.acceptance.test.tsx",
      "src/integration/cp2.acceptance.test.tsx",
      "src/integration/cp3.acceptance.test.tsx",
    ],
    environment: "happy-dom",
    setupFiles: ["test/setup.ts"],
    globals: false,
  },
  resolve: {
    alias: [
      {
        find: /^react-native$/,
        replacement: new URL("./test/__shims__/react-native.tsx", import.meta.url)
          .pathname,
      },
      {
        find: /^expo-router$/,
        replacement: new URL("./test/__shims__/expo-router.tsx", import.meta.url)
          .pathname,
      },
      {
        find: /^expo-keep-awake$/,
        replacement: new URL("./test/__shims__/expo-keep-awake.ts", import.meta.url)
          .pathname,
      },
    ],
  },
});
