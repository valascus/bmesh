import { expect, test, type Page } from "@playwright/test";

const waitForGrid = async (page: Page): Promise<void> => {
  await page.goto("/?example=interactions");
  await page.waitForFunction(() => "gridApi" in window, undefined, { timeout: 10_000 });
  await expect(page.locator("[data-bmesh-root]")).toBeVisible();
  await expect(page.locator('[data-bmesh-row-id="0"]')).toBeVisible();
};

const row = (page: Page, rowId: string) => page.locator(`[data-bmesh-row-id="${rowId}"]`);

const cell = (page: Page, rowId: string, columnId: string) =>
  page.locator(`[data-bmesh-row-id="${rowId}"] [data-bmesh-column-id="${columnId}"]`);

const gridState = async (page: Page) =>
  page.evaluate(() => {
    const snapshot = (
      window as unknown as {
        gridApi: {
          getSnapshot: () => {
            focusedCell?: { rowId: string; columnId: string };
            rowIdByIndex: readonly string[];
            viewport: { containerHeight: number; rowHeight: number };
            selection: { base: "none" | "all"; include: Map<string, string | null> };
            selectionAnchorId?: string;
            cellRanges?: readonly {
              anchor: { rowId: string; columnId: string };
              focus: { rowId: string; columnId: string };
            }[];
          };
        };
      }
    ).gridApi.getSnapshot();
    return {
      focusedCell: snapshot.focusedCell,
      loadedRowIds: [...snapshot.rowIdByIndex],
      visibleRowCount: Math.floor(snapshot.viewport.containerHeight / snapshot.viewport.rowHeight),
      selectionBase: snapshot.selection.base,
      selectedRowIds: [...snapshot.selection.include.keys()],
      rowAnchorId: snapshot.selectionAnchorId,
      ranges: snapshot.cellRanges,
    };
  });

const activeCell = (page: Page) =>
  page.evaluate(() => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || active.closest("[data-bmesh-root]") === null) {
      return undefined;
    }
    return {
      rowId: active.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id") ?? null,
      columnId: active.getAttribute("data-bmesh-column-id"),
      role: active.getAttribute("role"),
      tabIndex: active.tabIndex,
    };
  });

const tabStopCount = (page: Page) =>
  page.evaluate(
    () =>
      document.querySelectorAll('[data-bmesh-root] [tabindex="0"], [data-bmesh-root][tabindex="0"]')
        .length,
  );

// §8.20 / INV-12: the Grid is one tab stop with roving focus (initially the first header cell; the
// header row is row −1). D-22: Escape clears the cell range only, never the row selection.
test("keyboard navigation, range selection, select-all, and Escape update grid state", async ({
  page,
}) => {
  await waitForGrid(page);
  expect(await tabStopCount(page)).toBe(1);
  const stop = page.locator('[data-bmesh-root] [tabindex="0"]');
  await expect(stop).toHaveAttribute("role", "columnheader");
  await expect(stop).toHaveAttribute("data-bmesh-column-id", "id");
  await stop.focus();

  // Header row is in the navigation: Down enters row 0, Right moves along it.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowRight");
  await expect
    .poll(async () => (await gridState(page)).focusedCell)
    .toEqual({ rowId: "0", columnId: "account" });
  await expect(cell(page, "0", "account")).toHaveAttribute("data-bmesh-focused", "true");
  // Real DOM focus moved with the roving stop, and the stop is still unique.
  expect(await activeCell(page)).toEqual({
    rowId: "0",
    columnId: "account",
    role: "gridcell",
    tabIndex: 0,
  });
  expect(await tabStopCount(page)).toBe(1);

  // Tab leaves the grid (no nested control such as a row-action button is a stop) ...
  await page.keyboard.press("Tab");
  expect(await activeCell(page)).toBeUndefined();
  // ... and Shift+Tab comes back to the same roving stop.
  await page.keyboard.press("Shift+Tab");
  expect(await activeCell(page)).toMatchObject({ rowId: "0", columnId: "account" });

  await page.keyboard.press("End");
  await expect
    .poll(async () => (await gridState(page)).focusedCell)
    .toEqual({ rowId: "0", columnId: "actions" });
  await page.keyboard.press("Home");
  await expect
    .poll(async () => (await gridState(page)).focusedCell)
    .toEqual({ rowId: "0", columnId: "id" });

  // PageDown steps max(1, floor(viewport / rowHeight) − 2) rows (§8.20).
  const { visibleRowCount } = await gridState(page);
  const step = Math.max(1, visibleRowCount - 2);
  await page.keyboard.press("PageDown");
  await expect
    .poll(async () => (await gridState(page)).focusedCell)
    .toEqual({ rowId: String(step), columnId: "id" });
  await page.keyboard.press("PageUp");
  await expect
    .poll(async () => (await gridState(page)).focusedCell)
    .toEqual({ rowId: "0", columnId: "id" });

  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowRight");
  await expect
    .poll(async () => (await gridState(page)).ranges)
    .toEqual([
      { anchor: { rowId: "0", columnId: "id" }, focus: { rowId: "1", columnId: "account" } },
    ]);
  await expect(cell(page, "1", "account")).toHaveAttribute("aria-selected", "true");

  await page.keyboard.press("Control+A");
  // One step to every matching row (master plan §8.4.11).
  expect((await gridState(page)).selectionBase).toBe("all");

  // D-22 `escape: "clear-range"` (default): the first Escape clears the range ...
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await gridState(page)).ranges).toEqual([]);
  expect((await gridState(page)).selectionBase).toBe("all");
  // ... and a second Escape never clears the row selection.
  await page.keyboard.press("Escape");
  expect((await gridState(page)).selectionBase).toBe("all");
});

test("row click modifiers and pointer drag update selection", async ({ page }) => {
  await waitForGrid(page);

  await row(page, "2").click();
  await expect.poll(async () => (await gridState(page)).selectedRowIds).toEqual(["2"]);
  await expect.poll(async () => (await gridState(page)).rowAnchorId).toBe("2");

  await row(page, "4").click({ modifiers: ["ControlOrMeta"] });
  await expect.poll(async () => (await gridState(page)).selectedRowIds.sort()).toEqual(["2", "4"]);
  await row(page, "2").click({ modifiers: ["ControlOrMeta"] });
  await expect.poll(async () => (await gridState(page)).selectedRowIds).toEqual(["4"]);

  await row(page, "2").click();
  await row(page, "5").click({ modifiers: ["Shift"] });
  await expect
    .poll(async () => (await gridState(page)).selectedRowIds)
    .toEqual(["2", "3", "4", "5"]);

  const start = await cell(page, "0", "account").boundingBox();
  const end = await cell(page, "2", "amount").boundingBox();
  if (!start || !end) throw new Error("cell bounds not available");
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2);
  await page.mouse.up();

  await expect
    .poll(async () => (await gridState(page)).ranges)
    .toEqual([
      { anchor: { rowId: "0", columnId: "account" }, focus: { rowId: "2", columnId: "amount" } },
    ]);
  await expect(cell(page, "2", "amount")).toHaveClass(/bmesh-cell-range-selected/);
});

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true });

  test("T-CP-10 a double tap opens the editor of a cell, one tap does not", async ({ page }) => {
    await page.goto("/?example=editing");
    const editor = page.locator(".bmesh-edit-host .bmesh-edit-input");
    const amount = (payment: string) => cell(page, payment, "amount");
    await expect(amount("PAY-0002")).toHaveText("£137.31");

    await amount("PAY-0002").tap();
    await expect(row(page, "PAY-0002")).toHaveAttribute("aria-selected", "true");
    await expect(editor).toHaveCount(0);
    // Far from the first tap, so that the two are not one double tap.
    await amount("PAY-0008").tap();
    await amount("PAY-0008").tap();
    await expect(editor).toBeFocused();
    await expect(editor).toHaveAccessibleName("Amount of PAY-0008");
    await expect(editor).toHaveValue(/^\d/);
  });
});
