import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    typecheck: {
      include: ["test/**/*.test-d.ts"],
    },
    environment: "node",
  },
  resolve: {
    alias: {
      "@cactus/api-types/signaling":
        new URL("../api-types/src/signaling.ts", import.meta.url).pathname,
      "@cactus/api-types": new URL(
        "../api-types/src/index.ts",
        import.meta.url,
      ).pathname,
      "@cactus/rtc": new URL("./src/index.ts", import.meta.url).pathname,
    },
  },
});
