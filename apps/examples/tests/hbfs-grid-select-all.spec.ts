import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("select-all banner escalates to all-matching and stays accessible", async ({ page }) => {
  await page.goto("/?example=select-all");

  // The grid loads only a window of the 100k-row dataset, so totalCount > loaded.
  const grid = page.locator("[data-hbfs-grid-root]");
  await expect(grid).toBeVisible();

  // Select the loaded rows via Ctrl/Cmd+A (the escalation entry point). A direct row click is
  // unreliable here because the sticky pinned summary panels overlap row 0 in this crowded demo.
  await page.locator("[data-hbfs-grid-row-id]").first().waitFor();
  await page.locator(".hbfs-grid-viewport").focus();
  await page.keyboard.press("ControlOrMeta+a");
  const banner = page.locator(".hbfs-grid-select-all-banner");
  await expect(banner).toBeVisible();

  // Click "Select all N" -> all-matching; the banner switches to the cleared/all-matching state.
  await banner.getByRole("button").click();
  await expect(banner).toContainText("All matching rows selected");

  // No accessibility violations across the grid root and the banner.
  const results = await new AxeBuilder({ page })
    .include("[data-hbfs-grid-root]")
    .include(".hbfs-grid-select-all-banner")
    .analyze();
  expect(results.violations).toEqual([]);
});
