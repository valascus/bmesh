import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("clicking a bank row highlights the matched ledger row", async ({ page }) => {
  await page.goto("/?example=multi-grid");
  await page.waitForFunction(() => "bankApi" in window && "ledgerApi" in window, undefined, {
    timeout: 10_000,
  });

  const bankPane = page.locator(".bgrid-multi-grid-pane").first();
  await bankPane.locator('[data-bgrid-row-id="B0"]').click();

  await expect(
    page.locator('.bgrid-multi-grid-pane [data-bgrid-row-id="G0"].bgrid-paired-highlight'),
  ).toBeVisible();
});

test("multi-grid example has no accessibility violations", async ({ page }) => {
  await page.goto("/?example=multi-grid");
  await page.waitForFunction(() => "bankApi" in window, undefined, { timeout: 10_000 });
  await expect(page.locator(".bgrid-multi-grid")).toBeVisible();

  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(results.violations).toEqual([]);
});
