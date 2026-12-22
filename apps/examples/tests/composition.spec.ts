import { expect, test, type Page } from "@playwright/test";

test.use({ colorScheme: "light" });

const openBasic = async (page: Page, direction: "ltr" | "rtl"): Promise<void> => {
  await page.setViewportSize({ width: 1000, height: 720 });
  await page.goto("/?example=basic");
  await page.waitForFunction(() => "gridApi" in window, undefined, { timeout: 10_000 });
  await expect(page.locator('[data-bmesh-row-id="0"]')).toBeVisible();
  await page.getByLabel("Direction").selectOption(direction);
};

interface Misalignment {
  column: string;
  header: number;
  body: number;
}

/** Header and row-0 cells of every column mounted in both, compared by their left edge. */
const misalignedColumns = (page: Page): Promise<{ compared: number; bad: Misalignment[] }> =>
  page.evaluate(() => {
    const headers = document.querySelectorAll<HTMLElement>(
      '[role="columnheader"][data-bmesh-column-id]',
    );
    const bad: { column: string; header: number; body: number }[] = [];
    let compared = 0;
    for (const header of headers) {
      const column = header.dataset.bmeshColumnId ?? "";
      const cell = document.querySelector<HTMLElement>(
        `[data-bmesh-row-id="0"] [role="gridcell"][data-bmesh-column-id="${column}"]`,
      );
      if (!cell) continue;
      const headerLeft = header.getBoundingClientRect().left;
      const bodyLeft = cell.getBoundingClientRect().left;
      compared += 1;
      if (Math.abs(headerLeft - bodyLeft) > 1)
        bad.push({ column, header: headerLeft, body: bodyLeft });
    }
    return { compared, bad };
  });

const scrollViewportTo = async (page: Page, target: "start" | number | "max"): Promise<void> => {
  await page.evaluate((to) => {
    const viewport = document.querySelector<HTMLElement>(".bmesh-viewport");
    if (!viewport) throw new Error("viewport not found");
    const max = viewport.scrollWidth - viewport.clientWidth;
    const magnitude = to === "start" ? 0 : to === "max" ? max : Math.min(to, max);
    // Chromium reports RTL scrollLeft as 0 … -max.
    const rtl = getComputedStyle(viewport).direction === "rtl";
    viewport.scrollLeft = rtl ? -magnitude : magnitude;
  }, target);
  // Let the scroll event, the one pane write and any column-window commit land.
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
};

for (const direction of ["ltr", "rtl"] as const) {
  test(`T-CP-17 header and body columns stay aligned under horizontal scroll (${direction})`, async ({
    page,
  }) => {
    await openBasic(page, direction);
    const scrollable = await page.evaluate(() => {
      const viewport = document.querySelector<HTMLElement>(".bmesh-viewport");
      return viewport ? viewport.scrollWidth - viewport.clientWidth : 0;
    });
    expect(scrollable, "the fixture must overflow horizontally").toBeGreaterThan(300);

    for (const target of ["start", 300, "max"] as const) {
      await scrollViewportTo(page, target);
      const { compared, bad } = await misalignedColumns(page);
      expect(compared, `columns compared at scrollLeft ${target}`).toBeGreaterThan(0);
      expect(bad, `misaligned columns at scrollLeft ${target}`).toEqual([]);
    }
  });
}

test("T-CP-17 the compositor moves the header; without its animation the script does", async ({
  page,
}) => {
  await openBasic(page, "ltr");
  const written = (): Promise<string> =>
    page
      .locator(".bmesh-header-inner")
      .evaluate((element) => element.style.getPropertyValue("--bmesh-scroll-x"));
  await scrollViewportTo(page, 300);
  expect((await misalignedColumns(page)).bad).toEqual([]);
  expect(await written(), "no script write in a scroll frame").toBe("0px");

  await openBasic(page, "ltr");
  await page.addStyleTag({
    content: ".bmesh .bmesh-header .bmesh-header-inner { animation: none !important }",
  });
  await scrollViewportTo(page, 300);
  expect((await misalignedColumns(page)).bad).toEqual([]);
  expect(await written()).toBe("-300px");
});
