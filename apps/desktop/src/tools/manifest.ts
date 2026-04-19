/**
 * WS-10 — Desktop manifest re-export.
 *
 * Twin of `apps/mobile/src/tools/manifest.ts`. Single source of truth
 * lives in `@cactus/local-tools/manifest`. This collapses the Phase 1.1
 * duplication flagged as an open followup in `worklog/WS-10/SUMMARY.md`.
 */

export {
  CheckLocalInventoryArgs,
  UpdateLocalTodoArgs,
  localToolsManifest,
} from "@cactus/local-tools/manifest";
export type { LocalToolManifestEntry } from "@cactus/local-tools/manifest";
