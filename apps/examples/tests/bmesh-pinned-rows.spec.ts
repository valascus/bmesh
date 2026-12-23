/**
 * Pinned panes lie over the strips of all rows (`.bmesh-row-positioner` in styles.css; why:
 * docs/benchmarks/pinned-columns.md). On `perf-finance-split-grouped`: panes at both ends, group rows, and rows of
 * 28 px in a theme whose row boxes are at least 32 px high.
 */
import { expect, test, type Page } from "@playwright/test";

const GRID = ".bmesh";
const DATA = ".bmesh-row-positioner:has(.bmesh-row-main)";

/** Opens groups of the first grid until data rows show, and scrolls to where a group row follows them. */
const openGroups = async (page: Page): Promise<void> => {
  await page.goto("/?example=perf-finance-split-grouped");
  // The fixture's grids are as wide as their columns: make them scroll.
  await page.addStyleTag({ content: "[data-perf-grid] > * { inline-size: 420px }" });
  const grid = page.locator(GRID).first();
  for (let level = 1; level <= 3; level += 1) {
    await grid.locator(`.bmesh-group-row[aria-level="${level}"] button`).first().click();
    await expect(
      level === 3
        ? grid.locator(DATA).first()
        : grid.locator(`.bmesh-group-row[aria-level="${level + 1}"]`).first(),
    ).toBeVisible();
  }
  const isThere = () =>
    grid.evaluate((element, dataRow) => {
      const viewport = element.querySelector(".bmesh-viewport")!;
      const { top } = viewport.getBoundingClientRect();
      const tops = (kind: string) =>
        [...viewport.querySelectorAll(kind)].map((row) => row.getBoundingClientRect().top - top);
      const data = tops(dataRow);
      const isBelowData = tops(".bmesh-row-positioner:not(:has(.bmesh-row-main))").some(
        (y) => y > 60 && y < 400 && data.some((of) => Math.abs(of + 28 - y) < 1),
      );
      if (!isBelowData) viewport.scrollTop += 250;
      return isBelowData;
    }, DATA);
  await expect.poll(isThere, { intervals: [50], timeout: 15_000 }).toBe(true);
};

for (const dir of ["ltr", "rtl"] as const) {
  test(`a pinned pane stays in its row, at its edge, over the cells that scroll (${dir})`, async ({
    page,
  }) => {
    await openGroups(page);
    await page.getByLabel("Direction").selectOption(dir);
    await expect(page.locator(".bmesh-viewport").first()).toHaveCSS("direction", dir);
    const wrong = await page
      .locator(GRID)
      .first()
      .evaluate(async (grid, rtl) => {
        const viewport = grid.querySelector<HTMLElement>(".bmesh-viewport")!;
        const out: string[] = [];
        for (const left of [0, 150, 10_000]) {
          viewport.scrollLeft = rtl ? -left : left;
          for (let i = 0; i < 3; i += 1) await new Promise(requestAnimationFrame);
          const view = viewport.getBoundingClientRect();
          const rows = [
            ...viewport.querySelectorAll<HTMLElement>(".bmesh-row-positioner:has(.bmesh-row-main)"),
          ];
          if (rows.length === 0) out.push("no data rows");
          for (const row of rows) {
            const place = row.getBoundingClientRect();
            const bottom = Math.min(view.bottom, window.innerHeight);
            if (place.top < view.top || place.bottom + 2 > bottom) continue;
            const panes = row.querySelectorAll<HTMLElement>(".bmesh-pane");
            panes.forEach((pane, i) => {
              const box = pane.getBoundingClientRect();
              const at = `${row.textContent.slice(0, 12)} pane ${i} at ${left}`;
              if (box.height !== place.height) out.push(`${at}: ${box.height} px high`);
              const isLeft = (i === 0) !== rtl;
              const inner = view.left + viewport.clientLeft;
              const edge = isLeft ? box.left - inner : inner + viewport.clientWidth - box.right;
              if (Math.abs(edge) > 1) out.push(`${at}: ${edge} px from its edge`);
              const x = box.left + box.width / 2;
              const hit = document.elementFromPoint(x, place.top + place.height / 2);
              if (!pane.contains(hit)) out.push(`${at}: under ${hit?.className}`);
              // Just below it is the next row, and not the rest of this pane.
              if (pane.contains(document.elementFromPoint(x, place.bottom + 1))) {
                out.push(`${at}: over the next row`);
              }
            });
          }
        }
        return out;
      }, dir === "rtl");
    expect(wrong).toEqual([]);
  });
}

test("a data row makes no stacking context, and the last one does not make the grid scroll further", async ({
  page,
}) => {
  await openGroups(page);
  const [styles, tooFar] = await page
    .locator(GRID)
    .first()
    .evaluate((grid) => {
      const { transform, contain, zIndex } = getComputedStyle(
        grid.querySelector(".bmesh-row-positioner:has(.bmesh-row-main)")!,
      );
      const viewport = grid.querySelector(".bmesh-viewport")!;
      const spacer = grid.querySelector<HTMLElement>(".bmesh-viewport-spacer")!;
      return [{ transform, contain, zIndex }, viewport.scrollHeight - spacer.offsetHeight] as const;
    });
  expect(styles).toEqual({ transform: "none", contain: "none", zIndex: "auto" });
  expect(tooFar).toBeLessThanOrEqual(0);
});

test("T-RN-22 a pinned pane leaves the line at the bottom of its row free", async ({ page }) => {
  await page.goto("/?example=close-summary");
  await expect(page.locator("[data-bmesh-row-id]").first()).toBeVisible();
  const rows = await page.locator(".bmesh-row").evaluateAll((all) =>
    all.map((row) => {
      const line = parseFloat(getComputedStyle(row).borderBottomWidth);
      const pane = row.querySelector(".bmesh-pane-start")!.getBoundingClientRect();
      const { top, bottom } = row.getBoundingClientRect();
      return { line, above: pane.top - top, below: bottom - pane.bottom };
    }),
  );
  expect(rows.length).toBeGreaterThan(10);
  for (const row of rows) expect(row).toEqual({ line: 1, above: 0, below: 1 });
});

test("T-CP-43 panes stick only while the columns do not fit, and are never late", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 900 });
  await page.goto("/?example=items-workbench");
  await expect(page.locator(".bmesh-row [data-bmesh-column-id]").first()).toBeVisible();
  const pane = page.locator(".bmesh-viewport .bmesh-row > .bmesh-pane-end").first();
  const isAsked = await page.evaluate(() => CSS.supports("container-type", "scroll-state"));
  const free = isAsked ? "relative" : "sticky";
  await expect(pane).toHaveCSS("position", free);

  // What a frame painted is what the next one finds before anything changes: read there, in each frame.
  const late = await page.evaluate(async () => {
    const root = document.querySelector<HTMLElement>(".iw-page")!;
    const viewport = root.querySelector<HTMLElement>(".bmesh-viewport")!;
    const { standard } = (
      window as unknown as {
        itemsWorkbench: {
          apis: { standard: { setColumnWidth(id: string, width: number): unknown } };
        };
      }
    ).itemsWorkbench.apis;
    const frame = () => new Promise(requestAnimationFrame);
    const out: string[] = [];
    let scrollable = 0;
    const act = async (name: string, change: () => void): Promise<void> => {
      await frame();
      change();
      for (let i = 1; i <= 12; i += 1) {
        await frame();
        const view = viewport.getBoundingClientRect();
        const right = view.left + viewport.clientLeft + viewport.clientWidth;
        if (viewport.scrollWidth > viewport.clientWidth) scrollable += 1;
        const [start, end] = [".bmesh-pane-start", ".bmesh-pane-end"].map((side) =>
          viewport.querySelector(`.bmesh-row > ${side}`)!.getBoundingClientRect(),
        );
        const off = Math.max(
          Math.abs(start!.left - view.left - viewport.clientLeft),
          // While the columns fit, the last pane ends where the row does.
          Math.max(0, end!.right - right),
        );
        if (off > 1) out.push(`${name}, frame ${i}: ${off} px`);
      }
    };
    await act("a smaller page", () => (root.style.inlineSize = "1200px"));
    await act("a scroll", () => (viewport.scrollLeft = 200));
    await act("a larger page", () => (root.style.inlineSize = ""));
    await act("a wider column", () => void standard.setColumnWidth("description", 900));
    await act("a scroll", () => (viewport.scrollLeft = 200));
    await act("a narrower column", () => void standard.setColumnWidth("description", 200));
    return { out, scrollable };
  });
  expect(late.out).toEqual([]);
  expect(late.scrollable, "frames that could scroll sideways").toBeGreaterThan(30);
  await expect(pane).toHaveCSS("position", free);
  await page.setViewportSize({ width: 1200, height: 900 });
  await expect(pane).toHaveCSS("position", "sticky");
});
