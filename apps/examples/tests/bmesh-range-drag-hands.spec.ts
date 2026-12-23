// The hands of a user on the drag of a cell range, in real browsers (R-PRO-04, §8.13.1, E-159): the wheel,
// pinned rows and columns, other buttons, dialogs.
import { expect, test, type Page } from "@playwright/test";

interface Corner {
  rowId: string;
  columnId: string;
}
interface Api {
  getSnapshot(): { cellRanges?: { anchor: Corner; focus: Corner }[] };
  setColumnPinning(id: string, side: "start" | "end" | null): unknown;
}
const open = async (page: Page) => {
  await page.goto("/?example=output");
  await expect(page.locator('[data-bmesh-row-id="PAY-00001"]')).toBeVisible();
};
const state = (page: Page) =>
  page.evaluate(() => {
    const { gridApi } = window as never as { gridApi: Api };
    const [range] = gridApi.getSnapshot().cellRanges ?? [];
    const scroller = document.querySelector<HTMLElement>(".bmesh-viewport")!;
    const row = document.querySelector<HTMLElement>("[data-bmesh-row-id]")!.offsetHeight;
    const index = (corner?: Corner) => (corner ? Number(corner.rowId.slice(4)) - 1 : -1);
    return {
      anchor: index(range?.anchor),
      focus: index(range?.focus),
      column: range?.focus.columnId,
      first: scroller.scrollTop / row,
      left: scroller.scrollLeft,
      pageY: scrollY,
      selected: `${getSelection() ?? ""}`,
      focusIn: document.activeElement?.closest("[data-bmesh-root]") != null,
    };
  });
const press = async (
  page: Page,
  row: number,
  column = "payee",
  button: "left" | "right" = "left",
) => {
  const id = `PAY-${String(row + 1).padStart(5, "0")}`;
  const box = (await page
    .locator(`[data-bmesh-row-id="${id}"] [data-bmesh-column-id="${column}"]`)
    .boundingBox())!;
  const at = { x: box.x + 20, y: box.y + box.height / 2, height: box.height };
  await page.mouse.move(at.x, at.y);
  await page.mouse.down({ button });
  return at;
};
const scrollTo = async (page: Page, row: number) => {
  await page.evaluate((to) => {
    const height = document.querySelector<HTMLElement>("[data-bmesh-row-id]")!.offsetHeight;
    document.querySelector(".bmesh-viewport")!.scrollTop = height * to;
  }, row);
  await expect(
    page.locator(`[data-bmesh-row-id="PAY-${String(row + 3).padStart(5, "0")}"]`),
  ).toBeVisible();
  await page.waitForTimeout(300);
};

test("T-EX-29 upwards: the range grows with the rows that come in, in Firefox too", async ({
  page,
}) => {
  await open(page);
  await scrollTo(page, 100);
  const from = await press(page, 106);
  const box = (await page.locator(".bmesh-viewport").boundingBox())!;
  await page.mouse.move(from.x, box.y + 40, { steps: 3 });
  await page.mouse.move(from.x, box.y - 5, { steps: 3 });
  await page.waitForTimeout(1_500);
  const during = await state(page);
  expect(during.first).toBeLessThan(90);
  expect(during.anchor).toBe(106);
  // The end is the first row that can be seen, give or take the one under the header.
  expect(Math.abs(during.focus - during.first)).toBeLessThanOrEqual(3);
  await page.mouse.up();
});

test("T-EX-29 the wheel during the drag: released, the range ends under the pointer, in Firefox too", async ({
  page,
}) => {
  await open(page);
  const from = await press(page, 2);
  await page.mouse.move(from.x, from.y + 2 * from.height, { steps: 4 });
  await expect.poll(async () => (await state(page)).focus).toBe(4);
  await page.mouse.wheel(0, 10 * from.height);
  await expect.poll(async () => (await state(page)).first).toBeGreaterThan(8);
  await page.waitForTimeout(400);
  await page.mouse.up();
  const under = await page.evaluate(
    ([x, y]) =>
      Number(
        document
          .elementFromPoint(x!, y!)!
          .closest("[data-bmesh-row-id]")!
          .getAttribute("data-bmesh-row-id")!
          .slice(4),
      ) - 1,
    [from.x, from.y + 2 * from.height],
  );
  expect(await state(page)).toMatchObject({ anchor: 2, focus: under });
});

test("T-EX-29 no text of the page is selected by a drag that leaves the grid, in Firefox too", async ({
  page,
}) => {
  await open(page);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const from = await press(page, 6);
  const box = (await page.locator(".bmesh-viewport").boundingBox())!;
  const below = Math.min(page.viewportSize()!.height - 2, box.y + box.height + 60);
  await page.mouse.move(from.x, below, { steps: 8 });
  await page.waitForTimeout(200);
  await page.mouse.move(from.x + 200, Math.max(1, box.y - 40), { steps: 8 });
  await page.waitForTimeout(200);
  expect((await state(page)).selected).toBe("");
  await page.mouse.up();
  expect((await state(page)).selected).toBe("");
});

test("T-EX-29 the page itself does not scroll with it, in Firefox too", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 560 });
  await open(page);
  await page.evaluate(() => (document.body.style.paddingBottom = "2000px"));
  await page.evaluate(() => window.scrollTo(0, 0));
  const from = await press(page, 2);
  expect(from.y).toBeLessThan(500);
  await page.mouse.move(from.x, 558, { steps: 5 });
  await page.waitForTimeout(1_000);
  const during = await state(page);
  expect(during.pageY).toBe(0);
  expect(during.first).toBeGreaterThan(5);
  await page.mouse.up();
});

test("T-EX-29 pinned columns: sideways past a pinned one, in Firefox too", async ({ page }) => {
  await page.setViewportSize({ width: 620, height: 700 });
  await open(page);
  await page.evaluate(() => {
    const { gridApi } = window as never as { gridApi: Api };
    gridApi.setColumnPinning("id", "start");
  });
  await page.evaluate(() => (document.querySelector(".bmesh-viewport")!.scrollLeft = 10_000));
  await page.waitForTimeout(200);
  const from = await press(page, 2, "booked");
  const box = (await page.locator(".bmesh-viewport").boundingBox())!;
  await page.mouse.move(Math.max(1, box.x + 5), from.y, { steps: 6 });
  await expect.poll(async () => (await state(page)).left, { timeout: 8_000 }).toBe(0);
  expect(await state(page)).toMatchObject({ column: "id", focusIn: true });
  await page.mouse.up();
});

test("T-EX-29 Escape in a dialog of the app that takes the focus during the drag", async ({
  page,
}) => {
  await open(page);
  const from = await press(page, 2);
  await page.mouse.move(from.x, from.y + 60, { steps: 4 });
  await page.evaluate(() => {
    const dialog = document.createElement("dialog");
    dialog.innerHTML = "<button>Close</button>";
    document.body.append(dialog);
    dialog.showModal();
  });
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  const { focus } = await state(page);
  await page.mouse.move(from.x, from.y + 150, { steps: 4 });
  await page.waitForTimeout(200);
  expect((await state(page)).focus).toBe(focus);
  await page.mouse.up();
});

test("T-EX-29 the right button, and the menu of the browser: no drag goes on after it, in Firefox too", async ({
  page,
}) => {
  await open(page);
  const from = await press(page, 2, "payee", "right");
  await page.mouse.move(from.x, from.y + 120, { steps: 5 });
  await page.waitForTimeout(100);
  expect((await state(page)).focus).toBeLessThanOrEqual(2);
  await page.mouse.up({ button: "right" });
});

test("T-EX-29 grid gone during the drag, by another page of the app: no error", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await open(page);
  const from = await press(page, 2);
  await page.mouse.move(from.x, page.viewportSize()!.height - 3, { steps: 4 });
  await page.waitForTimeout(200);
  await page.evaluate(() => document.querySelector("[data-bmesh-root]")!.parentElement!.remove());
  await page.waitForTimeout(500);
  await page.mouse.move(from.x, 50, { steps: 4 });
  await page.mouse.up();
  expect(errors).toEqual([]);
});

test("T-EX-29 rows pinned to the bottom: past the lower edge the range ends at a row of the list and is drawn, in Firefox too", async ({
  page,
}) => {
  await page.goto("/?example=sticky-pinned");
  const rows = page.locator(".bmesh-viewport [data-bmesh-row-id]");
  await expect(rows.first()).toBeVisible();
  await page.evaluate(() => document.querySelector(".bmesh-viewport")!.scrollIntoView());
  await page.waitForTimeout(200);
  const spot = await page.evaluate(() => {
    const view = document.querySelector(".bmesh-viewport")!.getBoundingClientRect();
    const x = view.left + view.width / 2;
    const y = view.top + view.height / 2;
    return { x, y, top: view.top, bottom: Math.min(innerHeight, view.bottom) };
  });
  await page.mouse.move(spot.x, spot.y);
  await page.mouse.down();
  await page.mouse.move(spot.x, spot.bottom - 3, { steps: 5 });
  await page.waitForTimeout(1_500);
  const during = await page.evaluate(() => {
    const { gridApi } = window as never as {
      gridApi: Api & {
        getSnapshot(): {
          pinnedTop: readonly { rowId?: string }[];
          pinnedBottom: readonly { rowId?: string }[];
          cellRanges?: { focus: Corner }[];
        };
        _displayRows(): { indexOf(id: string): number | undefined };
      };
    };
    const { cellRanges } = gridApi.getSnapshot();
    const end = cellRanges![0]!.focus.rowId;
    return {
      end,
      isInList: gridApi._displayRows().indexOf(end) !== undefined,
      top: document.querySelector(".bmesh-viewport")!.scrollTop,
      drawn: document.querySelectorAll(".bmesh-cell-range-selected").length > 0,
    };
  });
  await page.mouse.up();
  expect(during.top).toBeGreaterThan(100);
  expect(during).toMatchObject({ isInList: true, drawn: true });
});

test("T-EX-29 without cellCopy() nothing scrolls, and the drag goes on inside of the grid, in Firefox too", async ({
  page,
}) => {
  await page.goto("/?example=virtualization");
  const at = (row: number) =>
    page.locator(`.bmesh-viewport [data-bmesh-row-id="${row}"] [data-bmesh-column-id="account"]`);
  await expect(at(3)).toBeVisible();
  const [from, to] = [(await at(2).boundingBox())!, (await at(5).boundingBox())!];
  await page.mouse.move(from.x + 10, from.y + 5);
  await page.mouse.down();
  await page.mouse.move(from.x + 10, page.viewportSize()!.height - 2, { steps: 5 });
  await page.waitForTimeout(600);
  expect(await page.evaluate(() => document.querySelector(".bmesh-viewport")!.scrollTop)).toBe(0);
  await page.mouse.move(to.x + 10, to.y + 5, { steps: 3 });
  await page.mouse.up();
  const range = await page.evaluate(() => {
    const { gridApi } = window as never as { gridApi: Api };
    const [first] = gridApi.getSnapshot().cellRanges!;
    return [first!.anchor.rowId, first!.focus.rowId];
  });
  expect(range).toEqual(["2", "5"]);
});
