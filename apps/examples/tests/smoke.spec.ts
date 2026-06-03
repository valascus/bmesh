import { expect, test } from "@playwright/test";

test("loads the examples harness", async ({ page }) => {
  await page.goto("/?example=basic");
  await expect(page.getByText("hbfs-grid examples")).toBeVisible();
});
