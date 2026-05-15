import { expect, test } from "@playwright/test";

test("loads the examples harness", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("bgrid examples")).toBeVisible();
});
