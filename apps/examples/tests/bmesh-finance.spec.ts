import AxeBuilder from "@axe-core/playwright";
import { exemptBodyScroller } from "./axe-exemption";
import { expect, test } from "@playwright/test";

test("renders finance status, delta, and confidence cells", async ({ page }) => {
  await page.goto("/?example=finance");
  await expect(page.locator("[data-bmesh-root]")).toBeVisible();
  await expect(page.locator('[data-bmesh-row-id="0"]')).toBeVisible();

  // The status / delta badges expose the styling/test hook on their content element.
  const financeBadge = page.locator("[data-bmesh-cell-finance-state]").first();
  await expect(financeBadge).toBeVisible();

  // The confidence bar is an accessible role="img" with a percentage label.
  const confidence = page.getByRole("img", { name: /Confidence \d+%/ }).first();
  await expect(confidence).toBeVisible();
});

test("finance example has no accessibility violations", async ({ page }) => {
  await page.goto("/?example=finance");
  await expect(page.locator("[data-bmesh-root]")).toBeVisible();
  await expect(page.locator('[data-bmesh-row-id="0"]')).toBeVisible();

  const results = await new AxeBuilder({ page }).include(".bmesh").analyze();
  expect(exemptBodyScroller(results.violations)).toEqual([]);
});
