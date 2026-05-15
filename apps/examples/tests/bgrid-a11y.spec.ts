import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("grid has zero axe violations on initial render", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => "gridApi" in window, undefined, { timeout: 10_000 });
  await expect(page.locator('[role="grid"]')).toBeVisible();

  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});
