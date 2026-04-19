/**
 * WS-15 §U-2 — /tools page renders the read-only tool catalog.
 *
 * DEC-027 remediation: the page now reads via `useToolsQuery()`, so
 * every `render()` here wraps the tree in `QueryClientProvider` and
 * awaits query resolution before asserting on the rendered rows.
 */

import { describe, expect, it } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

import ToolsPage from "../page";
import { MOCK_TOOLS } from "../../../src/lib/fixtures";
import { QueryClientProvider } from "@tanstack/react-query";
import { createTestQueryClient } from "../../../src/lib/query/provider";

function renderWithQuery(ui: JSX.Element) {
  const client = createTestQueryClient();
  return render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

describe("ToolsPage (U-2)", () => {
  it("renders one row per MOCK_TOOLS entry, with kind + enabled attrs", async () => {
    const { container } = renderWithQuery(<ToolsPage />);
    await waitFor(() => {
      const rows = container.querySelectorAll<HTMLElement>(
        '[data-testid="tool-row"]',
      );
      expect(rows.length).toBe(MOCK_TOOLS.length);
    });
    for (const t of MOCK_TOOLS) {
      const row = container.querySelector<HTMLElement>(
        `[data-tool-name="${t.name}"]`,
      );
      expect(row).not.toBeNull();
      expect(row!.getAttribute("data-tool-kind")).toBe(t.kind);
      expect(row!.getAttribute("data-enabled")).toBe(String(t.enabled));
    }
  });

  it("disabled tools render at opacity 0.5", async () => {
    const { container } = renderWithQuery(<ToolsPage />);
    await waitFor(() => {
      const disabled = container.querySelector<HTMLElement>(
        '[data-enabled="false"]',
      );
      expect(disabled).not.toBeNull();
      expect(disabled!.style.opacity).toBe("0.5");
    });
  });

  it("is read-only: no Save button, no toggle switch (per R-11)", async () => {
    const { container } = renderWithQuery(<ToolsPage />);
    await waitFor(() => {
      expect(
        container.querySelector('[data-testid="tools-list"]'),
      ).not.toBeNull();
    });
    expect(screen.queryByRole("button", { name: /save/i })).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
  });
});
