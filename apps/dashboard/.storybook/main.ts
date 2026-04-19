import type { StorybookConfig } from "@storybook/react-vite";
import path from "node:path";
import react from "@vitejs/plugin-react";

/**
 * WS-16 Storybook config.
 *
 * The four story files shipped in `src/stories/` cover the three
 * dashboard pages (contacts, tool-config, calls-list) + the
 * call-detail page's three fixture variants. `@storybook/test-runner`
 * drives Playwright against every one of them as a DOM-level smoke.
 *
 * We use the `react-vite` framework (not `@storybook/nextjs`) because
 * Next 15's bundled webpack and Storybook 8's webpack5 builder have
 * an API incompatibility (`tap` undefined on Compiler.close). Since
 * the pages are plain React trees fed by in-repo fixtures — no Next
 * router / image / font magic — `react-vite` is sufficient. The one
 * Next-ism the pages touch is `next/link`, which we alias to a tiny
 * `<a>` shim below.
 */
const shimDir = path.resolve(__dirname, "./shims");

const config: StorybookConfig = {
  stories: ["../src/stories/**/*.stories.@(ts|tsx)"],
  addons: ["@storybook/addon-essentials"],
  framework: {
    name: "@storybook/react-vite",
    options: {},
  },
  staticDirs: ["../public"],
  viteFinal: async (vite) => {
    vite.resolve = vite.resolve ?? {};
    const existing = Array.isArray(vite.resolve.alias)
      ? vite.resolve.alias
      : vite.resolve.alias
        ? Object.entries(vite.resolve.alias).map(([find, replacement]) => ({
            find,
            replacement: replacement as string,
          }))
        : [];
    vite.resolve.alias = [
      ...existing,
      {
        find: /^next\/link$/,
        replacement: path.join(shimDir, "next-link.tsx"),
      },
      {
        find: /^next\/navigation$/,
        replacement: path.join(shimDir, "next-navigation.ts"),
      },
    ];
    // Install the React plugin so JSX transforms with the automatic
    // runtime (no stray "React is not defined" at story runtime).
    vite.plugins = vite.plugins ?? [];
    vite.plugins.push(react());
    return vite;
  },
};

export default config;
