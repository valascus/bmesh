import { expect, test, type Page } from "@playwright/test";

test.setTimeout(100_000);

/** Largest distance between a header cell and the cell of the same column in the first row. */
const drift = (page: Page, name: string): Promise<{ compared: number; worst: number }> =>
  page.evaluate(async (grid) => {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const frame = document.querySelector(`.frame-${grid}`)!;
    let worst = 0;
    let compared = 0;
    const own = (e: Element) => e.closest('[class^="frame-"]') === frame;
    for (const header of [...frame.querySelectorAll('[role="columnheader"]')].filter(own)) {
      const id = header.getAttribute("data-bmesh-column-id");
      const cell = [
        ...frame.querySelectorAll(
          `[data-bmesh-row-id] [role="gridcell"][data-bmesh-column-id="${id}"]`,
        ),
      ].filter((e) => own(e) && !e.closest(".bmesh-fit-probe"))[0];
      if (!cell) continue;
      compared += 1;
      worst = Math.max(
        worst,
        Math.abs(header.getBoundingClientRect().left - cell.getBoundingClientRect().left),
      );
    }
    return { compared, worst };
  }, name);
const scrollX = (page: Page, name: string, left: number) =>
  page.evaluate(
    async ([grid, to]) => {
      const frame = document.querySelector(`.frame-${grid}`)!;
      const body = [...frame.querySelectorAll<HTMLElement>(".bmesh-viewport")].find(
        (e) => e.closest('[class^="frame-"]') === frame,
      )!;
      body.scrollLeft =
        getComputedStyle(body).direction === "rtl" ? -(to as number) : (to as number);
      await new Promise((r) => setTimeout(r, 400));
    },
    [name, left] as const,
  );

for (const query of ["", "&dir=rtl", "&zoom=1.5", "&zoom=0.8", "&render"]) {
  test(`T-CP-18 headers of nested grids follow their own body (${query || "plain"})`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`/?example=nested-grids${query}`);
    await page.waitForSelector('[data-bmesh-row-id="outer3"]');
    await page.evaluate(() =>
      (window as never as { outer: { toggleDetail(id: string): void } }).outer.toggleDetail(
        "outer1",
      ),
    );
    await page.waitForSelector('[data-bmesh-row-id="inner2"]');
    for (const [outer, inner] of [
      [0, 0],
      [700, 0],
      [700, 333],
      [90, 900],
      [0, 900],
      [1200, 0],
    ] as const) {
      await scrollX(page, "outer", outer);
      await scrollX(page, "inner", inner);
      for (const name of ["outer", "inner"]) {
        const { compared, worst } = await drift(page, name);
        expect(compared).toBeGreaterThan(2);
        expect(worst, `${name} at ${outer}/${inner}`).toBeLessThanOrEqual(1.5);
      }
    }
    expect(errors).toEqual([]);
  });
}

test("T-KB-26 focus and text selection survive cells that come and go around them", async ({
  page,
}) => {
  await page.goto("/?example=nested-grids&render");
  await page.waitForSelector('[data-bmesh-row-id="outer3"]');
  const cell = page.locator('[data-bmesh-row-id="outer2"] [data-bmesh-column-id="c4"]').first();
  await cell.click();
  const focused = () =>
    page.evaluate(() => {
      const e = document.activeElement?.closest("[data-bmesh-column-id]");
      return `${e?.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id")}.${e?.getAttribute("data-bmesh-column-id")}`;
    });
  expect(await focused()).toBe("outer2.c4");
  type Api = Record<string, (...args: unknown[]) => unknown>;
  const steps: ((api: Api) => void)[] = [
    (api) => api["setColumnOverlays"]!([]),
    (api) => api["setColumnOrder"]!(["c4", "c3", "c2", "c1", "c0"]),
    (api) => api["setColumnPinning"]!("c3", "start"),
    (api) => api["setColumnPinning"]!("c4", "start"),
    (api) => api["setColumnPinning"]!("c4", null),
    (api) => api["setColumnVisibility"]!("c1", false),
  ];
  for (const step of steps) {
    await page.evaluate(`(${step.toString()})(window.outer)`);
    await page.waitForTimeout(300);
    expect(await focused(), step.toString()).toBe("outer2.c4");
  }
});

test("T-VZ-16 a chevron click keeps the page of rows in place", async ({ page }) => {
  await page.goto("/?example=nested-grids");
  await page.waitForSelector('[data-bmesh-row-id="outer3"]');
  const scroller = page.locator(".frame-outer .bmesh-viewport").first();
  await scroller.evaluate((e) => (e.scrollTop = 1000));
  await page.waitForTimeout(500);
  const id = await page.evaluate(() => {
    const top = document.querySelector(".frame-outer .bmesh-viewport")!.getBoundingClientRect().top;
    const rows = [...document.querySelectorAll<HTMLElement>("[data-bmesh-row-id]")]
      .filter(
        (r) =>
          r.querySelector("[data-bmesh-tree-toggle]") && r.getBoundingClientRect().top > top + 60,
      )
      .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
    return rows[0]!.getAttribute("data-bmesh-row-id")!;
  });
  const row = page.locator(`[data-bmesh-row-id="${id}"]`);
  const before = (await row.boundingBox())!.y;
  await row.locator("[data-bmesh-tree-toggle]").click();
  await page.waitForTimeout(400);
  expect((await row.boundingBox())!.y).toBeCloseTo(before, 0);
  await expect(page.locator(`[data-bmesh-row-id="child:${id}/${id}x1"]`)).toBeVisible();
  await row.locator("[data-bmesh-tree-toggle]").click();
  await page.waitForTimeout(400);
  expect((await row.boundingBox())!.y).toBeCloseTo(before, 0);
});

test("T-LC-12 many mounts leave no nodes or listeners", async ({ page }) => {
  await page.goto("/?example=nested-grids&render");
  await page.waitForSelector('[data-bmesh-row-id="outer3"]');
  const client = await page.context().newCDPSession(page);
  const cycle = async (n: number) => {
    for (let i = 0; i < n; i += 1) {
      await page.evaluate(async () => {
        const api = (window as never as { outer: Record<string, (...a: unknown[]) => void> }).outer;
        api["toggleDetail"]!("outer1");
        await new Promise((r) => setTimeout(r, 90));
        api["toggleDetail"]!("outer1");
        await new Promise((r) => setTimeout(r, 30));
      });
    }
    await page.waitForTimeout(500);
    await client.send("HeapProfiler.collectGarbage");
    return client.send("Memory.getDOMCounters");
  };
  const first = await cycle(15);
  const second = await cycle(45);
  expect(second.nodes - first.nodes).toBeLessThan(600);
  expect(second.jsEventListeners - first.jsEventListeners).toBeLessThan(30);
});

test("T-KB-20 a chevron cell with an app renderer sits in a gridcell and works by keyboard", async ({
  page,
}) => {
  await page.goto("/?example=nested-grids&render");
  await page.waitForSelector('[data-bmesh-row-id="outer3"]');
  await page.evaluate(() => {
    const api = (window as never as { outer: Record<string, (...a: unknown[]) => void> }).outer;
    api["setColumnOrder"]!(["c3", "c0", "c1"]);
  });
  await page.waitForTimeout(400);
  const row = page.locator('[data-bmesh-row-id="outer0"]').first();
  const chevron = row.locator("[data-bmesh-tree-toggle]");
  await row.locator('[role="gridcell"][data-bmesh-column-id="c3"]').click();
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(300);
  const byArrow = await chevron.getAttribute("aria-expanded");
  await page.keyboard.press("ArrowLeft");
  await expect(chevron).toHaveAttribute("aria-expanded", "false");
  await chevron.click();
  await page.waitForTimeout(300);
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(300);
  const focused = await page.evaluate(() =>
    document.activeElement?.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id"),
  );
  const inCell = await chevron.evaluate((e) => e.closest('[role="gridcell"]') !== null);
  expect({ byArrow, focused, inCell }).toEqual({
    byArrow: "true",
    focused: "child:outer0/outer0x1",
    inCell: true,
  });
});

test("T-KB-24 closed chevrons point to where the row opens, in both directions", async ({
  page,
}) => {
  for (const [dir, mirrored] of [
    ["ltr", false],
    ["rtl", true],
  ] as const) {
    await page.goto(`/?example=nested-grids&dir=${dir}`);
    const glyph = page
      .locator('[data-bmesh-row-id="outer0"] [data-bmesh-tree-toggle] [aria-hidden]')
      .first();
    await expect(glyph).toHaveText("▸");
    const transform = await glyph.evaluate((e) => getComputedStyle(e).transform);
    expect(transform === "matrix(-1, 0, 0, 1, 0, 0)").toBe(mirrored);
  }
});
