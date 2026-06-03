import { expect, test, type Page } from "@playwright/test";

const waitForGrid = async (page: Page): Promise<void> => {
  await page.goto("/?example=interactions");
  await page.waitForFunction(() => "gridApi" in window, undefined, { timeout: 10_000 });
  await expect(page.locator("[data-hbfs-grid-root]")).toBeVisible();
  await expect(page.locator('[data-hbfs-grid-row-id="0"]')).toBeVisible();
};

const row = (page: Page, rowId: string) => page.locator(`[data-hbfs-grid-row-id="${rowId}"]`);

const cell = (page: Page, rowId: string, columnId: string) =>
  page.locator(`[data-hbfs-grid-row-id="${rowId}"] [data-hbfs-grid-column-id="${columnId}"]`);

const gridState = async (page: Page) =>
  page.evaluate(() => {
    const snapshot = (
      window as unknown as {
        gridApi: {
          getSnapshot: () => {
            focusedCell?: { rowId: string; columnId: string };
            rowIdByIndex: readonly string[];
            viewport: { containerHeight: number; rowHeight: number };
            selection: {
              kind: "explicit";
              rowIds: Set<string>;
              rowAnchorId?: string;
              ranges?: readonly {
                anchor: { rowId: string; columnId: string };
                focus: { rowId: string; columnId: string };
              }[];
            };
          };
        };
      }
    ).gridApi.getSnapshot();
    return {
      focusedCell: snapshot.focusedCell,
      loadedRowIds: [...snapshot.rowIdByIndex],
      visibleRowCount: Math.floor(snapshot.viewport.containerHeight / snapshot.viewport.rowHeight),
      selectedRowIds: [...snapshot.selection.rowIds],
      rowAnchorId: snapshot.selection.rowAnchorId,
      ranges: snapshot.selection.ranges,
    };
  });

test("keyboard navigation, range selection, select-all, and Escape update grid state", async ({
  page,
}) => {
  await waitForGrid(page);
  const viewport = page.locator(".hbfs-grid-viewport");
  await viewport.focus();

  await page.keyboard.press("ArrowRight");
  await expect
    .poll(async () => (await gridState(page)).focusedCell)
    .toEqual({
      rowId: "0",
      columnId: "account",
    });
  await expect(cell(page, "0", "account")).toHaveAttribute("data-hbfs-grid-focused", "true");
  await cell(page, "0", "account").focus();
  await expect
    .poll(() =>
      page.evaluate(() => document.activeElement?.getAttribute("data-hbfs-grid-column-id")),
    )
    .toBe("account");
  await page.keyboard.press("Tab");
  await expect
    .poll(() =>
      page.evaluate(() => {
        const active = document.activeElement;
        return active instanceof HTMLElement && active.closest("[data-hbfs-grid-root]") !== null;
      }),
    )
    .toBe(false);
  await viewport.focus();

  await page.keyboard.press("End");
  await expect
    .poll(async () => (await gridState(page)).focusedCell)
    .toEqual({
      rowId: "0",
      columnId: "actions",
    });
  await page.keyboard.press("Home");
  await expect
    .poll(async () => (await gridState(page)).focusedCell)
    .toEqual({
      rowId: "0",
      columnId: "id",
    });

  const visibleRowCount = (await gridState(page)).visibleRowCount;
  await page.keyboard.press("PageDown");
  await expect
    .poll(async () => (await gridState(page)).focusedCell)
    .toEqual({
      rowId: String(visibleRowCount),
      columnId: "id",
    });
  await page.keyboard.press("PageUp");
  await expect
    .poll(async () => (await gridState(page)).focusedCell)
    .toEqual({
      rowId: "0",
      columnId: "id",
    });

  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowRight");
  await expect
    .poll(async () => (await gridState(page)).ranges)
    .toEqual([
      { anchor: { rowId: "0", columnId: "id" }, focus: { rowId: "1", columnId: "account" } },
    ]);
  await expect(cell(page, "1", "account")).toHaveAttribute("aria-selected", "true");

  await page.keyboard.press("Control+A");
  const selected = await gridState(page);
  expect(selected.selectedRowIds).toEqual(selected.loadedRowIds);

  await page.keyboard.press("Escape");
  await expect.poll(async () => (await gridState(page)).ranges).toBeUndefined();
  expect((await gridState(page)).selectedRowIds.length).toBeGreaterThan(0);

  await page.keyboard.press("Escape");
  await expect.poll(async () => (await gridState(page)).selectedRowIds).toEqual([]);
});

test("row click modifiers and pointer drag update selection", async ({ page }) => {
  await waitForGrid(page);

  await row(page, "2").click();
  await expect.poll(async () => (await gridState(page)).selectedRowIds).toEqual(["2"]);
  await expect.poll(async () => (await gridState(page)).rowAnchorId).toBe("2");

  await row(page, "4").click({ modifiers: ["Control"] });
  await expect.poll(async () => (await gridState(page)).selectedRowIds.sort()).toEqual(["2", "4"]);
  await row(page, "2").click({ modifiers: ["Control"] });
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
  await expect(cell(page, "2", "amount")).toHaveClass(/hbfs-grid-cell-range-selected/);
});
