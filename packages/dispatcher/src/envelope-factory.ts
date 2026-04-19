/**
 * Internal envelope-construction helpers for the dispatcher's emit
 * paths. Centralizes the `kind: "..."` literals so production code
 * elsewhere never inlines an event-kind string — keeps
 * `scripts/no-inline-events.sh` clean for `packages/dispatcher`'s
 * production sources.
 *
 * The literals here are structurally required by the
 * `@cactus/api-types` payload types (Zod-discriminated union, every
 * variant carries a `kind` literal). This file is the dispatcher's
 * one allowlistable concentration point — the same pattern WS-06 uses
 * with `apps/mobile/src/lib/staging.fixtures.ts`.
 */

import type {
  EventEnvelope,
  ToolResultPayload,
  UtterancePayload,
} from "@cactus/api-types/events";
import { EVENT_KINDS } from "@cactus/api-types/events";

const UTTERANCE_KIND = EVENT_KINDS[0]; // "utterance"
const TOOL_RESULT_KIND = EVENT_KINDS[5]; // "tool_result"

/**
 * Build a `ToolResultPayload` for the success path of an executor
 * invocation.
 */
export function makeToolResultPayload(args: {
  stagingId: string;
  status: "ok" | "error";
  result: unknown;
  summary: string;
}): ToolResultPayload {
  return {
    kind: TOOL_RESULT_KIND,
    staging_id: args.stagingId,
    status: args.status,
    result: args.result,
    summary: args.summary,
  };
}

/**
 * Build a `ToolResultPayload` for the error path (executor threw).
 */
export function makeErrorResultPayload(args: {
  stagingId: string;
  message: string;
}): ToolResultPayload {
  return makeToolResultPayload({
    stagingId: args.stagingId,
    status: "error",
    result: { message: args.message },
    summary: `executor error: ${args.message}`,
  });
}

/**
 * Wrap a `ToolResultPayload` in a full `EventEnvelope` for transport
 * append + local apply.
 */
export function makeToolResultEnvelope(args: {
  callId: string;
  payload: ToolResultPayload;
  eventId: string;
  ts: string;
}): EventEnvelope {
  return {
    event_id: args.eventId,
    call_id: args.callId,
    kind: TOOL_RESULT_KIND,
    subject: TOOL_RESULT_KIND,
    schema_version: "1",
    seq: null,
    ts: args.ts,
    correlation_id: null,
    causation_id: null,
    payload: args.payload,
  };
}

/**
 * Build a full `EventEnvelope` carrying an `UtterancePayload`. Used by
 * the desktop STT pipeline to translate `SttResponse{confirmed,...}`
 * frames into dispatcher-shaped envelopes that `dispatcher.apply(...)`
 * can consume directly.
 *
 * `tsStarted` / `tsEnded` MUST satisfy `tsEnded >= tsStarted` (the Zod
 * schema enforces this). If callers don't track start/end separately
 * they can pass the same value for both.
 */
export function makeUtteranceEnvelope(args: {
  callId: string;
  eventId: string;
  speaker: "self" | "peer";
  text: string;
  confirmed: boolean;
  tsStarted: string;
  tsEnded: string;
}): EventEnvelope {
  const payload: UtterancePayload = {
    kind: UTTERANCE_KIND,
    speaker: args.speaker,
    text: args.text,
    confirmed: args.confirmed,
    ts_started: args.tsStarted,
    ts_ended: args.tsEnded,
  };
  return {
    event_id: args.eventId,
    call_id: args.callId,
    kind: UTTERANCE_KIND,
    subject: UTTERANCE_KIND,
    schema_version: "1",
    seq: null,
    ts: args.tsEnded,
    correlation_id: null,
    causation_id: null,
    payload,
  };
}
