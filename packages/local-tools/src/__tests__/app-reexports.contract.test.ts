/**
 * WS-10 contract — apps/{mobile,desktop}/src/tools/* re-export the
 * shared registry intact.
 *
 * The acceptance signal in workstreams.md mentions
 * `localTools.update_local_todo` reachable from the canonical published
 * paths. After consolidating into `@cactus/local-tools`, the published
 * paths now re-export the shared registry; this test pins that the
 * re-exports actually point to the same objects (so a tree-shaker
 * doesn't accidentally fork the registry across platforms).
 *
 * Imports use relative paths into the apps' tools directories rather
 * than via package names, because `apps/mobile` and `apps/desktop` are
 * not configured as standalone npm packages — vitest in this package
 * resolves them via the workspace tsconfig path map.
 */

import { describe, expect, it } from "vitest";

import { localTools as sharedTools } from "../tools.js";
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore - relative cross-package import is intentional
import { localTools as mobileTools } from "../../../../apps/mobile/src/tools/local.js";
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore - relative cross-package import is intentional
import { localTools as desktopTools } from "../../../../apps/desktop/src/tools/local.js";

describe("WS-10 contract — published-path re-exports", () => {
  it("mobile localTools is referentially the shared registry", () => {
    expect(mobileTools).toBe(sharedTools);
  });

  it("desktop localTools is referentially the shared registry", () => {
    expect(desktopTools).toBe(sharedTools);
  });
});
