import { defineConfig } from "vitest/config";

// WS-16 vitest config. Narrow scope: the workstream-local unit tests
// cover the pure-TS helpers in src/lib/parts.ts (sortParts +
// correlateByStagingId + decisionFor). Integration and contract tests
// per test-plan-design-ws-16.md §Contract/Integration are deferred to
// Phase 1.3 when @testing-library/react, msw, and jsdom are installed.
export default defineConfig({
  test: {
    include: ["src/__tests__/unit/**/*.test.ts"],
    exclude: ["tests/e2e/**", "node_modules/**"],
    environment: "node",
  },
});
