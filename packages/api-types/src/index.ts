/**
 * @cactus/api-types — canonical event schemas + staging-id helper.
 *
 * Every event-emitting or event-consuming TS surface (iOS RN app,
 * desktop Next.js app, dashboard, dispatcher) imports from here —
 * never an inline object literal. CI enforces via
 * `scripts/no-inline-events.sh`.
 */
export * from "./events.js";
export * from "./staging.js";
export * from "./signaling.js";
export * from "./infer.js";
export * from "./rest.js";
export * from "./tools.js";
