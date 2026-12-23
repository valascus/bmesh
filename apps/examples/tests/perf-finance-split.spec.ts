import { expect, test, type Page } from "@playwright/test";

// Smoke render of the master plan 10.1 reference fixture: two grids, rows visible in both after the
// seeded 120 ms +- 40 ms latency. Perf budgets are measured by the perf harness, not here.
test("perf-finance-split renders rows in both grids", async ({ page }) => {
  await page.goto("/?example=perf-finance-split");

  const grids = page.locator("[data-perf-grid]");
  await expect(grids).toHaveCount(2);

  for (const label of ["Left grid", "Right grid"]) {
    const grid = page.locator(`[data-perf-grid="${label}"]`);
    await expect(grid.locator("[data-bmesh-root]")).toBeVisible();
    await expect(grid.locator('[role="row"][data-bmesh-row-id]').first()).toBeVisible({
      timeout: 15_000,
    });
    // Windowed: far fewer DOM rows than the 200,000 server rows.
    expect(await grid.locator('[role="row"][data-bmesh-row-id]').count()).toBeLessThan(200);
  }

  await expect(page.getByText("REF-0000000").first()).toBeVisible();
  const handle = await page.evaluate(() => {
    const split = window.__bmeshPerfSplit;
    return split ? { left: split.left.adapter.calls, right: split.right.adapter.calls } : null;
  });
  expect(handle).not.toBeNull();
  expect(handle!.left).toBeGreaterThan(0);
  expect(handle!.right).toBeGreaterThan(0);
});

test("T-PF-09 PF-EXPANDALL: expand all in both grids has at most 5 requests in flight", async ({
  page,
}) => {
  await page.goto("/?example=perf-finance-split-grouped");
  await expect(page.locator("[data-perf-grid] .bmesh-group-row").first()).toBeVisible({
    timeout: 15_000,
  });
  await expect.poll(() => page.evaluate(() => window.__bmeshPerfSplit!.inFlight.now)).toBe(0);
  const before = await page.evaluate(() => {
    const split = window.__bmeshPerfSplit!;
    split.inFlight.max = 0;
    const calls = [split.left.adapter.calls, split.right.adapter.calls];
    for (const { api } of [split.left, split.right]) api.expandAllGroups();
    return calls;
  });
  const slotsLeft = () =>
    page.evaluate(() => {
      const { left, right, inFlight } = window.__bmeshPerfSplit!;
      const rows = [left, right].flatMap(({ api }) => api.getSnapshot().rows);
      return inFlight.now + rows.filter((row) => row.kind === "placeholder").length;
    });
  await expect(page.locator("[data-perf-grid] .bmesh-row[data-bmesh-row-id]").first()).toBeVisible({
    timeout: 15_000,
  });
  await expect.poll(slotsLeft, { timeout: 15_000 }).toBe(0);
  const after = await page.evaluate(() => {
    const { left, right, inFlight } = window.__bmeshPerfSplit!;
    return { max: inFlight.max, calls: [left.adapter.calls, right.adapter.calls] };
  });
  expect(after.max).toBeGreaterThan(0);
  expect(after.max).toBeLessThanOrEqual(5);
  // Only what is in the window and its overscan, of thousands of groups.
  for (const [i, calls] of after.calls.entries())
    expect(calls - before[i]!).toBeLessThanOrEqual(12);
});

/** What is wrong with the cells of the left grid's rows: order, place, text, duplicates. */
const cellFaults = (page: Page): Promise<{ cells: number; columns: number; faults: string[] }> =>
  page.evaluate(() => {
    const root = document.querySelector<HTMLElement>('[data-perf-grid="Left grid"]')!;
    const { api } = window.__bmeshPerfSplit!.left;
    const viewport = root.querySelector<HTMLElement>(".bmesh-viewport")!;
    const rtl = getComputedStyle(viewport).direction === "rtl";
    const edge = (element: Element): number => {
      const rect = element.getBoundingClientRect();
      return rtl ? -rect.right : rect.left;
    };
    const place = new Map<string, number>();
    for (const header of root.querySelectorAll('[role="columnheader"][data-bmesh-column-id]')) {
      place.set(header.getAttribute("data-bmesh-column-id")!, edge(header));
    }
    const faults: string[] = [];
    const columns = new Set<string>();
    let cells = 0;
    for (const row of root.querySelectorAll<HTMLElement>(".bmesh-row[data-bmesh-row-id]")) {
      const rowId = row.dataset.bmeshRowId!;
      let last = 0;
      for (const cell of row.querySelectorAll<HTMLElement>('[role="gridcell"]')) {
        const id = cell.dataset.bmeshColumnId!;
        const at = `${rowId} ${id}`;
        const index = Number(cell.getAttribute("aria-colindex"));
        cells += 1;
        columns.add(id);
        if (index <= last) faults.push(`${at}: colindex ${index} after ${last}`);
        last = index;
        const header = place.get(id);
        if (header !== undefined && Math.abs(edge(cell) - header) > 1) {
          faults.push(`${at}: at ${edge(cell)}, header at ${header}`);
        }
        const isText = cell.getAttribute("data-bmesh-host-text") === "";
        if (isText && cell.textContent !== api.getFormattedCellValue(rowId, id)) {
          faults.push(`${at}: "${cell.textContent}"`);
        }
        if (!isText && cell.childElementCount === 0 && id !== "flags") faults.push(`${at}: empty`);
      }
    }
    // Every column the viewport shows is there, in every row.
    const box = viewport.getBoundingClientRect();
    for (const row of root.querySelectorAll(".bmesh-row[data-bmesh-row-id]")) {
      const main = row.querySelector(".bmesh-row-main")!.getBoundingClientRect();
      const y = main.top + main.height / 2;
      if (y < box.top || y > box.bottom - 20) continue;
      for (
        let x = Math.max(main.left, box.left) + 5;
        x < Math.min(main.right, box.right);
        x += 40
      ) {
        const hit = document.elementFromPoint(x, y);
        if (hit !== null && row.contains(hit) && hit.closest('[role="gridcell"]') === null) {
          const inner = row.querySelector(".bmesh-row-inner")!.getBoundingClientRect();
          if (x > inner.left && x < inner.right) faults.push(`hole at ${x},${y}`);
        }
      }
    }
    return { cells, columns: columns.size, faults };
  });

const frames = (page: Page): Promise<void> =>
  page.evaluate(
    () =>
      new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );

for (const direction of ["ltr", "rtl"] as const) {
  test(`text cells and app renderers of one row stay in column order (${direction})`, async ({
    page,
  }) => {
    // Tall: with this many rows the 27 main columns are over the cell budget, so they virtualise.
    await page.setViewportSize({ width: 900, height: 1700 });
    await page.goto("/?example=perf-finance-split");
    await expect(page.getByText("REF-0000000").first()).toBeVisible({ timeout: 15_000 });
    // The fixture's grids are as wide as their columns: make them scroll.
    await page.addStyleTag({ content: "[data-perf-grid] > * { inline-size: 420px }" });
    await page.evaluate((dir) => void (document.documentElement.dir = dir), direction);
    await expect
      .poll(() =>
        page.evaluate(
          () => window.__bmeshPerfSplit!.left.api.getSnapshot().viewport.containerWidth,
        ),
      )
      .toBeLessThan(500);
    // A new layout takes a new column window: 27 main columns are over the budget now.
    await page.evaluate(() => window.__bmeshPerfSplit!.left.api.setColumnWidth("ref", 121));
    await expect.poll(async () => (await cellFaults(page)).columns).toBeLessThan(30);
    await frames(page);
    const check = async (step: string): Promise<void> => {
      // A jump past the mounted columns shows them in a deferred commit.
      await expect(async () => {
        const { cells, faults } = await cellFaults(page);
        expect(faults.slice(0, 5), step).toEqual([]);
        expect(cells, step).toBeGreaterThan(50);
      }).toPass({ timeout: 5_000 });
    };
    await check("at rest");
    const scroll = (axis: "x" | "y", to: number) =>
      page.evaluate(
        ([along, target]) => {
          const viewport = document.querySelector<HTMLElement>(
            '[data-perf-grid="Left grid"] .bmesh-viewport',
          )!;
          const rtl = getComputedStyle(viewport).direction === "rtl";
          if (along === "y") viewport.scrollTop = target;
          else viewport.scrollLeft = rtl ? -target : target;
        },
        [axis, to] as const,
      );
    for (const x of [300, 900, 1500, 600, 0]) {
      await scroll("x", x);
      await frames(page);
      await check(`scrolled to ${x}`);
    }
    await scroll("y", 200);
    await frames(page);
    await check("scrolled down");
    const change = async (step: string, run: () => void): Promise<void> => {
      await page.evaluate(run);
      await frames(page);
      await check(step);
    };
    // The start pane gets text next to its app renderers, and the main pane loses its first column.
    await change("pinned", () => {
      const { api } = window.__bmeshPerfSplit!.left;
      api.setColumnPinning("ref", "start");
      api.setColumnPinning("account", "end");
    });
    // The main pane changes kind: text only, then with app renderers again.
    await change("renderers hidden", () => {
      const { api } = window.__bmeshPerfSplit!.left;
      for (const id of ["status", "amount", "score", "flags"]) api.setColumnVisibility(id, false);
    });
    await change("renderers shown", () => {
      const { api } = window.__bmeshPerfSplit!.left;
      for (const id of ["status", "amount", "score", "flags"]) api.setColumnVisibility(id, true);
    });
    await change("unpinned", () => {
      const { api } = window.__bmeshPerfSplit!.left;
      api.setColumnPinning("ref", null);
      api.setColumnPinning("account", null);
      api.setColumnWidth("counterparty", 190);
    });
  });
}
