import { expect, test, type Page } from "@playwright/test";

// This suite runs against the package `dist` exports (resolved via the workspace symlinks under
// `vite.dist.config.ts`, which carries no `src` aliases), proving a real consumer of the built
// `@hbfs-grid/*` artifacts can render and drive the grid. It mirrors the behavior covered by the
// dev-time themes + virtualization specs, but exercises the published bundles end-to-end.

const waitForGridApi = async (page: Page): Promise<void> => {
  await page.waitForFunction(() => "gridApi" in window, undefined, { timeout: 10_000 });
};

test("renders themed grid from dist exports and reacts to live patches", async ({ page }) => {
  await page.goto("/?example=live");
  await waitForGridApi(page);

  await expect(page.locator("[data-hbfs-grid-root]")).toBeVisible();
  await expect(
    page.locator('[role="columnheader"][data-hbfs-grid-column-id="amount"]'),
  ).toBeVisible();
  await expect(
    page.locator('[role="columnheader"][data-hbfs-grid-column-id="amount"]'),
  ).toHaveAttribute("data-hbfs-grid-column-type", "currency");
  await expect(
    page.locator('[role="gridcell"][data-hbfs-grid-column-id="amount"]').first(),
  ).toBeVisible();
  await expect(
    page.locator('[role="gridcell"][data-hbfs-grid-column-id="amount"]').first(),
  ).toHaveAttribute("data-hbfs-grid-column-type", "currency");

  // The @hbfs-grid/themes dist CSS drives the example shell's design tokens.
  await expect(page.locator(".examples-shell")).toHaveCSS("--hbfs-grid-color-surface", "#ffffff");
  await page.getByLabel("Density").selectOption("compact");
  await expect(page.locator(".examples-shell")).toHaveCSS("--hbfs-grid-row-height", "28px");
  await page.getByLabel("Theme").selectOption("dark");
  await expect(page.locator(".examples-shell")).toHaveCSS("--hbfs-grid-color-surface", "#171b20");

  // Driving a data mutation through the built core/react bundle re-renders the affected cells.
  const before = await page
    .locator('[role="gridcell"][data-hbfs-grid-column-id="amount"]')
    .allTextContents();
  await page.getByRole("button", { name: "Patch random cell" }).click();
  await expect
    .poll(() =>
      page.locator('[role="gridcell"][data-hbfs-grid-column-id="amount"]').allTextContents(),
    )
    .not.toEqual(before);
});

test("virtualizes and scrolls to a far row from dist exports", async ({ page }) => {
  await page.goto("/?example=virtualization");
  await waitForGridApi(page);
  await expect(page.locator("[data-hbfs-grid-root]")).toBeVisible();
  await expect(page.locator('[role="row"]').first()).toBeVisible();

  // Virtualization keeps the rendered DOM bounded even for the large dataset.
  expect(await page.locator('[role="row"]').count()).toBeLessThan(220);

  await page.evaluate(() => {
    const api = (
      window as unknown as {
        gridApi: { setViewport: (viewport: Record<string, number>) => unknown };
      }
    ).gridApi;
    api.setViewport({ scrollTop: 50_000 * 32, containerHeight: 640, containerWidth: 1200 });
  });
  await expect(page.locator('[role="row"][aria-rowindex="50002"]')).toBeVisible();

  await page.evaluate(() => {
    const result = (
      window as unknown as {
        gridApi: { scrollToRow: (id: string, opts?: { align: "start" }) => { ok: boolean } };
      }
    ).gridApi.scrollToRow("50000", { align: "start" });
    if (!result.ok) throw new Error("scrollToRow failed for loaded row 50000");
  });
  await expect(page.locator('[role="row"][aria-rowindex="50002"]')).toBeVisible();
});
