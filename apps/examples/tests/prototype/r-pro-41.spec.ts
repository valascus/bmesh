/**
 * T-PX-41: virtual scrolling (R-PRO-41), on the virtualization example (100k rows): the DOM does
 * not grow, about ten rows are drawn beyond each edge, and the chrome is left alone.
 */
import { expect, test, type Page } from "@playwright/test";

const body = (page: Page) => page.locator(".bmesh-viewport");
const row = (page: Page, id: string) => page.locator(`[data-bmesh-row-id="${id}"]`);

const measure = (page: Page) =>
  body(page).evaluate((el) => {
    const box = el.getBoundingClientRect();
    const rows = [...el.querySelectorAll<HTMLElement>("[data-bmesh-row-id]")].map((r) =>
      r.getBoundingClientRect(),
    );
    return {
      rows: rows.length,
      visible: rows.filter((r) => r.bottom > box.top + 1 && r.top < box.bottom - 1).length,
      above: rows.filter((r) => r.bottom <= box.top + 1).length,
      below: rows.filter((r) => r.top >= box.bottom - 1).length,
      nodes: document.querySelector('[data-bmesh-part="grid"]')!.querySelectorAll("*").length,
    };
  });

/** Scrolls to a row and waits for the idle fill: the row count stops changing. */
const scrollToRow = async (page: Page, index: number) => {
  await body(page).evaluate((el, i) => el.scrollTo(0, i * 32), index);
  await expect(row(page, String(index))).toBeAttached();
  await expect.poll(async () => (await measure(page)).below).toBeGreaterThanOrEqual(10);
  await expect
    .poll(async () => (await measure(page)).above)
    .toBeGreaterThanOrEqual(Math.min(index, 10));
  return measure(page);
};

test.beforeEach(async ({ page }) => {
  await page.goto("/?example=virtualization");
  await expect(row(page, "0")).toBeVisible();
});

test("T-PX-41 R-PRO-41: the DOM stays the same size, ten rows beyond each edge", async ({
  page,
}) => {
  const seen = [];
  for (const index of [200, 50_000, 99_000]) seen.push(await scrollToRow(page, index));
  for (const at of seen) {
    expect(at.above).toBeLessThanOrEqual(11);
    expect(at.below).toBeLessThanOrEqual(11);
    expect(at.rows).toBeLessThanOrEqual(at.visible + 22);
  }
  const nodes = seen.map((at) => at.nodes);
  expect(Math.max(...nodes) - Math.min(...nodes)).toBeLessThan(nodes[0]! * 0.05);
});

test("T-PX-41 R-PRO-41: scrolling does not touch the header", async ({ page }) => {
  // The mount fills the columns after the first paint; observe from then on.
  await expect(page.locator(".bmesh-header")).not.toHaveAttribute("data-bmesh-settling");
  await page.evaluate(() => {
    const w = window as unknown as { chrome: number };
    w.chrome = 0;
    const seen: string[] = [];
    (w as unknown as { seen: string[] }).seen = seen;
    new MutationObserver((records) => {
      w.chrome += records.length;
      seen.push(
        ...records.map((r) => `${r.type} ${r.attributeName} ${(r.target as Element).className}`),
      );
    }).observe(document.querySelector(".bmesh-header")!, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });
  });
  await scrollToRow(page, 50_000);
  await scrollToRow(page, 200);
  expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual([]);
});
