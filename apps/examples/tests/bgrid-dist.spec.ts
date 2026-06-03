import { expect, test } from "@playwright/test";

test("loads the examples harness against package dist exports", async ({ page }) => {
  await page.goto("/?example=basic");
  await page.waitForFunction(() => "gridApi" in window, undefined, { timeout: 10_000 });

  await expect(page.locator("[data-bgrid-root]")).toBeVisible();
  await expect(page.locator('[role="columnheader"][data-bgrid-column-id="amount"]')).toBeVisible();
  await expect(
    page.locator('[role="columnheader"][data-bgrid-column-id="amount"]'),
  ).toHaveAttribute("data-bgrid-column-type", "currency");
  await expect(
    page.locator('[role="gridcell"][data-bgrid-column-id="amount"]').first(),
  ).toBeVisible();
  await expect(
    page.locator('[role="gridcell"][data-bgrid-column-id="amount"]').first(),
  ).toHaveAttribute("data-bgrid-column-type", "currency");
  await expect(page.locator(".examples-shell")).toHaveCSS("--bgrid-color-surface", "#ffffff");

  await page.getByLabel("Density").selectOption("compact");
  await expect(page.locator(".examples-shell")).toHaveCSS("--bgrid-row-height", "28px");
  await page.getByLabel("Theme").selectOption("dark");
  await expect(page.locator(".examples-shell")).toHaveCSS("--bgrid-color-surface", "#171b20");

  const before = await page
    .locator('[role="gridcell"][data-bgrid-column-id="amount"]')
    .allTextContents();
  await page.getByRole("button", { name: "Patch random cell" }).click();
  await expect
    .poll(() => page.locator('[role="gridcell"][data-bgrid-column-id="amount"]').allTextContents())
    .not.toEqual(before);

  await page.evaluate(() => {
    const api = (
      window as unknown as {
        gridApi: {
          setViewport: (viewport: Record<string, number>) => unknown;
          scrollToRow: (id: string, opts?: { align: "start" }) => { ok: boolean };
        };
      }
    ).gridApi;
    api.setViewport({ scrollTop: 500 * 32, containerHeight: 640, containerWidth: 1200 });
  });
  await expect(page.locator('[role="row"][data-bgrid-row-id="500"]')).toBeVisible();

  await page.evaluate(() => {
    const result = (
      window as unknown as {
        gridApi: { scrollToRow: (id: string, opts?: { align: "start" }) => { ok: boolean } };
      }
    ).gridApi.scrollToRow("500", { align: "start" });
    if (!result.ok) throw new Error("scrollToRow failed for loaded row 500");
  });
  await expect(page.locator('[role="row"][data-bgrid-row-id="500"]')).toBeVisible();
});
