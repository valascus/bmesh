// Dragging a cell range to the edge of the viewport, in real browsers (R-PRO-04, §8.13.1, E-159).
import { expect, test, type Page } from "@playwright/test";

/** 12,000 rows behind a server that takes 60 ms. */
const open = async (page: Page, dir?: "rtl") => {
  await page.goto("/?example=output");
  await expect(page.locator('[data-bmesh-row-id="PAY-00001"]')).toBeVisible();
  await page.evaluate((direction) => {
    if (direction) document.querySelector("[data-bmesh-root]")!.parentElement!.dir = direction;
    const { gridApi: api, ...page } = window as never as {
      gridApi: {
        diagnostics: {
          subscribe(l: (e: { phase?: string; reason?: { kind: string } }) => void): void;
        };
      };
    };
    void page;
    const log: string[] = [];
    (window as never as { reasons: string[] }).reasons = log;
    api.diagnostics.subscribe((e) => {
      if (e.phase === "start") log.push(e.reason!.kind);
    });
  }, dir);
};
const state = (page: Page) =>
  page.evaluate(() => {
    const { gridApi, reasons } = window as never as {
      gridApi: {
        getSnapshot(): {
          cellRanges?: { anchor: Corner; focus: Corner }[];
          viewport: { rowHeight: number };
        };
      };
      reasons: string[];
    };
    interface Corner {
      rowId: string;
      columnId: string;
    }
    const { cellRanges = [], viewport } = gridApi.getSnapshot();
    const scroller = document.querySelector<HTMLElement>(".bmesh-viewport")!;
    const active = document.activeElement!;
    const index = (corner: Corner | undefined) => corner && Number(corner.rowId.slice(4)) - 1;
    return {
      ranges: cellRanges.length,
      anchor: index(cellRanges[0]?.anchor),
      focus: index(cellRanges[0]?.focus),
      columns: [cellRanges[0]?.anchor.columnId, cellRanges[0]?.focus.columnId],
      top: scroller.scrollTop,
      left: scroller.scrollLeft,
      rows: scroller.scrollTop / viewport.rowHeight,
      reasons: [...new Set(reasons)],
      focusIn: active.closest("[data-bmesh-root]") !== null,
      focusCell: `${active.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id")}/${active.getAttribute("data-bmesh-column-id")}`,
      // Every row of the range that is on screen is drawn as one.
      undrawn: [...scroller.querySelectorAll("[data-bmesh-row-id]")]
        .filter((row) => {
          const box = row.getBoundingClientRect();
          const view = scroller.getBoundingClientRect();
          return box.top >= view.top && box.bottom <= view.bottom;
        })
        .filter((row) => {
          const at = Number(row.getAttribute("data-bmesh-row-id")!.slice(4)) - 1;
          const [a = NaN, b = NaN] = [index(cellRanges[0]?.anchor), index(cellRanges[0]?.focus)];
          const isIn = at >= Math.min(a, b) && at <= Math.max(a, b);
          return isIn !== (row.querySelector(".bmesh-cell-range-selected") !== null);
        }).length,
    };
  });
const press = async (page: Page, row: number, column: string) => {
  const id = `PAY-${String(row + 1).padStart(5, "0")}`;
  const box = await page
    .locator(`[data-bmesh-row-id="${id}"] [data-bmesh-column-id="${column}"]`)
    .boundingBox();
  const at = { x: box!.x + 20, y: box!.y + box!.height / 2 };
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  return at;
};
const viewport = async (page: Page) => (await page.locator(".bmesh-viewport").boundingBox())!;

test("T-EX-09 past the lower edge: at most 20 rows a second, only window requests, in Firefox too", async ({
  page,
}) => {
  await open(page);
  // Far below the rows of the first request, so that the drag has some to ask for.
  await page.evaluate(() => {
    const height = document.querySelector<HTMLElement>("[data-bmesh-row-id]")!.offsetHeight;
    document.querySelector(".bmesh-viewport")!.scrollTop = height * 3_000;
  });
  await expect(page.locator('[data-bmesh-row-id="PAY-03003"]')).toBeVisible();
  await page.waitForTimeout(300);
  await page.evaluate(() => ((window as never as { reasons: string[] }).reasons.length = 0));
  const from = await press(page, 3_002, "payee");
  const box = await viewport(page);
  const { reasons: before } = await state(page);
  expect(before).toEqual([]);
  // The grid goes on below the window here: the edge that the pointer gets to is the one of the window.
  const { height } = page.viewportSize()!;
  expect(box.y + box.height).toBeGreaterThan(height);
  await page.mouse.move(from.x, height - 60);
  await page.mouse.move(from.x, height - 2);
  // Timed in the page: how long a call from the test takes does not count.
  const speed = await page.evaluate(async () => {
    const scroller = document.querySelector<HTMLElement>(".bmesh-viewport")!;
    const row = document.querySelector<HTMLElement>("[data-bmesh-row-id]")!.offsetHeight;
    const frame = () => new Promise((r) => requestAnimationFrame(r));
    await frame();
    const [top, at] = [scroller.scrollTop, performance.now()];
    while (performance.now() - at < 4_000) await frame();
    return ((scroller.scrollTop - top) / row / (performance.now() - at)) * 1_000;
  });
  expect(speed).toBeLessThanOrEqual(21); // one frame of doubt
  expect(speed).toBeGreaterThan(10);
  const during = await state(page);
  expect(during.reasons).toEqual(["window"]);
  expect(during.anchor).toBe(3_002);
  expect(during.focus!).toBeGreaterThan(3_040);

  // Released: it rests, and the last cell has the focus.
  await page.mouse.up();
  const { top, focus } = await state(page);
  await page.waitForTimeout(300);
  const after = await state(page);
  expect(after).toMatchObject({ top, focus, anchor: 3_002, undrawn: 0, focusIn: true });
  expect(after.focusCell).toBe(`PAY-${String(focus! + 1).padStart(5, "0")}/payee`);
  await page.mouse.move(from.x, height - 3);
  await page.waitForTimeout(200);
  expect((await state(page)).top).toBe(top);

  await page.keyboard.press("Shift+ArrowUp");
  await expect.poll(async () => (await state(page)).focus).toBe(focus! - 1);

  // E-159: a query change clears it.
  await page.locator('[role="columnheader"][data-bmesh-column-id="payee"]').click();
  await expect.poll(async () => (await state(page)).ranges).toBe(0);
});

// The Firefox driver sends no moves outside of the page.
test("T-EX-09 a pointer that leaves the window and is released there", async ({ page }) => {
  await open(page);
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight)); // the whole grid is in the window
  const from = await press(page, 2, "payee");
  await page.mouse.move(from.x, 5_000, { steps: 4 });
  await expect.poll(async () => (await state(page)).rows).toBeGreaterThan(4);
  await page.mouse.up();
  const { top } = await state(page);
  await page.waitForTimeout(300);
  expect(await state(page)).toMatchObject({ top, ranges: 1, focusIn: true, undrawn: 0 });
});

test("T-EX-09 Escape during the drag ends it and clears the range; the focus stays, in Firefox too", async ({
  page,
}) => {
  await open(page);
  const from = await press(page, 2, "payee");
  const { height } = page.viewportSize()!;
  await page.mouse.move(from.x, height - 2, { steps: 3 });
  await expect.poll(async () => (await state(page)).rows).toBeGreaterThan(3);
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await state(page)).ranges).toBe(0);
  const { top } = await state(page);
  await page.mouse.move(from.x, height - 4);
  await page.waitForTimeout(300);
  expect(await state(page)).toMatchObject({ top, ranges: 0, focusIn: true });
  await page.mouse.up();
  await page.waitForTimeout(100);
  expect(await state(page)).toMatchObject({ ranges: 0, focusIn: true });
});

for (const dir of ["ltr", "rtl"] as const) {
  test(`T-EX-09 sideways and back, ${dir}, in Firefox too`, async ({ page }) => {
    await page.setViewportSize({ width: 520, height: 700 });
    await open(page, dir === "rtl" ? "rtl" : undefined);
    const from = await press(page, 2, "id");
    const box = await viewport(page);
    const [near, far] =
      dir === "rtl" ? [box.x + box.width + 5, box.x - 5] : [box.x - 5, box.x + box.width + 5];
    await page.mouse.move(Math.max(1, far), from.y + 2, { steps: 5 });
    await expect
      .poll(async () => (await state(page)).columns[1], { timeout: 10_000 })
      .toBe("booked");
    const there = await state(page);
    expect(Math.sign(there.left)).toBe(dir === "rtl" ? -1 : 1);
    expect(there).toMatchObject({ top: 0, focusIn: true, columns: ["id", "booked"] });
    await page.mouse.move(Math.max(1, near), from.y + 2, { steps: 5 });
    await page.mouse.up();
    expect(await state(page)).toMatchObject({ ranges: 1, focusIn: true });
  });
}
