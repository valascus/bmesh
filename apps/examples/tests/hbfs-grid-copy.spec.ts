import { expect, test } from "@playwright/test";

test("copies the selected cell range as TSV", async ({ context, page }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/?example=interactions");
  await page.waitForFunction(() => "gridApi" in window, undefined, { timeout: 10_000 });
  await expect(page.locator('[data-hbfs-grid-row-id="0"]')).toBeVisible();

  await page.locator(".hbfs-grid-viewport").focus();
  await page.evaluate(() => {
    (
      window as unknown as {
        gridApi: { focusCell: (rowId: string, columnId: string) => { ok: boolean } };
      }
    ).gridApi.focusCell("0", "id");
  });

  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Control+C");

  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe("0\tAccount 000000\r\n1\tAccount 000001");
});

test("announces Ctrl+C when no cell or range is selected", async ({ page }) => {
  await page.goto("/?example=interactions");
  await page.waitForFunction(() => "gridApi" in window, undefined, { timeout: 10_000 });
  await expect(page.locator('[data-hbfs-grid-row-id="0"]')).toBeVisible();

  await page.locator(".hbfs-grid-viewport").focus();
  await page.keyboard.press("Control+C");

  await expect(page.locator(".hbfs-grid-status")).toHaveText("Nothing selected to copy.");
});
