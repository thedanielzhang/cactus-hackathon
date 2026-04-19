/**
 * Next.js 15 config — WS-15 mocks-only scaffold.
 *
 * `transpilePackages` points at our workspace TS packages so Next.js
 * compiles their `src/` files directly (no pre-built `dist/` assumed in
 * mocks-only). Phase 1.2 may swap these to published build artifacts if
 * we turn on per-package builds.
 */
/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  transpilePackages: ["@cactus/api-types", "@cactus/dispatcher", "@cactus/rtc", "@cactus/local-tools"],
  experimental: {
    // TODO (Phase 1.2): tune for AudioWorklet — Next's default static
    // asset pipeline will serve /public/worklets/*.js; no extra config
    // needed, but we may want to add a CSP allowance for
    // worker-src 'self' blob: once we introduce the worklet.
  },
  // DEC-027 remediation: the workspace packages use the NodeNext ESM
  // idiom (`import {} from "./reducer.js"` where the file on disk is
  // `reducer.ts`). Next's default webpack resolver does not auto-
  // substitute `.js` -> `.ts`; this `extensionAlias` teaches it to,
  // matching the upstream-recommended fix for TypeScript ESM packages.
  webpack: (config) => {
    config.resolve.extensionAlias = {
      ...(config.resolve.extensionAlias ?? {}),
      ".js": [".ts", ".tsx", ".js"],
      ".mjs": [".mts", ".mjs"],
    };
    return config;
  },
};

export default nextConfig;
