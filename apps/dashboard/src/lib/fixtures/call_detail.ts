// Hardcoded call-detail fixture mimicking the salmon-script projection (WS-01 shape).
// Flat `parts[]` array sorted by (ts, seq). Exercises every `kind` WS-16 renders:
// utterance | topic_changed | tool_staged | tool_committed | tool_discarded.
// Phase 1.2: replace with WS-01 GET /calls/:id projection fetch.
//
// Staging correlation (for the R-21 data-staging-id DOM contract):
//   staging_id "aaa111aaa111" -> staged (salmon 15lb)  -> committed
//   staging_id "bbb222bbb222" -> staged (tuna 10lb)    -> discarded
//
// NOTE: A JSON mirror of this data lives at
// apps/dashboard/public/fixtures/call_detail.json so `python -m http.server`
// can serve it per the WS-16 acceptance spec.

export type UtterancePart = {
  kind: "utterance";
  ts: string;
  seq: number;
  payload: {
    speaker: "self" | "peer";
    text: string;
    confirmed: boolean;
  };
};

export type TopicChangedPart = {
  kind: "topic_changed";
  ts: string;
  seq: number;
  payload: {
    topic_id: string;
    label: string;
  };
};

export type ToolStagedPart = {
  kind: "tool_staged";
  ts: string;
  seq: number;
  staging_id: string;
  payload: {
    tool: string;
    args: Record<string, unknown>;
    reason: string;
  };
};

export type ToolCommittedPart = {
  kind: "tool_committed";
  ts: string;
  seq: number;
  staging_id: string;
  payload: {
    tool: string;
    args: Record<string, unknown>;
    result_summary: string;
  };
};

export type ToolDiscardedPart = {
  kind: "tool_discarded";
  ts: string;
  seq: number;
  staging_id: string;
  payload: {
    tool: string;
    args: Record<string, unknown>;
    reason: string;
  };
};

export type Part =
  | UtterancePart
  | TopicChangedPart
  | ToolStagedPart
  | ToolCommittedPart
  | ToolDiscardedPart;

export type CallDetailFixture = {
  id: string;
  caller_id: string;
  callee_id: string;
  started_at: string;
  ended_at: string | null;
  parts: Part[];
};

export const SALMON_CALL_DETAIL: CallDetailFixture = {
  id: "call_salmon_demo",
  caller_id: "alice",
  callee_id: "bob",
  started_at: "2026-04-19T17:00:00Z",
  ended_at: "2026-04-19T17:00:22Z",
  parts: [
    {
      kind: "utterance",
      ts: "2026-04-19T17:00:02.400Z",
      seq: 1,
      payload: {
        speaker: "self",
        text: "Hey Bob, I need salmon for tomorrow.",
        confirmed: true,
      },
    },
    {
      kind: "topic_changed",
      ts: "2026-04-19T17:00:02.500Z",
      seq: 2,
      payload: {
        topic_id: "t1",
        label: "introducing need",
      },
    },
    {
      kind: "utterance",
      ts: "2026-04-19T17:00:04.100Z",
      seq: 3,
      payload: {
        speaker: "peer",
        text: "How much do you need?",
        confirmed: true,
      },
    },
    {
      kind: "utterance",
      ts: "2026-04-19T17:00:06.400Z",
      seq: 4,
      payload: {
        speaker: "self",
        text: "I need 15 pounds of salmon.",
        confirmed: true,
      },
    },
    {
      kind: "topic_changed",
      ts: "2026-04-19T17:00:06.500Z",
      seq: 5,
      payload: {
        topic_id: "t2",
        label: "negotiating quantity",
      },
    },
    {
      kind: "tool_staged",
      ts: "2026-04-19T17:00:06.800Z",
      seq: 6,
      staging_id: "aaa111aaa111",
      payload: {
        tool: "check_local_inventory",
        args: { item: "salmon", quantity_lb: 15 },
        reason: "Caller requested salmon quantity; check inventory.",
      },
    },
    {
      kind: "tool_staged",
      ts: "2026-04-19T17:00:07.100Z",
      seq: 7,
      staging_id: "bbb222bbb222",
      payload: {
        tool: "check_local_inventory",
        args: { item: "tuna", quantity_lb: 10 },
        reason: "Speculative: caller may have meant tuna (hedge).",
      },
    },
    {
      kind: "utterance",
      ts: "2026-04-19T17:00:09.900Z",
      seq: 8,
      payload: {
        speaker: "peer",
        text: "Let me check inventory. We've got 25 pounds in stock.",
        confirmed: true,
      },
    },
    {
      kind: "tool_discarded",
      ts: "2026-04-19T17:00:10.100Z",
      seq: 9,
      staging_id: "bbb222bbb222",
      payload: {
        tool: "check_local_inventory",
        args: { item: "tuna", quantity_lb: 10 },
        reason: "Caller confirmed salmon; tuna hedge no longer needed.",
      },
    },
    {
      kind: "tool_committed",
      ts: "2026-04-19T17:00:10.200Z",
      seq: 10,
      staging_id: "aaa111aaa111",
      payload: {
        tool: "check_local_inventory",
        args: { item: "salmon", quantity_lb: 15 },
        result_summary: "OK: 25 lb salmon in stock, 15 lb reservable.",
      },
    },
    {
      kind: "topic_changed",
      ts: "2026-04-19T17:00:14.300Z",
      seq: 11,
      payload: {
        topic_id: "t3",
        label: "closing",
      },
    },
    {
      kind: "utterance",
      ts: "2026-04-19T17:00:19.900Z",
      seq: 12,
      payload: {
        speaker: "self",
        text: "Thanks Bob, I'll see you tomorrow.",
        confirmed: true,
      },
    },
  ],
};

export const CALL_DETAILS_BY_ID: Record<string, CallDetailFixture> = {
  [SALMON_CALL_DETAIL.id]: SALMON_CALL_DETAIL,
};
