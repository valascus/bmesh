import { expect, test } from "@playwright/test";

// No pinned column and no header height set: the header takes the height of its cells.
test("the header is as tall as its cells when no column is pinned", async ({ page }) => {
  await page.goto("/?example=shared-scheduler");
  const grid = page.locator("[data-bmesh-root]").first();
  await expect(grid.locator('[role="gridcell"]').first()).toBeVisible();
  const box = await grid.evaluate((root) => {
    const rect = (selector: string) => root.querySelector(selector)!.getBoundingClientRect();
    return {
      pinned: root.querySelectorAll(".bmesh-header .bmesh-pane [role='columnheader']").length,
      header: rect(".bmesh-header").toJSON() as DOMRect,
      cell: rect('[role="columnheader"]').toJSON() as DOMRect,
      row: rect('[role="gridcell"]').toJSON() as DOMRect,
    };
  });
  expect(box.pinned).toBe(0);
  expect(box.cell.height).toBeGreaterThan(10);
  expect(box.header.height).toBeGreaterThanOrEqual(box.cell.height);
  expect(box.row.top).toBeGreaterThanOrEqual(box.cell.bottom - 1);
});
