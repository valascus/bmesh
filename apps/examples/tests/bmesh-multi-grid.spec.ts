import AxeBuilder from "@axe-core/playwright";
import { exemptBodyScroller } from "./axe-exemption";
import { expect, test } from "@playwright/test";

test("clicking a bank row highlights the matched ledger row", async ({ page }) => {
  await page.goto("/?example=multi-grid");
  await page.waitForFunction(() => "bankApi" in window && "ledgerApi" in window, undefined, {
    timeout: 10_000,
  });

  const bankPane = page.locator(".bmesh-multi-grid-pane").first();
  await bankPane.locator('[data-bmesh-row-id="B0"]').click();

  await expect(
    page.locator('.bmesh-multi-grid-pane [data-bmesh-row-id="G0"].bmesh-paired-highlight'),
  ).toBeVisible();
});

test("multi-grid example has no accessibility violations", async ({ page }) => {
  await page.goto("/?example=multi-grid");
  await page.waitForFunction(() => "bankApi" in window, undefined, { timeout: 10_000 });
  await expect(page.locator(".bmesh-multi-grid")).toBeVisible();

  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(exemptBodyScroller(results.violations)).toEqual([]);
});
