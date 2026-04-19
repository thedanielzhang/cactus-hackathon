/**
 * WS-10 — iOS-side manifest re-export.
 *
 * Single source of truth lives in `@cactus/local-tools/manifest`. The
 * twin file at `apps/desktop/src/tools/manifest.ts` re-exports the same
 * symbols. This collapses the Phase 1.1 duplication flagged as an open
 * followup in `worklog/WS-10/SUMMARY.md`.
 *
 * Day-1 contract for WS-13/WS-14/WS-15 importers is preserved — the
 * exported symbol names are unchanged, only the implementation moved.
 */

export {
  CheckLocalInventoryArgs,
  UpdateLocalTodoArgs,
  localToolsManifest,
} from "@cactus/local-tools/manifest";
export type { LocalToolManifestEntry } from "@cactus/local-tools/manifest";
