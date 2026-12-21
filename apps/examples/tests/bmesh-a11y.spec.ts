import AxeBuilder from "@axe-core/playwright";
import { exemptBodyScroller } from "./axe-exemption";
import { expect, test } from "@playwright/test";

test("grid has zero axe violations on initial render", async ({ page }) => {
  await page.goto("/?example=basic");
  // The plain basic example does not install the DEV gridApi global; wait for the rendered grid.
  await expect(page.locator("[data-bmesh-root]")).toBeVisible();
  await expect(page.locator('[data-bmesh-row-id="0"]')).toBeVisible();

  const results = await new AxeBuilder({ page }).analyze();
  expect(exemptBodyScroller(results.violations)).toEqual([]);
});

test("no axe violations while the live ticker runs", async ({ page }) => {
  await page.goto("/?example=live");
  await page.waitForFunction(() => "gridApi" in window, undefined, { timeout: 10_000 });
  await expect(page.locator("[data-bmesh-root]")).toBeVisible();

  await page.getByRole("button", { name: "Start ticker" }).click();
  await page.waitForTimeout(600);
  const results = await new AxeBuilder({ page }).analyze();
  expect(exemptBodyScroller(results.violations)).toEqual([]);
  await page.getByRole("button", { name: "Stop ticker" }).click();
});

test("grid has zero axe violations after focus and range selection", async ({ page }) => {
  await page.goto("/?example=interactions");
  await page.waitForFunction(() => "gridApi" in window, undefined, { timeout: 10_000 });
  await expect(page.locator('[data-bmesh-row-id="0"]')).toBeVisible();

  await page.locator(".bmesh-viewport").focus();
  // Focus a concrete cell deterministically: a bare ArrowRight on a data row toggles detail
  // expansion in this treegrid example, so drive focus through the API, then extend a vertical
  // range with Shift+ArrowDown.
  await page.evaluate(() => {
    (
      window as unknown as {
        gridApi: { focusCell: (rowId: string, columnId: string) => { ok: boolean } };
      }
    ).gridApi.focusCell("0", "account");
  });
  await page.keyboard.press("Shift+ArrowDown");
  await expect(
    page.locator('[data-bmesh-row-id="1"] [data-bmesh-column-id="account"]'),
  ).toHaveAttribute("aria-selected", "true");

  const results = await new AxeBuilder({ page }).analyze();
  expect(exemptBodyScroller(results.violations)).toEqual([]);
});
