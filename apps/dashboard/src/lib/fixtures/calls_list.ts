// Hardcoded calls-list fixture for R-21. Phase 1.2: wire to WS-04 /users/:id/calls.

export type CallSummaryFixture = {
  id: string;
  caller_id: string;
  callee_id: string;
  started_at: string;
  ended_at: string | null;
  status: "ringing" | "connected" | "ended" | "failed";
  duration_seconds: number | null;
};

export const ALICE_CALLS: CallSummaryFixture[] = [
  {
    id: "call_salmon_demo",
    caller_id: "alice",
    callee_id: "bob",
    started_at: "2026-04-19T17:00:00Z",
    ended_at: "2026-04-19T17:00:22Z",
    status: "ended",
    duration_seconds: 22,
  },
  {
    id: "call_tuna_contradiction",
    caller_id: "alice",
    callee_id: "bob",
    started_at: "2026-04-19T18:00:00Z",
    ended_at: "2026-04-19T18:00:30Z",
    status: "ended",
    duration_seconds: 30,
  },
  {
    id: "call_oncall_demo",
    caller_id: "alice",
    callee_id: "bob",
    started_at: "2026-04-19T19:00:00Z",
    ended_at: null,
    status: "connected",
    duration_seconds: null,
  },
];
