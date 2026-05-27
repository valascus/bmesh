import { expect, test } from "@playwright/test";

test("expands and collapses detail rows from keyboard focus", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => "gridApi" in window, undefined, { timeout: 10_000 });
  await expect(page.locator('[role="grid"]')).toBeVisible();
  await expect(page.locator('[data-bgrid-row-id="0"]')).toBeVisible();

  await page.locator(".bgrid-viewport").focus();
  await page.evaluate(() => {
    (
      window as unknown as {
        gridApi: { focusCell: (rowId: string, columnId: string) => { ok: boolean } };
      }
    ).gridApi.focusCell("0", "id");
  });

  const parentRow = page.locator('[role="row"][data-bgrid-row-id="0"]');
  await page.keyboard.press("ArrowRight");

  await expect(page.locator('[role="row"][data-bgrid-row-id^="detail:0"]').first()).toBeVisible();
  await expect(parentRow).toHaveAttribute("aria-expanded", "true");

  await page.keyboard.press("ArrowLeft");
  await expect(page.locator('[role="row"][data-bgrid-row-id^="detail:"]')).toHaveCount(0);
  await expect(parentRow).toHaveAttribute("aria-expanded", "false");
});
