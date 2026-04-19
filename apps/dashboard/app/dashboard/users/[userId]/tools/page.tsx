"use client";

// R-19 Tool Config page — mocks-only scaffold.
// Phase 1.2 TODO: TanStack Query fetch GET /users/:id/tools (WS-13),
// react-hook-form + zod, shadcn <Switch>/<Textarea>, PUT /users/:id/tool-config (WS-04).

import { use, useState } from "react";
import { ALICE_TOOLS, type ToolCatalogEntry } from "../../../../../src/lib/fixtures/tools";
import { USERS_BY_ID } from "../../../../../src/lib/fixtures/users";

type Props = {
  params: Promise<{ userId: string }>;
};

export default function ToolConfigPage({ params }: Props) {
  const { userId } = use(params);
  return <ToolConfigPageBody userId={userId} />;
}

/**
 * Sync-rendered body. Exported for Storybook (React 18 doesn't have
 * real `use()` in the storybook-bundled React). Next.js route still
 * uses the async default export above.
 */
export function ToolConfigPageBody({ userId }: { userId: string }) {
  const user = USERS_BY_ID[userId] ?? USERS_BY_ID.alice;
  const [tools, setTools] = useState<ToolCatalogEntry[]>(ALICE_TOOLS);

  const toggle = (name: string) => {
    setTools((prev) =>
      prev.map((t) => (t.name === name ? { ...t, enabled: !t.enabled } : t)),
    );
  };

  const updateOverride = (name: string, value: string) => {
    setTools((prev) =>
      prev.map((t) =>
        t.name === name ? { ...t, trigger_override: value || null } : t,
      ),
    );
  };

  // Save is intentionally a no-op in Phase 1.1 (mocks-only).
  const onSave = () => {
    // Phase 1.2: PUT /users/:id/tool-config with the current `tools` array
    // via TanStack Query mutation + optimistic update.
    console.info("[mock] would PUT tool-config for", userId, tools);
  };

  return (
    <main data-page="tool-config" data-user-id={userId} style={{ padding: 24 }}>
      <h1>Tool config — {user.display_name}</h1>
      <p style={{ color: "#666" }}>
        Toggle which tools the agent may stage during {user.display_name}&apos;s
        calls. Phase 1.2 will persist via PUT /users/{userId}/tool-config.
      </p>

      <table
        data-testid="tool-config-table"
        style={{ borderCollapse: "collapse", marginTop: 16, width: "100%" }}
      >
        <thead>
          <tr>
            <th style={th}>Tool</th>
            <th style={th}>Kind</th>
            <th style={th}>Description</th>
            <th style={th}>Trigger override</th>
            <th style={th}>Enabled</th>
          </tr>
        </thead>
        <tbody>
          {tools.map((t) => (
            <tr key={t.name} data-tool-name={t.name}>
              <td style={td}>
                <code>{t.name}</code>
              </td>
              <td style={td}>{t.kind}</td>
              <td style={td}>{t.description}</td>
              <td style={td}>
                <textarea
                  aria-label={`${t.name} trigger override`}
                  defaultValue={t.trigger_override ?? ""}
                  onChange={(e) => updateOverride(t.name, e.target.value)}
                  rows={2}
                  style={{ width: "100%", fontFamily: "inherit" }}
                />
              </td>
              <td style={td}>
                <label>
                  <input
                    type="checkbox"
                    aria-label={`${t.name} enabled`}
                    checked={t.enabled}
                    onChange={() => toggle(t.name)}
                  />
                  <span style={{ marginLeft: 6 }}>
                    {t.enabled ? "on" : "off"}
                  </span>
                </label>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <button
        type="button"
        onClick={onSave}
        data-testid="tool-config-save"
        style={{ marginTop: 16, padding: "8px 16px" }}
      >
        Save (no-op)
      </button>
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
