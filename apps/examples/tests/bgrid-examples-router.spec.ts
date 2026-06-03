import { expect, test } from "@playwright/test";

test("default route renders the batteries example with a role=grid", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator('[role="grid"]')).toBeVisible();
});

test("?example=headless-unstyled renders the unstyled headless example", async ({ page }) => {
  await page.goto("/?example=headless-unstyled");
  await expect(page.locator("[data-headless-unstyled] [role='grid']")).toBeVisible();
});
