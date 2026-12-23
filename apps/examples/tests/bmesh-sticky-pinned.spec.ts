import { expect, test } from "@playwright/test";

test("header and pinned cells remain anchored while scrolling", async ({ page }) => {
  await page.goto("/?example=sticky-pinned");
  await page.waitForFunction(() => "gridApi" in window, undefined, { timeout: 10_000 });
  await expect(page.locator("[data-bmesh-root]")).toBeVisible();

  const header = page.locator('[role="columnheader"]').first();
  const pinnedCell = page.locator('[role="row"][aria-rowindex="2"] [role="gridcell"]').first();
  const before = {
    headerTop: (await header.boundingBox())?.y,
    pinnedLeft: (await pinnedCell.boundingBox())?.x,
  };
  expect(before.headerTop).toBeDefined();
  expect(before.pinnedLeft).toBeDefined();

  await page.evaluate(() => {
    const grid = document.querySelector("[data-bmesh-root]");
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

test("T-CP-42 the compositor moves the pinned rows sideways, with the rows of the body", async ({
  page,
}) => {
  await page.setViewportSize({ width: 420, height: 700 });
  await page.goto("/?example=sticky-pinned");
  await expect(page.locator(".bmesh-row").first()).toBeVisible();
  const cellsAt = () =>
    page.evaluate(() => {
      const column = document
        .querySelector(".bmesh-row .bmesh-row-inner [data-bmesh-column-id]")!
        .getAttribute("data-bmesh-column-id");
      const left = (row: string) =>
        document
          .querySelector(`${row} .bmesh-row-inner [data-bmesh-column-id="${column}"]`)!
          .getBoundingClientRect().left;
      return [".bmesh-row", ".bmesh-pinned-top", ".bmesh-pinned-bottom"].map(left);
    });
  const before = await cellsAt();
  const by = await page.locator(".bmesh-viewport").evaluate((element) => {
    element.scrollLeft = 60;
    return element.scrollLeft;
  });
  expect(by, "the fixture must overflow horizontally").toBeGreaterThan(20);
  await expect
    .poll(async () => (await cellsAt()).map((left, i) => Math.round(before[i]! - left)))
    .toEqual([by, by, by]);
  const written = await page
    .locator(".bmesh-pinned-panel")
    .evaluateAll((all) =>
      all.map((panel) => (panel as HTMLElement).style.getPropertyValue("--bmesh-scroll-x")),
    );
  expect(written, "no script write in a scroll frame").toEqual(["0px", "0px"]);
});
