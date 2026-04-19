/**
 * Event envelope + 8 payload Zod schemas — v1 (R-27, WS-00).
 *
 * Twin of `cloud_server/events/schemas.py`. The round-trip test at
 * `cloud_server/tests/test_schemas_round_trip.py` asserts byte-identical
 * JSON across both implementations via the `scripts/roundtrip.ts`
 * subprocess.
 *
 * Design notes:
 *  - `kind` on the envelope IS the discriminated-union discriminator.
 *    Every payload also carries a literal `kind` field that MUST match.
 *    The cross-validation is enforced by the envelope schema refinement.
 *  - `tool_kind: "local"|"cloud"` inside `ToolStagedPayload` replaces
 *    the PRD-literal `kind: "local"|"cloud"` to avoid colliding with
 *    the envelope-level `kind`. See schemas.py header for rationale.
 *  - All object schemas are `.strict()` — extra fields are rejected.
 *  - `seq` is nullable/optional on producer-side (R-23 DB-assigns it).
 *  - `ts`/`ts_started`/`ts_ended` are pinned as ISO-8601 strings. They
 *    deserialize as `string` in TS and as `datetime` in Pydantic;
 *    both re-serialize to the same ISO-8601 string on the wire.
 */

import { z } from "zod";

// -----------------------------------------------------------------
// Event-kind literal union
// -----------------------------------------------------------------

export const EVENT_KINDS = [
  "utterance",
  "topic_changed",
  "tool_staged",
  "tool_committed",
  "tool_discarded",
  "tool_result",
  "call_started",
  "call_ended",
] as const;

export const EventKind = z.enum(EVENT_KINDS);
export type EventKind = z.infer<typeof EventKind>;

// -----------------------------------------------------------------
// An ISO-8601 string used for all `ts` fields on the wire.
// Python side emits this via Pydantic's datetime serialization; we
// validate minimally — just require a string that JSON.stringify round-
// trips cleanly. Further parsing (Date) is a consumer concern.
// -----------------------------------------------------------------

const Iso8601 = z.string().min(1);

// -----------------------------------------------------------------
// Payload schemas
// -----------------------------------------------------------------

export const UtterancePayload = z
  .object({
    kind: z.literal("utterance"),
    speaker: z.enum(["self", "peer"]),
    text: z.string(),
    confirmed: z.boolean(),
    ts_started: Iso8601,
    ts_ended: Iso8601,
  })
  .strict()
  .refine((p) => p.ts_ended >= p.ts_started, {
    message: "ts_ended must be >= ts_started",
    path: ["ts_ended"],
  });
export type UtterancePayload = z.infer<typeof UtterancePayload>;

export const TopicChangedPayload = z
  .object({
    kind: z.literal("topic_changed"),
    topic_id: z.string(),
    label: z.string(),
    prev_topic_id: z.string().nullable().default(null),
    confidence: z.number(),
  })
  .strict();
export type TopicChangedPayload = z.infer<typeof TopicChangedPayload>;

export const ToolStagedPayload = z
  .object({
    kind: z.literal("tool_staged"),
    staging_id: z.string(),
    tool: z.string(),
    args: z.record(z.string(), z.unknown()),
    rationale: z.string(),
    // `tool_kind` renamed from PRD's `kind: "local"|"cloud"` to avoid
    // shadowing the envelope-level discriminator. See schemas.py header.
    tool_kind: z.enum(["local", "cloud"]),
  })
  .strict();
export type ToolStagedPayload = z.infer<typeof ToolStagedPayload>;

export const ToolCommittedPayload = z
  .object({
    kind: z.literal("tool_committed"),
    staging_id: z.string(),
    tool: z.string(),
    args: z.record(z.string(), z.unknown()),
  })
  .strict();
export type ToolCommittedPayload = z.infer<typeof ToolCommittedPayload>;

export const ToolDiscardedPayload = z
  .object({
    kind: z.literal("tool_discarded"),
    staging_id: z.string(),
    reason: z.string(),
  })
  .strict();
export type ToolDiscardedPayload = z.infer<typeof ToolDiscardedPayload>;

export const ToolResultPayload = z
  .object({
    kind: z.literal("tool_result"),
    staging_id: z.string(),
    status: z.enum(["ok", "error"]),
    result: z.unknown(),
    summary: z.string(),
  })
  .strict();
export type ToolResultPayload = z.infer<typeof ToolResultPayload>;

export const CallStartedPayload = z
  .object({
    kind: z.literal("call_started"),
    caller_id: z.string(),
    callee_id: z.string(),
  })
  .strict();
export type CallStartedPayload = z.infer<typeof CallStartedPayload>;

export const CallEndedPayload = z
  .object({
    kind: z.literal("call_ended"),
    reason: z.enum(["hangup", "error", "timeout"]),
  })
  .strict();
export type CallEndedPayload = z.infer<typeof CallEndedPayload>;

// -----------------------------------------------------------------
// Discriminated union
// -----------------------------------------------------------------

export const EventPayload = z.discriminatedUnion("kind", [
  // .refine() wraps the raw object schema in a ZodEffects, which breaks
  // discriminatedUnion's direct literal inspection. Rebuild the raw
  // utterance schema inline for the union, and let EventEnvelope's
  // cross-field refinement catch the ts ordering invariant globally.
  z
    .object({
      kind: z.literal("utterance"),
      speaker: z.enum(["self", "peer"]),
      text: z.string(),
      confirmed: z.boolean(),
      ts_started: Iso8601,
      ts_ended: Iso8601,
    })
    .strict(),
  TopicChangedPayload,
  ToolStagedPayload,
  ToolCommittedPayload,
  ToolDiscardedPayload,
  ToolResultPayload,
  CallStartedPayload,
  CallEndedPayload,
]);
export type EventPayload = z.infer<typeof EventPayload>;

// -----------------------------------------------------------------
// Envelope
// -----------------------------------------------------------------

export const EventEnvelope = z
  .object({
    event_id: z.string(),
    call_id: z.string(),
    kind: EventKind,
    subject: z.string(),
    schema_version: z.string().default("1"),
    seq: z.number().int().nullable().default(null),
    ts: Iso8601,
    correlation_id: z.string().nullable().default(null),
    causation_id: z.string().nullable().default(null),
    payload: EventPayload,
  })
  .strict()
  .superRefine((env, ctx) => {
    if (env.subject !== env.kind) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `envelope.subject (${env.subject}) must equal envelope.kind (${env.kind})`,
        path: ["subject"],
      });
    }
    if (env.payload.kind !== env.kind) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `payload.kind (${env.payload.kind}) must equal envelope.kind (${env.kind})`,
        path: ["payload", "kind"],
      });
    }
    if (env.payload.kind === "utterance") {
      const p = env.payload;
      if (p.ts_ended < p.ts_started) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "ts_ended must be >= ts_started",
          path: ["payload", "ts_ended"],
        });
      }
    }
  });
export type EventEnvelope = z.infer<typeof EventEnvelope>;
