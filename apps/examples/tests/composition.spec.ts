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

// ── Columns: pinned zones, resize, reorder ───────────────────────────────────

interface ColumnsHarness {
  gridApi: {
    subscribe(listener: () => void): () => void;
    getState(): { columns: { order: string[]; widths: Record<string, number> } };
  };
  commits: string[];
}

const openItems = async (page: Page): Promise<void> => {
  await page.goto("/?example=items");
  await expect(page.locator('[data-bmesh-row-id="0"]')).toBeVisible();
};
const columnHeader = (page: Page, id: string) =>
  page.locator(`[role="columnheader"][data-bmesh-column-id="${id}"]`);
/** Records every change of the column state the grid publishes from here on. */
const recordColumnCommits = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as ColumnsHarness;
    const read = () => JSON.stringify(w.gridApi.getState().columns);
    let last = read();
    w.commits = [];
    w.gridApi.subscribe(() => {
      const next = read();
      if (next !== last) w.commits.push((last = next));
    });
  });
const columnCommits = (page: Page) =>
  page.evaluate(() => (window as unknown as ColumnsHarness).commits.length);

test("T-CP-12 header and rows split their columns into the pinned zones", async ({ page }) => {
  await openItems(page);
  for (const scope of [".bmesh-header", '[data-bmesh-row-id="0"]']) {
    const ids = (pane: string) =>
      page
        .locator(`${scope} .bmesh-pane-${pane} > [data-bmesh-column-id]`)
        .evaluateAll((cells) => cells.map((cell) => cell.getAttribute("data-bmesh-column-id")));
    expect(await ids("start"), scope).toEqual(["id"]);
    expect(await ids("end"), scope).toEqual(["status", "actions"]);
  }
  // The edge class of the last pinned column does not exist: see T-PX-20 (test.fixme).
});

test("T-CP-13 a resize drags a guide line and commits once, on release", async ({ page }) => {
  await openItems(page);
  const rootBox = (await page.locator('[data-bmesh-part="root"]').boundingBox())!;
  const guide = () =>
    page.locator('[data-bmesh-part="root"]').evaluate((element) => {
      const style = getComputedStyle(element, "::after");
      return style.content === "none" ? null : Number.parseFloat(style.left);
    });
  const header = (await columnHeader(page, "amount").boundingBox())!;
  const handle = columnHeader(page, "amount").getByRole("separator", { name: "Resize Amount" });
  const box = (await handle.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await recordColumnCommits(page);
  expect(await guide()).toBeNull();

  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 60, y, { steps: 6 });
  await expect.poll(guide).toBeCloseTo(x + 60 - rootBox.x, 0);
  // The line stops where the column would: at the minimum width.
  await page.mouse.move(x - 400, y, { steps: 6 });
  await expect.poll(guide).toBeCloseTo(x - rootBox.x - (header.width - 40), 0);
  await page.mouse.move(x + 40, y, { steps: 6 });
  await expect.poll(guide).toBeCloseTo(x + 40 - rootBox.x, 0);
  expect(await columnCommits(page)).toBe(0);
  expect((await columnHeader(page, "amount").boundingBox())!.width).toBe(header.width);

  await page.mouse.up();
  await expect.poll(guide).toBeNull();
  await expect
    .poll(async () => (await columnHeader(page, "amount").boundingBox())!.width)
    .toBeCloseTo(header.width + 40, 0);
  expect(await columnCommits(page)).toBe(1);
});

test("T-CP-14 a header drag reorders within its zone, with a drop indicator", async ({ page }) => {
  await openItems(page);
  const order = () =>
    page.evaluate(() => (window as unknown as ColumnsHarness).gridApi.getState().columns.order);
  const before = await order();
  const source = (await columnHeader(page, "account")
    .locator(".bmesh-header-cell-label")
    .boundingBox())!;
  const target = (await columnHeader(page, "amount").boundingBox())!;
  await recordColumnCommits(page);

  await page.mouse.move(source.x + 5, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + target.width * 0.7, target.y + target.height / 2, {
    steps: 12,
  });
  await expect(columnHeader(page, "amount")).toHaveClass(/bmesh-header-cell-drop-after/);
  expect(await columnCommits(page)).toBe(0);
  await page.mouse.up();

  const expected = before.filter((id) => id !== "account");
  expected.splice(expected.indexOf("amount") + 1, 0, "account");
  await expect.poll(order).toEqual(expected);
  expect(await columnCommits(page)).toBe(1);
  await expect(page.locator(".bmesh-header-cell-drop-after")).toHaveCount(0);
});

// R-PRO-27's menu half: the column menu has no Move left / Move right (P8 scope lists them).
test.fixme("T-CP-14 the column menu moves a column left and right", async ({ page }) => {
  await openItems(page);
  await page.getByRole("button", { name: "Column menu: Account" }).click();
  await page.getByRole("menuitem", { name: "Move right" }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as ColumnsHarness).gridApi.getState().columns.order.indexOf("account"),
      ),
    )
    .toBe(2);
});
