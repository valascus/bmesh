import { expect, test } from "@playwright/test";

test("header and pinned cells remain anchored while scrolling", async ({ page }) => {
  await page.goto("/?example=sticky-pinned");
  await page.waitForFunction(() => "gridApi" in window, undefined, { timeout: 10_000 });
  await expect(page.locator("[data-hbfs-grid-root]")).toBeVisible();

  const header = page.locator('[role="columnheader"]').first();
  const pinnedCell = page.locator('[role="row"][aria-rowindex="2"] [role="gridcell"]').first();
  const before = {
    headerTop: (await header.boundingBox())?.y,
    pinnedLeft: (await pinnedCell.boundingBox())?.x,
  };
  expect(before.headerTop).toBeDefined();
  expect(before.pinnedLeft).toBeDefined();

  await page.evaluate(() => {
    const grid = document.querySelector("[data-hbfs-grid-root]");
    if (!grid) throw new Error("grid root not found");
    const elements = [grid, ...Array.from(grid.querySelectorAll("*"))];
    const scrollable = elements.find((element) => element.scrollWidth > element.clientWidth + 1);
    if (!(scrollable instanceof HTMLElement)) throw new Error("scrollable grid element not found");
    scrollable.scrollTop = 320;
    scrollable.scrollLeft = 480;
    scrollable.dispatchEvent(new Event("scroll", { bubbles: true }));
  });

  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );

  const after = {
    headerTop: (await header.boundingBox())?.y,
    pinnedLeft: (await pinnedCell.boundingBox())?.x,
  };
  expect(after.headerTop).toBeDefined();
  expect(after.pinnedLeft).toBeDefined();
  expect(Math.abs(after.headerTop! - before.headerTop!)).toBeLessThanOrEqual(2);
  expect(Math.abs(after.pinnedLeft! - before.pinnedLeft!)).toBeLessThanOrEqual(2);
});
