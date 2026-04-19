/**
 * WS-14 unit tests — R-16 Tools screen.
 *
 * Pinned by `test-plan-design-ws-14.md` §Unit tests → Tools screen.
 * The Phase 1.1 Tools screen reads from `devToolCatalog` (6 tools, mix
 * of local + cloud). These tests assert read-only render per R-16:
 * name + kind badge ("on-device" vs "cloud") + description + footer
 * "Manage in dashboard" note. No toggle controls (spec: toggling
 * happens on the web).
 */
import React from "react";
import { afterEach, describe, expect, test } from "vitest";
import { cleanup, render } from "@testing-library/react";
import ToolsScreen from "../../../app/(tabs)/tools";
import { devToolCatalog } from "../../lib/fixtures";

afterEach(cleanup);

describe("ToolsScreen (R-16)", () => {
  test("renders one row per tool in the fixture", () => {
    const { getAllByTestId } = render(<ToolsScreen />);
    const rows = getAllByTestId("tool-row");
    expect(rows.length).toBe(devToolCatalog.length);
  });

  test("local tool rows show the on-device badge text", () => {
    const { getAllByText } = render(<ToolsScreen />);
    const locals = devToolCatalog.filter((t) => t.kind === "local");
    const onDeviceBadges = getAllByText("on-device");
    expect(onDeviceBadges.length).toBe(locals.length);
  });

  test("cloud tool rows show the cloud badge text", () => {
    const { getAllByText } = render(<ToolsScreen />);
    const clouds = devToolCatalog.filter((t) => t.kind === "cloud");
    const cloudBadges = getAllByText("cloud");
    expect(cloudBadges.length).toBe(clouds.length);
  });

  test("each tool's name + description text is visible", () => {
    const { getByText } = render(<ToolsScreen />);
    for (const t of devToolCatalog) {
      expect(getByText(t.name)).toBeInTheDocument();
      expect(getByText(t.description)).toBeInTheDocument();
    }
  });

  test("'Manage in dashboard' footer note is present (R-16 spec)", () => {
    const { getByText } = render(<ToolsScreen />);
    expect(getByText("Manage in dashboard")).toBeInTheDocument();
  });

  test("no toggle/switch controls (read-only; toggling happens on web)", () => {
    const { queryAllByRole } = render(<ToolsScreen />);
    // The page should contain no <input type="checkbox">-like controls
    // and no switch roles. Rows themselves are <div> — not interactive.
    expect(queryAllByRole("switch")).toHaveLength(0);
    expect(queryAllByRole("checkbox")).toHaveLength(0);
  });
});
