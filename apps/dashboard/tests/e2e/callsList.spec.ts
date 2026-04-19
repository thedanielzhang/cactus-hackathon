import { test, expect } from "@playwright/test";

/**
 * WS-16 R-21 — call-history list acceptance.
 *
 * Asserts the list page renders the three demo calls from the fixture
 * (salmon, tuna-contradiction, on-call) and that each row links to
 * the detail page route expected by R-21.
 */
test.describe("CallsListPage — alice", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/dashboard/users/alice/calls");
    await expect(page.locator('[data-page="calls-list"]')).toBeVisible();
  });

  test("page is scoped to alice via data-user-id", async ({ page }) => {
    await expect(page.locator('[data-page="calls-list"]')).toHaveAttribute(
      "data-user-id",
      "alice",
    );
  });

  test("renders three demo calls in the calls table", async ({ page }) => {
    const rows = page.locator(
      '[data-testid="calls-table"] tbody tr[data-call-id]',
    );
    await expect(rows).toHaveCount(3);
  });

  test("each row links to the call-detail route", async ({ page }) => {
    const links = page.locator(
      '[data-testid="calls-table"] a[data-testid^="call-link-"]',
    );
    const count = await links.count();
    expect(count).toBe(3);
    for (let i = 0; i < count; i++) {
      const href = await links.nth(i).getAttribute("href");
      expect(href).toMatch(/^\/dashboard\/calls\/[\w-]+$/);
    }
  });

  test("click into a call navigates to the detail page", async ({ page }) => {
    const first = page.locator('a[data-testid^="call-link-"]').first();
    const href = await first.getAttribute("href");
    await first.click();
    await expect(page).toHaveURL(new RegExp(href!.replace(/\//g, "\\/") + "$"));
    await expect(page.locator('[data-page="call-detail"]')).toBeVisible();
  });
});
