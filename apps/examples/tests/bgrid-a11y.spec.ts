import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("grid has zero axe violations on initial render", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => "gridApi" in window, undefined, { timeout: 10_000 });
  await expect(page.locator('[role="grid"]')).toBeVisible();

  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});

test("grid has zero axe violations after focus and range selection", async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => "gridApi" in window, undefined, { timeout: 10_000 });
  await expect(page.locator('[data-bgrid-row-id="0"]')).toBeVisible();

  await page.locator(".bgrid-viewport").focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowDown");
  await expect(
    page.locator('[data-bgrid-row-id="1"] [data-bgrid-column-id="account"]'),
  ).toHaveAttribute("aria-selected", "true");

  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});
