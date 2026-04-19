/**
 * Next.js 15 config — WS-16 dashboard.
 *
 * Kept intentionally minimal. `transpilePackages` points at the
 * workspace TS source so Next.js compiles the imported workstream
 * packages directly (no pre-built `dist/` in the monorepo).
 */
/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  transpilePackages: ["@cactus/api-types"],
};

export default nextConfig;
