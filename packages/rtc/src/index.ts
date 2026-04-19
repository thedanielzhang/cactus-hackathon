/**
 * @cactus/rtc — WebRTC transport (R-01, WS-03).
 *
 * Public surface:
 *   - `createPeer(opts)` — real browser-native implementation (Phase 1.2).
 *     Throws in non-browser environments (Node integration test path
 *     deferred to followups).
 *   - `createPeerMock(opts)` — consumer-facing mock shipped at WS-03 for
 *     WS-14/WS-15 UI development.
 *   - `PeerHandle` — the shared return shape.
 *   - Internal helpers (`validateCreatePeerOpts`, `teardownPeer`,
 *     `routeSignalingMsg`, `IceCandidateQueue`) re-exported under
 *     `@cactus/rtc/internal/*` for the unit-test layer.
 */

export { createPeer, CreatePeerOptsError } from "./peer.js";
export type { CreatePeerOpts } from "./peer.js";
export { createPeerMock } from "./peer.mock.js";
export type { CreatePeerMockOpts, PeerHandle } from "./peer.mock.js";
