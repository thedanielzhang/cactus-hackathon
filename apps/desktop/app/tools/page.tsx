"use client";

/**
 * WS-15 /tools page — TanStack-Query-backed, read-only tool list.
 *
 * DEC-027 remediation: replaces the direct `MOCK_TOOLS` import with
 * `useToolsQuery()`. Read-only per R-11/R-19 (toggling happens in the
 * dashboard, WS-16). When WS-13's `/users/:id/tools` endpoint lands,
 * the queryFn swaps in a real `fetch` + Zod parse with no changes to
 * this component.
 */

import { useToolsQuery } from "../../src/lib/query/hooks";

export default function ToolsPage(): JSX.Element {
  const { data, isLoading, isError } = useToolsQuery("alice");

  return (
    <main style={{ padding: 24, maxWidth: 640, margin: "0 auto" }}>
      <h1>Tools</h1>
      <p style={{ color: "#666" }}>
        Read-only. Edit tool config in the dashboard (R-19).
      </p>
      {isLoading ? (
        <div data-testid="tools-loading" style={{ color: "#888" }}>
          Loading…
        </div>
      ) : isError ? (
        <div data-testid="tools-error" style={{ color: "#c62828" }}>
          Could not load tools.
        </div>
      ) : (
        <ul
          data-testid="tools-list"
          style={{ listStyle: "none", padding: 0 }}
        >
          {(data ?? []).map((t) => (
            <li
              key={t.name}
              data-testid="tool-row"
              data-tool-name={t.name}
              data-tool-kind={t.kind}
              data-enabled={String(t.enabled)}
              style={{
                padding: "12px 16px",
                borderBottom: "1px solid #eee",
                opacity: t.enabled ? 1 : 0.5,
              }}
            >
              <div>
                <strong>{t.name}</strong>
                <span
                  style={{
                    marginLeft: 8,
                    padding: "2px 6px",
                    border: "1px solid #ccc",
                    borderRadius: 4,
                    fontSize: 12,
                  }}
                >
                  {t.kind}
                </span>
                <span style={{ marginLeft: 8, color: "#888" }}>
                  enabled: {t.enabled ? "yes" : "no"}
                </span>
              </div>
              <div style={{ color: "#444", fontSize: 14, marginTop: 4 }}>
                {t.description}
              </div>
            </li>
          ))}
        </ul>
      )}
      <nav style={{ marginTop: 24 }}>
        <a href="/contacts">Contacts</a>
      </nav>
    </main>
  );
}
