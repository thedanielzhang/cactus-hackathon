// WS-16 dashboard root landing page. Simple link directory for the
// Playwright acceptance specs + humans poking around locally.

import Link from "next/link";

export default function DashboardHome() {
  return (
    <main data-page="home" style={{ padding: 24 }}>
      <h1>Cactus Dashboard</h1>
      <ul>
        <li>
          <Link href="/dashboard/users/alice/contacts" data-testid="link-contacts">
            Contacts (alice)
          </Link>
        </li>
        <li>
          <Link href="/dashboard/users/alice/tools" data-testid="link-tools">
            Tool config (alice)
          </Link>
        </li>
        <li>
          <Link href="/dashboard/users/alice/calls" data-testid="link-calls">
            Call history (alice)
          </Link>
        </li>
        <li>
          <Link href="/dashboard/calls/call_salmon_demo" data-testid="link-detail">
            Call detail — salmon demo
          </Link>
        </li>
      </ul>
    </main>
  );
}
