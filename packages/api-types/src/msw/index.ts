/**
 * Barrel for the `@cactus/api-types/msw` subpath.
 *
 * Consumers import either the full `handlers` array for `setupServer` /
 * `setupWorker`, or the typed `fixtures` object for direct seed access.
 *
 * Example (WS-15 desktop vitest):
 *
 *   import { handlers } from "@cactus/api-types/msw";
 *   import { setupServer } from "msw/node";
 *   const server = setupServer(...handlers);
 *
 * See `./handlers.ts` for the endpoint list and `../../fixtures/*.json`
 * for canned data.
 */

export { handlers, fixtures } from "./handlers.js";
