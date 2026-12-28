/** T-VZ-18 in the browser, review of W07: what is on screen keeps its place in a grouped list (INV-24). */
import { expect, test, type Page } from "@playwright/test";
import type { GroupedAnchorPage } from "./fixtures/grouped-anchor";

const groupId = (t: number): string => `group:team:string:"t${t}"`;
const anchorOf = "window.anchor";
const open = async (page: Page, sizes: string): Promise<void> => {
  await page.goto(`/tests/fixtures/grouped-anchor.html?sizes=${sizes}`);
  await expect(page.locator('[data-bmesh-row-id^="group:"]').first()).toBeVisible();
  await page.evaluate(`${anchorOf}.api.expandAllGroups()`);
  await page.waitForTimeout(300);
};
const scrollTo = async (page: Page, top: number): Promise<void> => {
  await page.locator(".bmesh-viewport").evaluate((element, y) => (element.scrollTop = y), top);
  await page.waitForTimeout(400);
};
const placeOf = (page: Page, id: string) =>
  page.evaluate(
    (rowId) => (window as unknown as { anchor: GroupedAnchorPage }).anchor.placeOf(rowId),
    id,
  );
const move = async (page: Page, from: string, count: number, to: string): Promise<void> => {
  await page.evaluate(
    ([a, n, b]) => (window as unknown as { anchor: GroupedAnchorPage }).anchor.move(a, n, b),
    [from, count, to] as const,
  );
  await page.waitForTimeout(500);
};

test("T-VZ-18 review: a block of rows under the first one goes to the top of the group: the first row stays", async ({
  page,
}) => {
  await open(page, "100,100,100");
  await scrollTo(page, 60 * 32);
  const before = await placeOf(page, "t0-59");
  expect(before).toBeDefined();
  await move(page, "t0-60", 15, "t0-0");
  expect(await placeOf(page, "t0-59")).toBeCloseTo(before!, 0);
});

test("T-VZ-18 review: the last row of a long group goes into the next one: the view does not follow it", async ({
  page,
}) => {
  await open(page, "40,40,40");
  await scrollTo(page, 40 * 32);
  const before = await placeOf(page, groupId(1));
  expect(before).toBeDefined();
  await move(page, "t0-39", 1, "t1-25");
  expect(await placeOf(page, groupId(1))).toBeCloseTo(before!, 0);
});

for (const how of ["mouse", "keyboard"] as const) {
  test(`T-VZ-18 review: the group at the top edge closes and opens by ${how}, with a detail row open`, async ({
    page,
  }) => {
    await open(page, "100,100,100");
    await page.evaluate(`${anchorOf}.api.setDetailExpansion(["t0-98", "t1-2"])`);
    await scrollTo(page, 95 * 32);
    const header = page.locator(`[data-bmesh-row-id='${groupId(1)}']`).first();
    // The header of the second group is the first row that is whole on screen.
    const by = (await placeOf(page, groupId(1)))! - (await placeOf(page, "t0-99"))! + 5 * 32;
    await scrollTo(page, 95 * 32 + by);
    const before = await placeOf(page, groupId(1));
    expect(before).toBeDefined();
    await header.click();
    await page.waitForTimeout(400);
    if (how === "keyboard") {
      const wasOpen = await header.getAttribute("aria-expanded");
      await page.keyboard.press(wasOpen === "true" ? "ArrowLeft" : "ArrowRight");
      await page.waitForTimeout(400);
      expect(await header.getAttribute("aria-expanded")).not.toBe(wasOpen);
      expect(await placeOf(page, groupId(1))).toBeCloseTo(before!, 0);
      await page.keyboard.press(wasOpen === "true" ? "ArrowRight" : "ArrowLeft");
    } else {
      expect(await placeOf(page, groupId(1))).toBeCloseTo(before!, 0);
      await header.click();
    }
    await page.waitForTimeout(400);
    expect(await placeOf(page, groupId(1))).toBeCloseTo(before!, 0);
  });
}

// 312,500 rows of 32 px are the limit.
for (const [what, sizes] of [
  ["crosses the limit", "200000,5,150000"],
  ["is over it before and after", "330000,5,150000"],
  ["stays just below it", "200000,5,112000"],
] as const) {
  test(`T-VZ-18 review: a group below the screen closes and opens, and the list ${what}`, async ({
    page,
  }) => {
    test.slow();
    await open(page, sizes);
    await scrollTo(page, 3_000_000);
    const id = await page.evaluate(() => {
      const { api, placeOf: at } = (window as unknown as { anchor: GroupedAnchorPage }).anchor;
      return api.getSnapshot().rowIdByIndex.find((each) => (at(each) ?? -1) > 60)!;
    });
    const before = await placeOf(page, id);
    for (let i = 0; i < 2; i += 1) {
      await page.evaluate(`${anchorOf}.api.toggleGroup('${groupId(2)}')`);
      await page.waitForTimeout(500);
      expect(Math.abs(((await placeOf(page, id)) ?? NaN) - before!)).toBeLessThanOrEqual(1);
    }
    // And a turn of the wheel is one turn.
    const box = (await page.locator(".bmesh-viewport").boundingBox())!;
    await page.mouse.move(box.x + 100, box.y + 200);
    await page.mouse.wheel(0, 64);
    await page.waitForTimeout(500);
    expect(Math.abs((await placeOf(page, id))! - before! + 64)).toBeLessThanOrEqual(1);
  });
}

test("T-VZ-18 review: after a live change an open detail has all of its height, and the next row is below it", async ({
  page,
}) => {
  await open(page, "100,100,100");
  await page.evaluate(`${anchorOf}.api.setDetailExpansion(["t0-2", "t0-5"])`);
  const room = async (): Promise<number> =>
    (await placeOf(page, "t0-3"))! - (await placeOf(page, "detail:t0-2"))!;
  await expect.poll(room).toBe(150);
  await move(page, "t2-9", 1, "t2-3");
  expect(await room()).toBe(150);
});
