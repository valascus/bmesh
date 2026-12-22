/**
 * P2 render gates (master plan §10.2). The counts and limits that do not depend on the machine run
 * here, in the browser suite. The timings are measured by the perf harness (`perf/browser`, on the
 * production build, `bun run test:perf:browser`): their tests here fail when the harness, the metric
 * extraction or the budget no longer carries them.
 */
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { PERF_BUDGETS } from "../../../../perf/budgets";

const source = (file: string): string =>
  readFileSync(new URL(`../../../../${file}`, import.meta.url), "utf8");

/** The budget names `id` as its measure, `metrics.ts` extracts it, the harness runs the scenario. */
const measuredBy = (id: string, budgets: readonly string[], scenarios: readonly string[]) => {
  const harness = source("perf/browser/grid.perf.spec.ts");
  const metrics = source("perf/metrics.ts");
  for (const scenario of scenarios) expect(harness, scenario).toContain(scenario);
  for (const budgetId of budgets) {
    const budget = PERF_BUDGETS.find((entry) => entry.id === budgetId);
    expect(budget?.measuredBy, budgetId).toContain(id);
    expect(metrics, budgetId).toContain(`"${budgetId}"`);
  }
};

test("T-PF-01 PF-SCROLL and PF-DOM are measured by perf/browser/grid.perf.spec.ts", () => {
  measuredBy("T-PF-01", ["PF-SCROLL", "PF-DOM"], ['"vertical 1 row/frame"', "domNodesPerGrid"]);
});

test("T-PF-03 PF-HSCROLL is measured by perf/browser/grid.perf.spec.ts", () => {
  measuredBy("T-PF-03", ["PF-HSCROLL"], ['"horizontal 12 px/frame"']);
});

test("T-PF-04 PF-FOCUS is measured by perf/browser/grid.perf.spec.ts", () => {
  measuredBy("T-PF-04", ["PF-FOCUS"], ['"focusMove"', "scriptMs"]);
});

test("T-PF-05 PF-SELECT is measured by perf/browser/grid.perf.spec.ts", () => {
  measuredBy("T-PF-05", ["PF-SELECT"], ['"toggleRowSelection"', '"selectAll"', "scriptMs"]);
});

/** React calls this hook on every commit, in development and production builds. */
const countCommits = (page: Page) =>
  page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    w.commits = 0;
    w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true,
      renderers: new Map(),
      inject: () => 1,
      onCommitFiberRoot: () => void (w.commits = (w.commits as number) + 1),
      onCommitFiberUnmount: () => {},
      onPostCommitFiberRoot: () => {},
    };
  });

test("T-PF-02 PF-COMMITS: at most 1 commit per window change, 0 otherwise", async ({ page }) => {
  await countCommits(page);
  await page.goto("/?example=virtualization");
  await expect(page.locator('[data-bmesh-row-id="0"]')).toBeVisible();

  const frames = await page.evaluate(async () => {
    const view = document.querySelector<HTMLElement>(".bmesh-viewport")!;
    const w = window as unknown as { commits: number };
    const frame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));
    const mounted = () =>
      Array.from(view.querySelectorAll<HTMLElement>("[data-bmesh-row-id]"), (row) => {
        return row.dataset.bmeshRowId;
      }).join();
    view.scrollTop = 3_200;
    // The fill of the jump: wait until forty frames bring no commit.
    for (let quiet = 0, seen = -1; quiet < 40; quiet += 1) {
      await frame();
      if (w.commits !== seen) quiet = 0;
      seen = w.commits;
    }
    // One scroll per frame, as a hand on a wheel: within a row, over a row edge, a row, a tick.
    const steps = [
      ...Array<number>(20).fill(5),
      ...Array<number>(8).fill(32),
      ...Array<number>(8).fill(100),
      ...Array<number>(20).fill(-5),
      ...Array<number>(8).fill(-100),
    ];
    const out: { changed: boolean; commits: number; ms: number }[] = [];
    let [at, rows, commits] = [await frame(), mounted(), w.commits];
    for (const by of steps) {
      view.scrollTop += by;
      const now = await frame();
      const next = mounted();
      out.push({ changed: next !== rows, commits: w.commits - commits, ms: now - at });
      [at, rows, commits] = [now, next, w.commits];
    }
    return out;
  });

  // A stall longer than the fill's 120 ms rest is not a scroll: the idle fill may run in it.
  const scrolled = frames.filter((entry) => entry.ms < 100);
  expect(scrolled.filter((entry) => entry.changed).length).toBeGreaterThan(10);
  expect(scrolled.filter((entry) => !entry.changed).length).toBeGreaterThan(10);
  expect(scrolled.filter((entry) => entry.commits > (entry.changed ? 1 : 0))).toEqual([]);
});

const MAX_ROWS = 2_000_000;

/** The data rows in view against the Body's box, with what each says about itself. */
const rowsInView = (page: Page) =>
  page.evaluate(() => {
    const view = document.querySelector<HTMLElement>(".bmesh-viewport")!;
    const box = view.getBoundingClientRect();
    const rows = Array.from(view.querySelectorAll<HTMLElement>("[data-bmesh-row-id]"))
      .map((row) => ({
        index: Number(row.dataset.bmeshRowId),
        ariaRowIndex: Number(row.getAttribute("aria-rowindex")),
        account: row.querySelector('[data-bmesh-column-id="account"]')?.textContent,
        rect: row.getBoundingClientRect(),
      }))
      .filter(
        (row) => row.rect.bottom > box.top + 1 && row.rect.top < box.top + view.clientHeight - 1,
      )
      .sort((a, b) => a.rect.top - b.rect.top);
    const bottom = box.top + view.clientHeight;
    return {
      scrollHeight: view.scrollHeight,
      indexes: rows.map((row) => row.index),
      wrong: rows.filter(
        (row) =>
          row.ariaRowIndex !== row.index + 2 ||
          row.account !== `Account ${String(row.index).padStart(6, "0")}`,
      ).length,
      // How far the rows leave the Body uncovered, above and below.
      gapTop: rows.length === 0 ? Infinity : rows[0]!.rect.top - box.top,
      gapBottom: rows.length === 0 ? Infinity : bottom - rows.at(-1)!.rect.bottom,
      lastBottom: rows.length === 0 ? Infinity : rows.at(-1)!.rect.bottom - bottom,
    };
  });

test("T-PF-08 PF-MAXROWS: 2,000,000 rows with scaled scroll, the last row exact", async ({
  page,
}) => {
  // Two million rows in a second browser: 3 to 9 s alone, over 30 s on a busy computer.
  test.setTimeout(120_000);
  await page.goto(`/?example=virtualization&rows=${MAX_ROWS}`);
  await expect(page.locator('[data-bmesh-row-id="0"]')).toBeVisible();
  await expect(page.getByRole("grid")).toHaveAttribute("aria-rowcount", String(MAX_ROWS + 1));
  // 64,000,000 px of rows in a smaller scroll box: the domain is scaled.
  expect((await rowsInView(page)).scrollHeight).toBeLessThan((MAX_ROWS * 32) / 2);

  const view = page.locator(".bmesh-viewport");
  const settled = async (first: number, last: number) => {
    await expect
      .poll(async () => {
        const { indexes, wrong, gapTop, gapBottom } = await rowsInView(page);
        const contiguous = indexes.every((index, i) => index === indexes[0]! + i);
        const covered = gapTop <= 1 && gapBottom <= 1;
        const inRange = indexes[0]! >= first && indexes.at(-1)! <= last;
        return { contiguous, covered, inRange, wrong };
      })
      .toEqual({ contiguous: true, covered: true, inRange: true, wrong: 0 });
    return rowsInView(page);
  };

  await view.evaluate((el) => (el.scrollTop = (el.scrollHeight - el.clientHeight) / 2));
  await settled(MAX_ROWS / 2 - 100, MAX_ROWS / 2 + 100);

  await view.evaluate((el) => (el.scrollTop = el.scrollHeight));
  const end = await settled(MAX_ROWS - 100, MAX_ROWS - 1);
  expect(end.indexes.at(-1)).toBe(MAX_ROWS - 1);
  expect(Math.abs(end.lastBottom), "the last row ends where the Body ends").toBeLessThanOrEqual(1);

  // And by keyboard: from the top to the last cell, then up.
  await view.evaluate((el) => (el.scrollTop = 0));
  await settled(0, 100);
  await page.locator('[data-bmesh-row-id="0"] [data-bmesh-column-id="account"]').click();
  const focused = (index: number) =>
    expect(page.locator(`[data-bmesh-row-id="${index}"] :focus`)).toHaveCount(1);
  await page.keyboard.press("Control+End");
  await focused(MAX_ROWS - 1);
  await settled(MAX_ROWS - 100, MAX_ROWS - 1);
  await page.keyboard.press("ArrowUp");
  await focused(MAX_ROWS - 2);
  await page.keyboard.press("Control+Home");
  await focused(0);
});
