import { expect, test } from "@playwright/test";

test("expands and collapses detail rows from keyboard focus", async ({ page }) => {
  await page.goto("/?example=detail");
  await page.waitForFunction(() => "gridApi" in window, undefined, { timeout: 10_000 });
  await expect(page.locator("[data-hbfs-grid-root]")).toBeVisible();
  await expect(page.locator('[data-hbfs-grid-row-id="0"]')).toBeVisible();

  await page.locator(".hbfs-grid-viewport").focus();
  await page.evaluate(() => {
    (
      window as unknown as {
        gridApi: { focusCell: (rowId: string, columnId: string) => { ok: boolean } };
      }
    ).gridApi.focusCell("0", "id");
  });

  // With detail rows configured the grid is a treegrid, so row aria-expanded/aria-level are valid.
  await expect(page.locator("[data-hbfs-grid-root]")).toHaveAttribute("role", "treegrid");

  const parentRow = page.locator('[role="row"][data-hbfs-grid-row-id="0"]');
  await page.keyboard.press("ArrowRight");

  const detailRow = page.locator('[role="row"][data-hbfs-grid-row-id^="detail:0"]').first();
  await expect(detailRow).toBeVisible();
  await expect(parentRow).toHaveAttribute("aria-expanded", "true");
  // The expanded parent is a top-level treeitem row; its detail child sits one level deeper.
  await expect(parentRow).toHaveAttribute("aria-level", "1");
  await expect(detailRow).toHaveAttribute("aria-level", "2");

  await page.keyboard.press("ArrowLeft");
  await expect(page.locator('[role="row"][data-hbfs-grid-row-id^="detail:"]')).toHaveCount(0);
  await expect(parentRow).toHaveAttribute("aria-expanded", "false");
});
