import { test, expect } from "@playwright/test";

/**
 * WS-16 R-20 — contacts page acceptance.
 *
 * Asserts the contacts table renders Alice's fixture rows with the
 * load-bearing DOM attributes (`data-contact-id`, column structure).
 * Add/edit/delete mutations are Phase 1.3 (msw optimistic updates);
 * this spec locks the shape the page commits to.
 */
test.describe("ContactsPage — alice", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/dashboard/users/alice/contacts");
    await expect(page.locator('[data-page="contacts"]')).toBeVisible();
  });

  test("page is scoped to alice via data-user-id", async ({ page }) => {
    await expect(page.locator('[data-page="contacts"]')).toHaveAttribute(
      "data-user-id",
      "alice",
    );
  });

  test("renders the contacts table with at least one row", async ({ page }) => {
    const rows = page.locator(
      '[data-testid="contacts-table"] tbody tr[data-contact-id]',
    );
    const count = await rows.count();
    expect(count).toBeGreaterThan(0);
  });

  test("Bob appears with a code-tagged peer_id", async ({ page }) => {
    const bobRow = page.locator('tr[data-contact-id]').filter({ hasText: "Bob" });
    await expect(bobRow).toHaveCount(1);
    await expect(bobRow.locator("code")).toBeVisible();
  });

  test("add-contact button is present", async ({ page }) => {
    await expect(page.locator('[data-testid="contacts-add"]')).toBeVisible();
  });
});
