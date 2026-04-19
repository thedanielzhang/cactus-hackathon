import { test, expect } from "@playwright/test";

/**
 * WS-16 R-21 — call-detail page acceptance.
 *
 * This is the single most load-bearing WS-16 assertion: the
 * `data-staging-id` DOM attribute appears on every staged/committed/
 * discarded/result card AND matching staged/committed pairs share the
 * same staging_id (verified via DOM introspection, NOT pixels).
 *
 * Backed by the in-process salmon-script fixture (`src/lib/fixtures/
 * call_detail.ts`), not a live backend.
 */
test.describe("CallDetailPage — salmon demo", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/dashboard/calls/call_salmon_demo");
    await expect(page.locator('[data-page="call-detail"]')).toBeVisible();
  });

  test("renders <main> with data-call-id + topic timeline", async ({ page }) => {
    await expect(page.locator('main[data-page="call-detail"]')).toHaveAttribute(
      "data-call-id",
      "call_salmon_demo",
    );
    await expect(page.locator('[data-testid="call-timeline"]')).toBeVisible();
  });

  test("no orphan tool events — staged/committed/discarded/result all correlate", async ({
    page,
  }) => {
    // If orphans exist the page shows a banner; fail if it does.
    await expect(page.locator('[data-testid="orphans-banner"]')).toHaveCount(0);
  });

  test("every staged card has a matching committed-or-discarded with same staging_id", async ({
    page,
  }) => {
    const stagedIds = await page
      .locator('[data-decision="staged"][data-staging-id]')
      .evaluateAll((nodes) =>
        nodes.map((n) => (n as HTMLElement).dataset.stagingId!),
      );
    expect(stagedIds.length).toBeGreaterThan(0);

    for (const stagingId of stagedIds) {
      const partners = page.locator(
        `[data-staging-id="${stagingId}"][data-decision="committed"], [data-staging-id="${stagingId}"][data-decision="discarded"]`,
      );
      await expect(partners).toHaveCount(1);
    }
  });

  test("salmon staging_id aaa111aaa111 is committed; tuna bbb222bbb222 is discarded", async ({
    page,
  }) => {
    await expect(
      page.locator(
        '[data-staging-id="aaa111aaa111"][data-decision="committed"]',
      ),
    ).toHaveCount(1);
    await expect(
      page.locator(
        '[data-staging-id="bbb222bbb222"][data-decision="discarded"]',
      ),
    ).toHaveCount(1);
  });

  test("parts are rendered in (ts, seq) non-decreasing order", async ({
    page,
  }) => {
    const rows = await page
      .locator("[data-part-index]")
      .evaluateAll((nodes) =>
        nodes.map((n) => ({
          idx: Number((n as HTMLElement).dataset.partIndex),
          ts: (n as HTMLElement).dataset.ts!,
          seq: Number((n as HTMLElement).dataset.seq),
          kind: (n as HTMLElement).dataset.partKind!,
        })),
      );
    expect(rows.length).toBeGreaterThan(0);
    for (let i = 1; i < rows.length; i++) {
      const prev = rows[i - 1];
      const curr = rows[i];
      if (prev.ts === curr.ts) {
        expect(curr.seq).toBeGreaterThanOrEqual(prev.seq);
      } else {
        expect(curr.ts >= prev.ts).toBe(true);
      }
    }
  });

  test("salmon-timeline visual-contract: bg-salmon-200 class on a topic divider", async ({
    page,
  }) => {
    await expect(
      page.locator(".topic-divider.bg-salmon-200").first(),
    ).toBeVisible();
  });
});
