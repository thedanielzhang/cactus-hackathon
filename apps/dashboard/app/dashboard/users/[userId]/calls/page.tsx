// R-21 Call history list — mocks-only scaffold.
// Phase 1.2 TODO: TanStack Query against WS-04 /users/:id/calls; shadcn <DataTable>;
// clicking a row should route to /dashboard/calls/[callId] via next/navigation.

import Link from "next/link";
import { ALICE_CALLS } from "../../../../../src/lib/fixtures/calls_list";
import { USERS_BY_ID } from "../../../../../src/lib/fixtures/users";

type Props = {
  params: Promise<{ userId: string }>;
};

function formatDuration(sec: number | null): string {
  if (sec == null) return "—";
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export default async function CallsListPage({ params }: Props) {
  const { userId } = await params;
  return renderCallsList(userId);
}

/**
 * Pure-sync render for Storybook (async server components don't render
 * in Storybook under React 18). The live Next.js route still uses the
 * async default export.
 */
export function renderCallsList(userId: string) {
  const user = USERS_BY_ID[userId] ?? USERS_BY_ID.alice;
  const calls = ALICE_CALLS;

  return (
    <main data-page="calls-list" data-user-id={userId} style={{ padding: 24 }}>
      <h1>Call history — {user.display_name}</h1>

      <table
        data-testid="calls-table"
        style={{ borderCollapse: "collapse", marginTop: 16, width: "100%" }}
      >
        <thead>
          <tr>
            <th style={th}>Call id</th>
            <th style={th}>Caller</th>
            <th style={th}>Callee</th>
            <th style={th}>Started</th>
            <th style={th}>Status</th>
            <th style={th}>Duration</th>
            <th style={th}></th>
          </tr>
        </thead>
        <tbody>
          {calls.map((c) => (
            <tr key={c.id} data-call-id={c.id}>
              <td style={td}>
                <code>{c.id}</code>
              </td>
              <td style={td}>{c.caller_id}</td>
              <td style={td}>{c.callee_id}</td>
              <td style={td}>{c.started_at}</td>
              <td style={td}>{c.status}</td>
              <td style={td}>{formatDuration(c.duration_seconds)}</td>
              <td style={td}>
                <Link href={`/dashboard/calls/${c.id}`} data-testid={`call-link-${c.id}`}>
                  Open
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </main>
  );
}

const th: React.CSSProperties = {
  textAlign: "left",
  borderBottom: "1px solid #ddd",
  padding: "8px 12px",
  fontWeight: 600,
};
const td: React.CSSProperties = {
  borderBottom: "1px solid #eee",
  padding: "8px 12px",
  verticalAlign: "top",
};
