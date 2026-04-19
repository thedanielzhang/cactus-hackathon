// R-21 Call detail page — Phase 1.2 (impl-and-verify).
//
// LOAD-BEARING CONTRACT (WS-16 acceptance, plan.md CP3 dry-run §6):
// `tool_staged` cards and their matching `tool_committed` /
// `tool_discarded` / `tool_result` cards expose `data-staging-id` as a
// React-prop-driven DOM attribute. React DevTools and the integration
// test verify correlation by *attribute*, not by visual color. The
// staging_id formula is DEC-002:
//
//   staging_id = sha256(call_id + "\0" + topic_id + "\0" + tool + "\0"
//                       + canonical_args_json)[:12]
//
// This page does NOT compute staging_ids itself — it consumes them as
// they appear on the projection emitted by WS-01.
//
// DOM contracts emitted (used by both the integration tests and any
// future Storybook a11y pass):
//   - data-page="call-detail"
//   - data-call-id={call.id} on <main>
//   - data-testid="call-timeline" on the <ol>
//   - data-part-index, data-part-kind, data-ts, data-seq on every <li>
//   - data-staging-id on every staged/committed/discarded/result card
//   - data-decision="staged"|"committed"|"discarded" on tool group root
//   - className="topic-divider bg-salmon-200" on TopicDivider
//
// Phase 1.3 polish: shadcn Card with matching left-border per
// staging_id group; Tailwind salmon palette; Storybook stories.
//
// DEC-001 reminder: render UI from payload.tool_kind on tool_staged
// (not from envelope `kind` — that's the discriminator).

import { CALL_DETAILS_BY_ID, SALMON_CALL_DETAIL } from "../../../../src/lib/fixtures/call_detail";
import {
  correlateByStagingId,
  decisionFor,
  sortParts,
  type Part,
  type ToolCommittedPart,
  type ToolDiscardedPart,
  type ToolResultPart,
  type ToolStagedPart,
  type TopicChangedPart,
  type UtterancePart,
} from "../../../../src/lib/parts";

type Props = {
  // Next.js 15 wraps dynamic route params in a Promise. Stories pass
  // `params={Promise.resolve({ callId: "…" })}`; awaiting a plain
  // object is also safe.
  params: Promise<{ callId: string }>;
};

export default async function CallDetailPage({ params }: Props) {
  const { callId } = await params;
  return renderCallDetail(callId);
}

/**
 * Pure, synchronous render of the call-detail page for a given callId.
 * Exposed so Storybook (which can't await server components in React 18)
 * can render the same tree as Next.js.
 */
export function renderCallDetail(callId: string) {
  const call = CALL_DETAILS_BY_ID[callId] ?? SALMON_CALL_DETAIL;
  const parts = sortParts(call.parts as Part[]);

  const { groups, orphans } = correlateByStagingId(parts);
  const groupByStagingId = new Map(groups.map((g) => [g.staging_id, g]));

  return (
    <main
      data-page="call-detail"
      data-call-id={call.id}
      style={{ padding: 24, maxWidth: 900 }}
    >
      <h1>Call {call.id}</h1>
      <p style={{ color: "#666" }}>
        {call.caller_id} → {call.callee_id} · started {call.started_at}
        {call.ended_at ? ` · ended ${call.ended_at}` : " · in progress"}
      </p>

      {orphans.length > 0 ? (
        <div
          data-testid="orphans-banner"
          data-orphan-count={orphans.length}
          style={{
            background: "#fff7e6",
            border: "1px solid #d99",
            padding: 8,
            margin: "8px 0",
            fontSize: 13,
          }}
        >
          {orphans.length} orphan tool event(s) — staging_id mismatch.
        </div>
      ) : null}

      <ol
        data-testid="call-timeline"
        style={{ listStyle: "none", padding: 0, marginTop: 16 }}
      >
        {parts.map((p, i) => (
          <li
            key={`${p.ts}-${p.seq}-${p.kind}`}
            data-part-index={i}
            data-part-kind={p.kind}
            data-ts={p.ts}
            data-seq={p.seq}
            style={{ marginBottom: 8 }}
          >
            {renderPart(p, groupByStagingId)}
          </li>
        ))}
      </ol>
    </main>
  );
}

type GroupMap = Map<string, ReturnType<typeof correlateByStagingId>["groups"][number]>;

function renderPart(p: Part, groups: GroupMap) {
  switch (p.kind) {
    case "utterance":
      return <UtteranceCard part={p} />;
    case "topic_changed":
      return <TopicDivider part={p} />;
    case "tool_staged":
      return <StagedCard part={p} decision={decisionFor(groups.get(p.staging_id) ?? { staging_id: p.staging_id, staged: p })} />;
    case "tool_committed":
      return <CommittedCard part={p} />;
    case "tool_discarded":
      return <DiscardedCard part={p} />;
    case "tool_result":
      return <ResultCard part={p} />;
    default: {
      // Exhaustiveness — compile-time canary for a new payload kind.
      const _exhaustive: never = p;
      return null;
    }
  }
}

function UtteranceCard({ part }: { part: UtterancePart }) {
  const mine = part.payload.speaker === "self";
  return (
    <div
      data-speaker={part.payload.speaker}
      style={{
        border: "1px solid #ddd",
        borderRadius: 6,
        padding: "8px 12px",
        background: mine ? "#f0f6ff" : "#fff7f0",
      }}
    >
      <div style={{ fontSize: 12, color: "#666" }}>
        {part.payload.speaker} · {part.ts}
      </div>
      <div>{part.payload.text}</div>
    </div>
  );
}

function TopicDivider({ part }: { part: TopicChangedPart }) {
  return (
    <div
      data-topic-id={part.payload.topic_id}
      className="topic-divider bg-salmon-200"
      style={{
        padding: "6px 12px",
        margin: "12px 0",
        background: "#ffe4e1",
        borderLeft: "4px solid #fa8072",
        fontWeight: 600,
      }}
    >
      Topic: {part.payload.label}
    </div>
  );
}

function StagedCard({
  part,
  decision,
}: {
  part: ToolStagedPart;
  decision: "staged" | "committed" | "discarded";
}) {
  // Final decision drives the card's visual state — so when committed
  // arrives later in the timeline the staged card shows muted; when
  // discarded the staged card shows struck-through. The staged card
  // itself carries `data-decision="staged"` since this IS the staged
  // card; the eventual committed/discarded card carries its own
  // `data-decision`. The integration test asserts that for every
  // staging_id with a staged card, the matching committed-or-discarded
  // card exists and shares the staging_id.
  const muted = decision !== "staged";
  return (
    <div
      data-staging-id={part.staging_id}
      data-decision="staged"
      data-resolution={decision}
      style={{
        border: "1px dashed #888",
        borderRadius: 6,
        padding: 12,
        background: "#fafafa",
        opacity: muted ? 0.6 : 1,
      }}
    >
      <div style={{ fontSize: 12, color: "#666" }}>
        staged · <code>{part.staging_id}</code> · {part.ts}
      </div>
      <div style={{ fontWeight: 600 }}>{part.payload.tool}</div>
      <div style={{ fontSize: 13, color: "#555" }}>{part.payload.reason}</div>
      <pre style={preStyle}>{JSON.stringify(part.payload.args, null, 2)}</pre>
    </div>
  );
}

function CommittedCard({ part }: { part: ToolCommittedPart }) {
  return (
    <div
      data-staging-id={part.staging_id}
      data-decision="committed"
      style={{
        border: "1px solid #2a7",
        borderRadius: 6,
        padding: 12,
        background: "#f1fbf4",
      }}
    >
      <div style={{ fontSize: 12, color: "#2a7" }}>
        committed · <code>{part.staging_id}</code> · {part.ts}
      </div>
      <div style={{ fontWeight: 600 }}>{part.payload.tool}</div>
      <div style={{ fontSize: 13 }}>{part.payload.result_summary}</div>
      <pre style={preStyle}>{JSON.stringify(part.payload.args, null, 2)}</pre>
    </div>
  );
}

function DiscardedCard({ part }: { part: ToolDiscardedPart }) {
  return (
    <div
      data-staging-id={part.staging_id}
      data-decision="discarded"
      style={{
        border: "1px solid #c44",
        borderRadius: 6,
        padding: 12,
        background: "#fff1f1",
        opacity: 0.85,
      }}
    >
      <div style={{ fontSize: 12, color: "#c44" }}>
        discarded · <code>{part.staging_id}</code> · {part.ts}
      </div>
      <div style={{ fontWeight: 600, textDecoration: "line-through" }}>
        {part.payload.tool}
      </div>
      <div style={{ fontSize: 13, color: "#a33" }}>{part.payload.reason}</div>
      <pre style={preStyle}>{JSON.stringify(part.payload.args, null, 2)}</pre>
    </div>
  );
}

function ResultCard({ part }: { part: ToolResultPart }) {
  return (
    <div
      data-staging-id={part.staging_id}
      data-decision="result"
      data-status={part.payload.status}
      style={{
        border: "1px solid #99c",
        borderRadius: 6,
        padding: 12,
        background: "#f4f5fb",
      }}
    >
      <div style={{ fontSize: 12, color: "#447" }}>
        result · <code>{part.staging_id}</code> · {part.ts}
      </div>
      <div style={{ fontSize: 13 }}>{part.payload.summary}</div>
      {part.payload.result !== undefined ? (
        <pre style={preStyle}>
          {JSON.stringify(part.payload.result, null, 2)}
        </pre>
      ) : null}
    </div>
  );
}

const preStyle: React.CSSProperties = {
  background: "#f4f4f4",
  padding: 8,
  borderRadius: 4,
  fontSize: 12,
  overflowX: "auto",
  margin: "6px 0 0",
};
