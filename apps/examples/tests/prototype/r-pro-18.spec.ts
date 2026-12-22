/**
 * T-PX-18: the keyboard map (R-PRO-18, §8.20) as a user meets it, on the interactions example
 * (100k rows). keyboard.spec.ts (T-KB) covers each command in detail.
 */
import { expect, test, type Page } from "@playwright/test";

interface Harness {
  gridApi: {
    getSnapshot(): {
      viewport: { containerHeight: number; rowHeight: number };
      selection: { kind: string; rowIds?: Set<string>; ranges?: unknown[] };
    };
    getState(): { sort?: unknown };
  };
  queryLog: unknown[];
}

const cell = (page: Page, rowId: string, columnId: string) =>
  page.locator(`[data-bmesh-row-id="${rowId}"] [data-bmesh-column-id="${columnId}"]`);
const header = (page: Page, columnId: string) =>
  page.locator(`[role="columnheader"][data-bmesh-column-id="${columnId}"]`);
/** Elements a Tab can reach inside the grid. */
const tabStops = (page: Page) =>
  page
    .locator('[data-bmesh-part="grid"]')
    .evaluate(
      (grid) =>
        [...grid.querySelectorAll<HTMLElement>("*")].filter((el) => el.tabIndex === 0).length,
    );

test.beforeEach(async ({ page }) => {
  await page.goto("/?example=interactions");
  await expect(cell(page, "0", "id")).toBeVisible();
});

/** Tab from the control before the grid: the one stop is the first header cell. */
const tabIn = async (page: Page): Promise<void> => {
  await page.getByLabel("Direction").focus();
  await page.keyboard.press("Tab");
  await expect(header(page, "id")).toBeFocused();
};

test("T-PX-18 R-PRO-18: one tab stop, the header row is row one, arrows do not wrap", async ({
  page,
}) => {
  await tabIn(page);
  expect(await tabStops(page)).toBe(1);
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowUp");
  await expect(header(page, "id")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(cell(page, "0", "id")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(cell(page, "0", "account")).toBeFocused();
  expect(await tabStops(page)).toBe(1);
  await page.keyboard.press("ArrowUp");
  await expect(header(page, "account")).toBeFocused();

  // Tab leaves the grid.
  await page.keyboard.press("Tab");
  expect(
    await page.evaluate(() => !!document.activeElement?.closest('[data-bmesh-part="grid"]')),
  ).toBe(false);
});

test("T-PX-18 R-PRO-18: Home, End, Ctrl+Home, Ctrl+End and the page step", async ({ page }) => {
  await tabIn(page);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("End");
  await expect(cell(page, "0", "actions")).toBeFocused();
  await page.keyboard.press("Home");
  await expect(cell(page, "0", "id")).toBeFocused();

  const step = await page.evaluate(() => {
    const { viewport } = (window as unknown as Harness).gridApi.getSnapshot();
    return Math.max(1, Math.floor(viewport.containerHeight / viewport.rowHeight) - 2);
  });
  expect(step).toBeGreaterThan(5);
  await page.keyboard.press("PageDown");
  await expect(cell(page, String(step), "id")).toBeFocused();
  await page.keyboard.press("PageDown");
  await expect(cell(page, String(step * 2), "id")).toBeFocused();
  await page.keyboard.press("PageUp");
  await expect(cell(page, String(step), "id")).toBeFocused();

  await page.keyboard.press("Control+End");
  await expect(cell(page, "99999", "actions")).toBeFocused();
  await page.keyboard.press("Control+Home");
  await expect(cell(page, "0", "id")).toBeFocused();
});

test("T-PX-18 R-PRO-18: Enter sorts, Space selects, Shift extends and Escape clears", async ({
  page,
}) => {
  await tabIn(page);
  const sort = () => page.evaluate(() => (window as unknown as Harness).gridApi.getState().sort);
  await page.keyboard.press("Enter");
  await expect.poll(sort).toEqual([{ field: "id", direction: "asc" }]);
  await page.keyboard.press("Enter");
  await expect.poll(sort).toEqual([{ field: "id", direction: "desc" }]);
  await page.keyboard.press("Enter");
  await expect.poll(sort).toBeUndefined();

  await expect(cell(page, "0", "id")).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await expect(cell(page, "0", "id")).toBeFocused();
  const first = page.locator('[data-bmesh-row-id="0"]');
  await page.keyboard.press("Space");
  await expect(first).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Space");
  await expect(first).not.toHaveAttribute("aria-selected", "true");

  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(cell(page, "1", "account")).toHaveAttribute("aria-selected", "true");
  await expect(cell(page, "0", "id")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  await expect(cell(page, "1", "account")).not.toHaveAttribute("aria-selected", "true");
  await expect(cell(page, "1", "account")).toBeFocused();
});
