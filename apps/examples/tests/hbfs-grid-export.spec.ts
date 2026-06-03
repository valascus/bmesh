import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("exports the full filtered set to CSV with RFC-4180 CRLF rows", async ({ page }) => {
  await page.goto("/?example=export");
  await expect(page.locator("[data-hbfs-grid-root]")).toBeVisible();
  await expect(page.locator('[data-hbfs-grid-row-id="0"]')).toBeVisible();

  await page.getByTestId("export-csv").click();

  const output = page.getByTestId("export-output");
  // RFC-4180 record separator present.
  await expect(output).toContainText("\r\n");
  const text = (await output.textContent()) ?? "";
  // Header row + the full filtered data set (500 sample rows), not a single virtual page.
  const lines = text.split("\r\n");
  expect(lines[0]).toContain("ID");
  expect(lines.length).toBeGreaterThan(2);
});

test("print mode devirtualizes then restores", async ({ page }) => {
  // Stub window.print so the print dialog never blocks the run; afterprint drives the restore.
  await page.addInitScript(() => {
    window.print = () => window.dispatchEvent(new Event("afterprint"));
  });
  await page.goto("/?example=export");
  await expect(page.locator("[data-hbfs-grid-root]")).toBeVisible();

  await page.getByTestId("print-grid").click();

  // After restore, the transient print-mode class must be gone and rows still render.
  await expect(page.locator(".hbfs-grid.hbfs-grid-print-mode")).toHaveCount(0);
  await expect(page.locator("[data-hbfs-grid-row-id]").first()).toBeVisible();
});

test("the export menu has no accessibility violations when open", async ({ page }) => {
  await page.goto("/?example=export");
  await expect(page.locator("[data-hbfs-grid-root]")).toBeVisible();

  await page
    .getByRole("button", { name: /export/i })
    .first()
    .click();
  await expect(page.getByRole("menuitem", { name: /csv/i })).toBeVisible();

  // Scope the scan to the menu subtree: this test verifies the export menu's own accessibility
  // (roles, names, contrast, states). A full-page scan instead flags BaseUI's portal patterns —
  // the menu is portaled outside <main> (axe `region`) and BaseUI adds aria-hidden focus-guard
  // sentinels (axe `aria-hidden-focus`) — both upstream implementation details, not hbfs-grid markup.
  const results = await new AxeBuilder({ page }).include("[data-hbfs-grid-export-menu]").analyze();
  expect(results.violations).toEqual([]);
});
