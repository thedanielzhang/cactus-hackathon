/**
 * REST request / response Zod schemas — WS-04 (mocks-only phase).
 *
 * Twin of `cloud_server/db/schemas.py` (Pydantic). Every dashboard
 * consumer (WS-14 iOS, WS-15 desktop, WS-16 dashboard pages) parses
 * REST responses through these schemas — inline object literals for
 * REST shapes outside this file are a bug.
 *
 * Covered resources (from workstreams.md §WS-04):
 *   - `User`       — `UserOut`
 *   - `Contact`    — `ContactOut`, `ContactCreate`
 *   - `UserToolConfig` — `UserToolConfigOut`, `UserToolConfigUpdate`
 *   - `Call`       — `CallOut`
 *
 * Scope note: this file ships the flat per-row shapes from the WS-04
 * mocks-only brief. The richer `ToolConfigOut{user_id, entries[]}` +
 * `CallDetail{summary, transcript, tool_timeline}` shapes described
 * in test-plan-design-ws-04.md will be added in a follow-up once
 * WS-13 (merged tool view) and WS-01 (projections) land. Field names
 * are already chosen so the richer shape's row elements match what
 * we ship today.
 *
 * Event payloads (UtterancePayload, etc.) live in `./events.ts` and
 * are NOT re-declared here.
 *
 * All object schemas are `.strict()` — extra fields reject.
 */

import { z } from "zod";

// -----------------------------------------------------------------
// Shared enums
// -----------------------------------------------------------------

export const CALL_STATUSES = [
  "ringing",
  "connected",
  "ended",
  "failed",
] as const;
export const CallStatusSchema = z.enum(CALL_STATUSES);
export type CallStatus = z.infer<typeof CallStatusSchema>;

// -----------------------------------------------------------------
// ISO-8601 timestamp — same convention as events.ts. Minimal
// validation (non-empty string); `Date` parsing is a consumer
// concern.
// -----------------------------------------------------------------
const Iso8601 = z.string().min(1);

// -----------------------------------------------------------------
// User
// -----------------------------------------------------------------

export const UserOutSchema = z
  .object({
    id: z.string().min(1),
    display_name: z.string().min(1).max(80),
  })
  .strict();
export type UserOut = z.infer<typeof UserOutSchema>;

export const UserOutListSchema = z.array(UserOutSchema);
export type UserOutList = z.infer<typeof UserOutListSchema>;

// -----------------------------------------------------------------
// Contact
// -----------------------------------------------------------------

export const ContactOutSchema = z
  .object({
    id: z.string().min(1),
    owner_id: z.string().min(1),
    peer_id: z.string().min(1),
    display_name: z.string().min(1).max(80),
  })
  .strict();
export type ContactOut = z.infer<typeof ContactOutSchema>;

export const ContactOutListSchema = z.array(ContactOutSchema);
export type ContactOutList = z.infer<typeof ContactOutListSchema>;

export const ContactCreateSchema = z
  .object({
    peer_id: z.string().min(1),
    display_name: z.string().min(1).max(80),
  })
  .strict();
export type ContactCreate = z.infer<typeof ContactCreateSchema>;

// -----------------------------------------------------------------
// UserToolConfig
// -----------------------------------------------------------------

export const UserToolConfigOutSchema = z
  .object({
    user_id: z.string().min(1),
    tool_name: z.string().min(1),
    enabled: z.boolean(),
    trigger_override: z.string().nullable().default(null),
  })
  .strict();
export type UserToolConfigOut = z.infer<typeof UserToolConfigOutSchema>;

export const UserToolConfigUpdateSchema = z
  .object({
    tool_name: z.string().min(1),
    enabled: z.boolean(),
    trigger_override: z.string().optional(),
  })
  .strict();
export type UserToolConfigUpdate = z.infer<typeof UserToolConfigUpdateSchema>;

// -----------------------------------------------------------------
// Call
// -----------------------------------------------------------------

export const CallOutSchema = z
  .object({
    id: z.string().min(1),
    caller_id: z.string().min(1),
    callee_id: z.string().min(1),
    started_at: Iso8601,
    ended_at: Iso8601.nullable().default(null),
    status: CallStatusSchema,
  })
  .strict()
  .refine(
    (c) => c.ended_at === null || c.ended_at >= c.started_at,
    { message: "ended_at must be >= started_at", path: ["ended_at"] },
  )
  .refine(
    (c) =>
      !(c.status === "ringing" || c.status === "connected") ||
      c.ended_at === null,
    {
      message: "status 'ringing'/'connected' must not carry an ended_at",
      path: ["ended_at"],
    },
  );
export type CallOut = z.infer<typeof CallOutSchema>;

export const CallOutListSchema = z.array(CallOutSchema);
export type CallOutList = z.infer<typeof CallOutListSchema>;
