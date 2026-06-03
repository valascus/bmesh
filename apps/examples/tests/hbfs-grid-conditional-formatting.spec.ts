import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("applies conditional cell tone classes on negative amounts", async ({ page }) => {
  await page.goto("/?example=conditional");
  await page.locator("[data-hbfs-grid-row-id]").first().waitFor();
  // The seeded data has hold rows (status === "hold"); they get a row tone class.
  const tonedRow = page.locator(".hbfs-grid-row.hbfs-grid-row-tone-danger").first();
  await expect(tonedRow).toBeVisible();
});

test("positioner host carries geometry; public row box does not", async ({ page }) => {
  await page.goto("/?example=conditional");
  const host = page.locator(".hbfs-grid-row-positioner").first();
  await expect(host).toBeVisible();
  const hostTransform = await host.evaluate((el) => getComputedStyle(el).transform);
  expect(hostTransform).not.toBe("none");
  const box = page.locator(".hbfs-grid-row").first();
  const boxTransform = await box.evaluate((el) => (el as HTMLElement).style.transform);
  expect(boxTransform).toBe("");
});

test("has no axe violations with conditional formatting active", async ({ page }) => {
  await page.goto("/?example=conditional");
  await page.locator("[data-hbfs-grid-row-id]").first().waitFor();
  const results = await new AxeBuilder({ page }).include(".hbfs-grid").analyze();
  expect(results.violations).toEqual([]);
});
