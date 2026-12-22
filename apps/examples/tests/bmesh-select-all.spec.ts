import AxeBuilder from "@axe-core/playwright";
import { exemptBodyScroller } from "./axe-exemption";
import { expect, test } from "@playwright/test";

test("Ctrl/Cmd+A selects every matching row and the banner stays accessible", async ({ page }) => {
  await page.goto("/?example=select-all");

  // The grid loads only a window of the 100k-row dataset, so totalCount > loaded.
  const grid = page.locator("[data-bmesh-root]");
  await expect(grid).toBeVisible();

  // One step (master plan §8.4.11): the adapter can select across pages.
  await page.locator("[data-bmesh-row-id]").first().waitFor();
  await page.locator(".bmesh-viewport").focus();
  await page.keyboard.press("ControlOrMeta+a");
  const banner = page.locator(".bmesh-select-all-banner");
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("All matching rows selected");

  // No accessibility violations across the grid root and the banner.
  const results = await new AxeBuilder({ page })
    .include("[data-bmesh-root]")
    .include(".bmesh-select-all-banner")
    .analyze();
  expect(exemptBodyScroller(results.violations)).toEqual([]);
});
