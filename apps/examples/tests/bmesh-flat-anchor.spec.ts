/** T-VZ-12 in the browser: what is on screen keeps its place while rows come in above it (INV-24). */
import { expect, test, type Page } from "@playwright/test";
import type { AnchorPage } from "./fixtures/flat-anchor";

declare global {
  interface Window {
    anchor: AnchorPage;
  }
}

const open = async (page: Page, query = ""): Promise<void> => {
  await page.goto(`/tests/fixtures/flat-anchor.html${query}`);
  await expect(page.locator('[data-bmesh-row-id="r0"]').first()).toBeVisible();
};
/** Scrolls to `top` (from the end when negative) and waits until the rows there are drawn. */
const scrollTo = async (page: Page, top: number): Promise<void> => {
  await page.locator(".bmesh-viewport").evaluate((element, y) => {
    element.scrollTop = y < 0 ? element.scrollHeight : y;
  }, top);
  await page.waitForTimeout(400);
};
const insert = async (page: Page, count: number, times = 1): Promise<void> => {
  for (let i = 0; i < times; i += 1) {
    await page.evaluate(async (n) => {
      window.anchor.insert(n);
      for (let each = 0; each < 3; each += 1) await new Promise(requestAnimationFrame);
    }, count);
  }
  await page.waitForTimeout(300);
};
const placeOf = (page: Page, id: string) =>
  page.evaluate((rowId) => window.anchor.placeOf(rowId), id);
/** What the grid takes for the scroll position, less what the element has. */
const apart = (page: Page): Promise<number> =>
  page
    .locator(".bmesh-viewport")
    .evaluate((element) => window.anchor.api.getScroll().top - element.scrollTop);

test("T-VZ-12 rows come in above while the end of the list is on screen", async ({ page }) => {
  await open(page);
  await scrollTo(page, -1);
  const before = await placeOf(page, "r299");
  expect(before).toBeDefined();
  await insert(page, 1);
  expect.soft(await apart(page)).toBeCloseTo(0, 0);
  expect.soft(await placeOf(page, "r299")).toBeCloseTo(before!, 0);
  await insert(page, 5);
  expect.soft(await apart(page)).toBeCloseTo(0, 0);
  expect(await placeOf(page, "r299")).toBeCloseTo(before!, 0);
});

test("T-VZ-12 many rows come in above while the end of the list is on screen: it does not go blank", async ({
  page,
}) => {
  await open(page);
  await scrollTo(page, -1);
  await insert(page, 40);
  const isDrawn = await page.locator(".bmesh-viewport").evaluate((element) => {
    const box = element.getBoundingClientRect();
    return [0.25, 0.5, 0.75].map((part) => {
      const at = document.elementFromPoint(box.left + 50, box.top + box.height * part);
      return at?.closest("[data-bmesh-row-id]") != null;
    });
  });
  expect(isDrawn).toEqual([true, true, true]);
});

test("T-VZ-12 rows come in above in the middle of the list", async ({ page }) => {
  await open(page);
  await scrollTo(page, 3_210);
  const before = await placeOf(page, "r105");
  await insert(page, 1);
  expect.soft(await placeOf(page, "r105")).toBeCloseTo(before!, 0);
  await insert(page, 10);
  expect(await placeOf(page, "r105")).toBeCloseTo(before!, 0);
});

for (const zoom of [1.1, 1.25, 1.5, 0.9]) {
  test(`T-VZ-12 200 corrections at a zoom of ${zoom} do not add up`, async ({ browser }) => {
    const context = await browser.newContext({ deviceScaleFactor: zoom });
    const page = await context.newPage();
    await open(page);
    await scrollTo(page, 3_210);
    const before = await placeOf(page, "r105");
    await insert(page, 1, 200);
    expect.soft(await apart(page)).toBeCloseTo(0, 0);
    expect(Math.abs((await placeOf(page, "r105"))! - before!)).toBeLessThanOrEqual(1);
    await context.close();
  });
}

test("T-VZ-12 right to left, scrolled sideways: only the height changes", async ({ page }) => {
  await open(page, "?dir=rtl");
  await scrollTo(page, 3_210);
  const viewport = page.locator(".bmesh-viewport");
  await viewport.evaluate((element) => (element.scrollLeft = -150));
  await page.waitForTimeout(200);
  const before = await placeOf(page, "r105");
  await insert(page, 1, 20);
  expect(await viewport.evaluate((element) => element.scrollLeft)).toBe(-150);
  expect(await placeOf(page, "r105")).toBeCloseTo(before!, 0);
});

test("T-VZ-12 a list that is too long for the browser", async ({ page }) => {
  // 60 inserts into 400,000 rows take 20 to 27 s in Firefox: near the limit of 30 s, which is for a page that hangs.
  test.slow();
  await open(page, "?rows=400000");
  await scrollTo(page, 6_000_000);
  const id = await page.evaluate(() => {
    const ids = window.anchor.api.getSnapshot().rowIdByIndex;
    return ids.find((each) => (window.anchor.placeOf(each) ?? -1) > 60)!;
  });
  const before = await placeOf(page, id);
  await insert(page, 1, 60);
  expect(Math.abs((await placeOf(page, id))! - before!)).toBeLessThanOrEqual(1);
});

test("T-VZ-12 the wheel turns while rows come in above: every turn counts, once", async ({
  page,
}) => {
  await open(page);
  await scrollTo(page, 3_200);
  const before = (await placeOf(page, "r104"))!;
  const box = (await page.locator(".bmesh-viewport").boundingBox())!;
  await page.mouse.move(box.x + 100, box.y + 100);
  for (let i = 0; i < 40; i += 1) {
    await page.mouse.wheel(0, i < 20 ? 40 : -40);
    if (i % 2 === 0) await page.evaluate(() => window.anchor.insert(1));
    await page.waitForTimeout(16);
  }
  await page.waitForTimeout(500);
  expect(await placeOf(page, "r104")).toBeCloseTo(before, 0);
});
