// Keyboard and roving focus in a real browser (master plan §8.20, INV-12, ADR-0027). These specs
// stand in for axe `scrollable-region-focusable` on the Body viewport (ADR-0027): the keyboard
// alone reaches every row and column, with real DOM focus and the cell in view.
import { expect, firefox, test, type Page } from "@playwright/test";

const TOTAL_ROWS = 100_000;
const LAST_COLUMN = "actions";

interface ActiveInfo {
  readonly rowId: string | null;
  readonly columnId: string | null;
  readonly role: string | null;
  readonly inView: boolean;
}

const open = async (page: Page): Promise<void> => {
  await page.goto("/?example=interactions");
  await page.waitForFunction(() => "gridApi" in window, undefined, { timeout: 10_000 });
  await expect(page.locator('[data-bmesh-row-id="0"]')).toBeVisible();
  // A tabbable element after the grid, so "Tab leaves the grid" is observable in every browser
  // (Firefox moves focus to its own UI past the last element and keeps activeElement).
  await page.evaluate(() => {
    const sentinel = document.createElement("button");
    sentinel.textContent = "after the grid";
    sentinel.setAttribute("data-test-sentinel", "");
    document.body.append(sentinel);
  });
};

/** The focused element inside the grid, and whether it is fully inside the Body/header box. */
const active = (page: Page): Promise<ActiveInfo | undefined> =>
  page.evaluate(() => {
    const element = document.activeElement;
    // Firefox: tabbing past the last element moves focus to the browser UI and leaves
    // activeElement in place, so a document without focus counts as "focus left the grid".
    if (
      !document.hasFocus() ||
      !(element instanceof HTMLElement) ||
      element.closest("[data-bmesh-root]") === null
    ) {
      return undefined;
    }
    const rect = element.getBoundingClientRect();
    const scroller = element.closest(".bmesh-viewport") ?? element.closest("[data-bmesh-root]");
    const box = (scroller ?? document.body).getBoundingClientRect();
    const inView =
      rect.height > 0 &&
      rect.top >= box.top - 1 &&
      rect.bottom <= box.bottom + 1 &&
      rect.left >= box.left - 1 &&
      rect.right <= box.right + 1;
    return {
      rowId: element.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id") ?? null,
      columnId: element.getAttribute("data-bmesh-column-id"),
      role: element.getAttribute("role"),
      inView,
    };
  });

const tabStops = (page: Page): Promise<number> =>
  page.evaluate(
    () =>
      Array.from(document.querySelectorAll<HTMLElement>("[data-bmesh-root] *")).filter(
        (element) => element.tabIndex >= 0 && !element.hasAttribute("disabled"),
      ).length,
  );

/** Tabs from the top of the document until focus enters the grid (keyboard only). */
const tabIntoGrid = async (page: Page): Promise<void> => {
  for (let i = 0; i < 60; i += 1) {
    await page.keyboard.press("Tab");
    if ((await active(page)) !== undefined) return;
  }
  throw new Error("Tab never reached the grid");
};

test.describe("keyboard (§8.20)", () => {
  test("T-KB-01 one tab stop", async ({ page }) => {
    await open(page);
    // Exactly one tabbable element inside the grid: the first header cell. The Body viewport is
    // an explicit tabIndex=-1 scroller (ADR-0027) so the browser never makes it a stop.
    expect(await tabStops(page)).toBe(1);
    await expect(page.locator(".bmesh-viewport")).toHaveAttribute("tabindex", "-1");
    await tabIntoGrid(page);
    expect(await active(page)).toMatchObject({ role: "columnheader", columnId: "id" });
    // One more Tab leaves the grid; Shift+Tab returns to the same stop.
    await page.keyboard.press("Tab");
    expect(await active(page)).toBeUndefined();
    await page.keyboard.press("Shift+Tab");
    expect(await active(page)).toMatchObject({ role: "columnheader", columnId: "id" });
  });

  test("T-KB-02 arrows incl. header row: the keyboard alone reaches the last column", async ({
    page,
  }) => {
    await open(page);
    await tabIntoGrid(page);
    await page.keyboard.press("ArrowDown");
    expect(await active(page)).toMatchObject({ rowId: "0", columnId: "id", inView: true });
    await page.keyboard.press("End");
    expect(await active(page)).toEqual({
      rowId: "0",
      columnId: LAST_COLUMN,
      role: "gridcell",
      inView: true,
    });
    // No wrap at the right edge; Up returns to the header row.
    await page.keyboard.press("ArrowRight");
    expect(await active(page)).toMatchObject({ rowId: "0", columnId: LAST_COLUMN });
    await page.keyboard.press("ArrowUp");
    expect(await active(page)).toMatchObject({ role: "columnheader", columnId: LAST_COLUMN });
    await page.keyboard.press("ArrowUp");
    expect(await active(page)).toMatchObject({ role: "columnheader", columnId: LAST_COLUMN });
    expect(await tabStops(page)).toBe(1);
  });

  test("T-KB-04 PgUp/PgDn step and one window fetch: the keyboard alone reaches the last row", async ({
    page,
  }) => {
    await open(page);
    await tabIntoGrid(page);
    await page.keyboard.press("ArrowDown");
    const step = await page.evaluate(() => {
      const { viewport } = (
        window as unknown as {
          gridApi: { getSnapshot(): { viewport: { containerHeight: number; rowHeight: number } } };
        }
      ).gridApi.getSnapshot();
      return Math.max(1, Math.floor(viewport.containerHeight / viewport.rowHeight) - 2);
    });
    await page.keyboard.press("PageDown");
    await expect.poll(() => active(page)).toMatchObject({ rowId: String(step), inView: true });
    await page.keyboard.press("PageUp");
    await expect.poll(() => active(page)).toMatchObject({ rowId: "0", inView: true });

    // Ctrl+End: the last row of 100k (outside the loaded window) scrolls in and takes focus.
    await page.keyboard.press("Control+End");
    await expect
      .poll(() => active(page), { timeout: 10_000 })
      .toEqual({
        rowId: String(TOTAL_ROWS - 1),
        columnId: LAST_COLUMN,
        role: "gridcell",
        inView: true,
      });
    // Ctrl+Home goes back to the first cell.
    await page.keyboard.press("Control+Home");
    await expect
      .poll(() => active(page), { timeout: 10_000 })
      .toEqual({ rowId: "0", columnId: "id", role: "gridcell", inView: true });
    expect(await tabStops(page)).toBe(1);
  });

  // ADR-0027: after the active row is wheel-scrolled out of the virtualised window, the Grid still
  // has exactly one working tab stop and focus is never on <body> (INV-12).
  test("one working tab stop after wheel-scrolling the active row out of the window", async ({
    page,
  }) => {
    await open(page);
    await tabIntoGrid(page);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowRight");
    expect(await active(page)).toMatchObject({ rowId: "0", columnId: "account" });

    const viewport = page.locator(".bmesh-viewport");
    await viewport.hover();
    for (let i = 0; i < 10; i += 1) await page.mouse.wheel(0, 4_000);
    await expect
      .poll(() => page.evaluate(() => document.querySelector(".bmesh-viewport")?.scrollTop ?? 0))
      .toBeGreaterThan(20_000);

    // Focus is on a defined cell of the grid (never <body>), and there is exactly one stop.
    await expect.poll(() => active(page)).toMatchObject({ role: "gridcell", columnId: "account" });
    expect(await tabStops(page)).toBe(1);
    const landed = await active(page);

    // The stop works: Tab out, Shift+Tab back onto the same cell, arrows keep navigating.
    await page.keyboard.press("Tab");
    expect(await active(page)).toBeUndefined();
    await page.keyboard.press("Shift+Tab");
    expect(await active(page)).toMatchObject({ rowId: landed?.rowId, columnId: "account" });
    await page.keyboard.press("ArrowDown");
    await expect
      .poll(() => active(page), { timeout: 10_000 })
      .toMatchObject({
        rowId: String(Number(landed?.rowId) + 1),
        columnId: "account",
        inView: true,
      });
    expect(await tabStops(page)).toBe(1);
  });
});

test("T-KB-10 focused row retained across a far wheel scroll", async ({ page }) => {
  await open(page);
  await tabIntoGrid(page);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowRight");
  expect(await active(page)).toMatchObject({ rowId: "0", columnId: "account" });
  await page.locator(".bmesh-viewport").hover();
  for (let i = 0; i < 10; i += 1) await page.mouse.wheel(0, 4_000);
  await expect
    .poll(() => page.evaluate(() => document.querySelector(".bmesh-viewport")?.scrollTop ?? 0))
    .toBeGreaterThan(20_000);
  // E-31: the focused row stays mounted (retained slot) and keeps real DOM focus.
  await expect(page.locator('[data-bmesh-row-id="0"]')).toHaveCount(1);
  await expect
    .poll(() => active(page))
    .toMatchObject({ rowId: "0", columnId: "account", role: "gridcell" });
  expect(await tabStops(page)).toBe(1);
  // Arrow back: the next row scrolls in and takes focus.
  await page.keyboard.press("ArrowDown");
  await expect
    .poll(() => active(page), { timeout: 10_000 })
    .toMatchObject({ rowId: "1", columnId: "account", inView: true });
});

test("T-KB-01 one tab stop in Firefox (tabIndex=-1 Body scroller)", async ({ baseURL }) => {
  // Starting a second browser is most of this test: on a busy machine it alone takes 30 s.
  test.setTimeout(120_000);
  let server;
  try {
    server = await firefox.launchServer();
  } catch {
    test.skip(true, "Playwright Firefox is not installed");
    return;
  }
  try {
    const browser = await firefox.connect(server.wsEndpoint());
    const page = await browser.newPage(baseURL === undefined ? {} : { baseURL });
    await open(page);
    expect(await tabStops(page)).toBe(1);
    await tabIntoGrid(page);
    expect(await active(page)).toMatchObject({ role: "columnheader", columnId: "id" });
    await page.keyboard.press("Tab");
    expect(await active(page)).toBeUndefined();
  } finally {
    // Not `close()`: on Windows Firefox can take over 30 s to leave by itself.
    await server.kill();
  }
});
