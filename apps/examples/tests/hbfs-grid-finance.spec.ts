import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("renders finance status, delta, and confidence cells", async ({ page }) => {
  await page.goto("/?example=finance");
  await expect(page.locator("[data-hbfs-grid-root]")).toBeVisible();
  await expect(page.locator('[data-hbfs-grid-row-id="0"]')).toBeVisible();

  // The status / delta badges expose the styling/test hook on their content element.
  const financeBadge = page.locator("[data-hbfs-grid-cell-finance-state]").first();
  await expect(financeBadge).toBeVisible();

  // The confidence bar is an accessible role="img" with a percentage label.
  const confidence = page.getByRole("img", { name: /Confidence \d+%/ }).first();
  await expect(confidence).toBeVisible();
});

test("finance example has no accessibility violations", async ({ page }) => {
  await page.goto("/?example=finance");
  await expect(page.locator("[data-hbfs-grid-root]")).toBeVisible();
  await expect(page.locator('[data-hbfs-grid-row-id="0"]')).toBeVisible();

  const results = await new AxeBuilder({ page }).include(".hbfs-grid").analyze();
  expect(results.violations).toEqual([]);
});
