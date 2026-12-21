import AxeBuilder from "@axe-core/playwright";
import { exemptBodyScroller } from "./axe-exemption";
import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.goto("/?example=headless-unstyled");
  await page.waitForFunction(() => "headlessGridApi" in window, undefined, { timeout: 10_000 });
});

test("renders rows with structural CSS only and no theme attribute", async ({ page }) => {
  const shell = page.locator("[data-headless-unstyled]");
  await expect(shell).toBeVisible();
  await expect(shell).not.toHaveAttribute("data-bmesh-theme", /.+/);
  await expect(page.locator("[data-headless-unstyled] [data-bmesh-row-id]").first()).toBeVisible();
});

test("unstyled headless grid has zero axe violations", async ({ page }) => {
  await expect(page.locator("[data-headless-unstyled] [role='grid']")).toBeVisible();
  const results = await new AxeBuilder({ page }).analyze();
  expect(exemptBodyScroller(results.violations)).toEqual([]);
});
