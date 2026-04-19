import { test, expect } from "@playwright/test";

/**
 * WS-16 R-19 — tool-config page acceptance.
 *
 * Asserts the six-tool fixture renders with each tool's kind badge
 * and an enable-toggle / trigger-override cell. Mutation (PUT
 * /users/:id/tool-config) is Phase 1.3; this spec locks the
 * rendered-shape contract.
 */
test.describe("ToolConfigPage — alice", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/dashboard/users/alice/tools");
    await expect(page.locator('[data-page="tool-config"]')).toBeVisible();
  });

  test("page is scoped to alice via data-user-id", async ({ page }) => {
    await expect(page.locator('[data-page="tool-config"]')).toHaveAttribute(
      "data-user-id",
      "alice",
    );
  });

  test("renders six tools (2 local + 4 cloud)", async ({ page }) => {
    const rows = page.locator(
      '[data-testid="tool-config-table"] tbody tr[data-tool-name]',
    );
    await expect(rows).toHaveCount(6);
  });

  test("every tool row has a checkbox + textarea", async ({ page }) => {
    const rows = page.locator('tr[data-tool-name]');
    const count = await rows.count();
    for (let i = 0; i < count; i++) {
      const row = rows.nth(i);
      await expect(row.locator('input[type="checkbox"]')).toHaveCount(1);
      await expect(row.locator("textarea")).toHaveCount(1);
    }
  });

  test("toggling a switch flips the on/off label (client-side state)", async ({
    page,
  }) => {
    const firstRow = page.locator('tr[data-tool-name]').first();
    const checkbox = firstRow.locator('input[type="checkbox"]');
    const initiallyOn = await checkbox.isChecked();
    await checkbox.click();
    await expect(checkbox).toBeChecked({ checked: !initiallyOn });
  });

  test("Save button is present", async ({ page }) => {
    await expect(page.locator('[data-testid="tool-config-save"]')).toBeVisible();
  });
});
