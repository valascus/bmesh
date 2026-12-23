import { expect, test } from "@playwright/test";

test("T-LV-01 T-LV-05 held updates wait behind the banner until Refresh shows and marks them", async ({
  page,
}) => {
  await page.goto("/?example=live");
  await page.waitForFunction(() => "patchRow" in window, undefined, { timeout: 10_000 });
  const row = page.locator('[data-bmesh-row-id="0"]').first();
  const cell = page.locator('[data-bmesh-row-id="0"] [data-bmesh-column-id="amount"]');
  await expect(cell).toBeVisible();
  const before = await cell.textContent();
  const top = (await row.boundingBox())!.y;

  await page.getByLabel("Hold updates").check();
  await page.evaluate(() => {
    (window as unknown as { patchRow: (id: string, u: Record<string, unknown>) => void }).patchRow(
      "0",
      { amount: 98765 },
    );
  });
  await page.getByRole("button", { name: "Insert row on top" }).click();

  const banner = page.locator(".bmesh-banner-row");
  await expect(banner).toContainText("(2)");
  await expect(cell).toHaveText(before!);
  await expect(page.locator('[data-bmesh-row-id^="new-"]')).toHaveCount(0);
  // Only the banner row came above it.
  const pushed = (await banner.boundingBox())!.height;
  expect(Math.abs((await row.boundingBox())!.y - top - pushed)).toBeLessThanOrEqual(1);

  await banner.getByRole("button", { name: "Refresh" }).click();
  await expect(cell).toContainText("98,765");
  await expect(page.locator('[data-bmesh-row-id^="new-"]').first()).toBeVisible();
  await expect(banner).toHaveCount(0);
  await expect(page.getByTestId("live-notice")).toHaveText("Updated. 2 rows changed.");
  await expect(page.locator(".bmesh-row.bmesh-row-changed")).toHaveCount(2);
});
