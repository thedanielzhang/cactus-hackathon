/**
 * Signaling wire protocol — v1 (R-02, WS-02).
 *
 * The single canonical TS union describing every JSON frame that flows
 * over the `/signaling/{call_id}` WebSocket between a client and the
 * cloud signaling relay. WS-03 (WebRTC transport) is the only consumer
 * and imports `SignalingMsg` + `SignalingMsgSchema` from here — no
 * other internals are exposed.
 *
 * Design notes (WS-02 mocks-only scope):
 *  - The relay is intentionally blind to the contents of `offer` /
 *    `answer` / `ice` frames — `sdp` and `candidate` are opaque
 *    strings/objects the server never inspects. Schemas use `z.string()`
 *    / `z.unknown()` correspondingly.
 *  - `peer_count` is bounded to `1 | 2`. Three-peer joins are rejected
 *    by the server before any frame is broadcast (close code 4001
 *    "room_full" — see test-plan-design-ws-02.md U-1.6).
 *  - `peer_joined` and `peer_left` are server-originated lifecycle
 *    notifications; clients never send these. The Zod union still
 *    accepts them on parse so the same schema covers both directions.
 *  - `RTCIceCandidateInit` is the browser-native shape; we mirror only
 *    the structural minimum (a record with optional `candidate`,
 *    `sdpMid`, `sdpMLineIndex`, `usernameFragment` keys) so the schema
 *    works in Node test contexts that have no DOM lib.
 *
 * Twin: there is no Pydantic mirror for this union — `cloud_server`
 * consumes the JSON frames as TypedDicts inside the signaling handler
 * (the relay is blind to most of them). Cross-language guarantees come
 * from the contract tests in WS-02 that round-trip frames through the
 * Zod schema below.
 */

import { z } from "zod";

// -----------------------------------------------------------------
// RTCIceCandidateInit — minimal structural mirror of the browser
// type. The WebRTC native shape has more optional fields; this Zod
// schema accepts the canonical four and lets unknown extras pass
// (we are NOT using `.strict()` here — ICE candidates are forwarded
// blindly and we do not want to reject a future browser field).
// -----------------------------------------------------------------

export const RTCIceCandidateInitSchema = z.object({
  candidate: z.string().optional(),
  sdpMid: z.string().nullable().optional(),
  sdpMLineIndex: z.number().int().nullable().optional(),
  usernameFragment: z.string().nullable().optional(),
});
export type RTCIceCandidateInitLike = z.infer<typeof RTCIceCandidateInitSchema>;

// -----------------------------------------------------------------
// Per-variant schemas (exported so tests can target each one).
// -----------------------------------------------------------------

export const OfferMsg = z
  .object({
    type: z.literal("offer"),
    sdp: z.string(),
  })
  .strict();
export type OfferMsg = z.infer<typeof OfferMsg>;

export const AnswerMsg = z
  .object({
    type: z.literal("answer"),
    sdp: z.string(),
  })
  .strict();
export type AnswerMsg = z.infer<typeof AnswerMsg>;

export const IceMsg = z
  .object({
    type: z.literal("ice"),
    candidate: RTCIceCandidateInitSchema,
  })
  .strict();
export type IceMsg = z.infer<typeof IceMsg>;

export const PeerCountMsg = z
  .object({
    type: z.literal("peer_count"),
    count: z.union([z.literal(1), z.literal(2)]),
  })
  .strict();
export type PeerCountMsg = z.infer<typeof PeerCountMsg>;

export const PeerJoinedMsg = z
  .object({
    type: z.literal("peer_joined"),
  })
  .strict();
export type PeerJoinedMsg = z.infer<typeof PeerJoinedMsg>;

export const PeerLeftMsg = z
  .object({
    type: z.literal("peer_left"),
  })
  .strict();
export type PeerLeftMsg = z.infer<typeof PeerLeftMsg>;

// -----------------------------------------------------------------
// Discriminated union — the published `SignalingMsg` shape pinned
// in workstreams.md §WS-02 (M-1).
// -----------------------------------------------------------------

export const SignalingMsgSchema = z.discriminatedUnion("type", [
  OfferMsg,
  AnswerMsg,
  IceMsg,
  PeerCountMsg,
  PeerJoinedMsg,
  PeerLeftMsg,
]);
export type SignalingMsg = z.infer<typeof SignalingMsgSchema>;

// -----------------------------------------------------------------
// Type-level cross-check — ensures the published TS shape exactly
// matches the Zod-derived inferred type. If a contributor edits the
// union without updating the published `SignalingMsg` (or vice versa),
// `tsc --noEmit` fails the WS-02 typecheck step.
// -----------------------------------------------------------------

type _PublishedSignalingMsg =
  | { type: "offer" | "answer"; sdp: string }
  | { type: "ice"; candidate: RTCIceCandidateInitLike }
  | { type: "peer_count"; count: 1 | 2 }
  | { type: "peer_joined" | "peer_left" };

// One-way assignability assertions in both directions — equivalent to a
// structural equality check at the type level.
const _zodToPublished: _PublishedSignalingMsg = {} as SignalingMsg;
const _publishedToZod: SignalingMsg = {} as _PublishedSignalingMsg;
void _zodToPublished;
void _publishedToZod;
