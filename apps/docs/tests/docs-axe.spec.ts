import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const pages = [
  "/bmesh/",
  "/bmesh/getting-started",
  "/bmesh/faq",
  "/bmesh/headless-vs-batteries",
  "/bmesh/editing",
  "/bmesh/create-items",
  "/bmesh/form-rows",
];

for (const colorScheme of ["light", "dark"] as const) {
  for (const path of pages) {
    test(`${path} has zero axe violations, ${colorScheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme });
      await page.goto(path);
      await expect(page.locator("main")).toBeVisible();
      const results = await new AxeBuilder({ page }).analyze();
      expect(results.violations).toEqual([]);
    });
  }
}
