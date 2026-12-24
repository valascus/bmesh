import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const pages = ["/bmesh/", "/bmesh/getting-started", "/bmesh/faq", "/bmesh/headless-vs-batteries"];

for (const path of pages) {
  test(`${path} has zero axe violations`, async ({ page }) => {
    await page.goto(path);
    await expect(page.locator("main")).toBeVisible();
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations).toEqual([]);
  });
}
