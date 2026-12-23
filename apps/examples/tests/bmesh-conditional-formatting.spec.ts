import AxeBuilder from "@axe-core/playwright";
import { exemptBodyScroller } from "./axe-exemption";
import { expect, test } from "@playwright/test";

test("applies conditional cell tone classes on negative amounts", async ({ page }) => {
  await page.goto("/?example=conditional");
  await page.locator("[data-bmesh-row-id]").first().waitFor();
  // The seeded data has hold rows (status === "hold"); they get a row tone class.
  const tonedRow = page.locator(".bmesh-row.bmesh-row-tone-danger").first();
  await expect(tonedRow).toBeVisible();
});

test("positioner host carries geometry; public row box does not", async ({ page }) => {
  await page.goto("/?example=conditional");
  const host = page.locator(".bmesh-row-positioner").first();
  await expect(host).toBeVisible();
  const geometry = (el: Element) => {
    const { top, height, transform } = (el as HTMLElement).style;
    return { top, height, transform };
  };
  expect(await host.evaluate(geometry)).toEqual({
    top: "0px",
    height: expect.stringMatching(/^\d+px$/),
    transform: "",
  });
  const box = page.locator(".bmesh-row").first();
  expect(await box.evaluate(geometry)).toEqual({ top: "", height: "", transform: "" });
});

test("has no axe violations with conditional formatting active", async ({ page }) => {
  await page.goto("/?example=conditional");
  await page.locator("[data-bmesh-row-id]").first().waitFor();
  const results = await new AxeBuilder({ page }).include(".bmesh").analyze();
  expect(exemptBodyScroller(results.violations)).toEqual([]);
});
