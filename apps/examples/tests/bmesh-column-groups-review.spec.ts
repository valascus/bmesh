/** Review of column groups (ADR-0029): each test shows a fault that the suite beside it does not see. */
import { expect, test, type Page } from "@playwright/test";
import type { GroupsPage } from "./fixtures/column-groups-review";

type ReviewWindow = { review: GroupsPage; allGroups: Parameters<GroupsPage["setGroups"]>[0] };

test.use({ viewport: { width: 1000, height: 600 } });

const open = async (page: Page, query = "") => {
  await page.goto(`/tests/fixtures/column-groups-review.html${query}`);
  await expect(page.locator('[data-bmesh-row-id="r0"]')).toBeVisible();
};
const header = (page: Page, id: string) =>
  page.locator(`[role="columnheader"][data-bmesh-column-id="${id}"]`);
const cell = (page: Page, row: string, id: string) =>
  page.locator(`[data-bmesh-row-id="${row}"] [data-bmesh-column-id="${id}"]`);
const bringGroups = (page: Page) =>
  page.evaluate(() => {
    const { review, allGroups } = window as unknown as ReviewWindow;
    review.setGroups(allGroups);
  });

// 1: `isInView` of editing/src/react/cell-surface.ts takes the first column header for the whole header.
for (const [name, query] of [
  ["without groups", "&groups=off"],
  ["with groups", ""],
] as const) {
  test(`${name}: an editor that is behind the sticky header is not sent by a click elsewhere`, async ({
    page,
  }) => {
    await open(page, `?auto${query}`);
    await cell(page, "r5", "c2").dblclick();
    await page.locator(".bmesh-edit-input").fill("typed");
    // The page scrolls until the cell ends 3 px above the end of the header.
    const box = (selector: string) =>
      page.locator(selector).evaluate((element) => element.getBoundingClientRect().toJSON());
    const cellBox = '[data-bmesh-row-id="r5"] [data-bmesh-column-id="c2"]';
    const by = (await box(cellBox)).bottom - (await box(".bmesh-header")).height + 3;
    await page.evaluate((y) => window.scrollBy(0, y), by);
    await expect(async () => {
      expect((await box(cellBox)).bottom).toBeLessThan((await box(".bmesh-header")).bottom);
    }).toPass();
    await cell(page, "r12", "c4").click();
    await page.waitForTimeout(300); // nothing tells that nothing is sent
    expect(await page.evaluate(() => (window as unknown as ReviewWindow).review.sent)).toEqual([]);
  });
}

// 2: `[dir="rtl"]` in the styles of a shadow root matches nothing outside of it; `:dir(rtl)` did.
for (const [name, query] of [
  ["without groups", "&groups=off"],
  ["with groups", ""],
] as const) {
  test(`${name}: in a shadow root the header follows the \`dir\` of the page`, async ({ page }) => {
    await open(page, `?shadow${query}`);
    await page.evaluate(() => (document.documentElement.dir = "rtl"));
    await page.locator(".bmesh-viewport").evaluate((element) => void (element.scrollLeft = -200));
    await expect
      .poll(async () => {
        const [head, body] = [header(page, "c4"), cell(page, "r0", "c4")];
        return Math.abs((await head.boundingBox())!.x - (await body.boundingBox())!.x);
      })
      .toBeLessThan(1.5);
  });
}

// 3: a move that waits for its column is not dropped when ArrowUp goes on to the group.
test("End and ArrowUp before the last column is drawn: the focus stays on its group", async ({
  page,
}) => {
  await open(page, "?columns=200");
  await expect(header(page, "c199")).toHaveCount(0);
  await header(page, "c1").focus();
  // Both keys in one task, as a page that is busy gets them.
  await page.evaluate(() => {
    for (const key of ["End", "ArrowUp"]) {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      );
    }
  });
  await expect(header(page, "c199")).toHaveCount(1);
  await page.waitForTimeout(300); // the move that waited has settled
  await expect(header(page, "bmesh:group:g66:0")).toBeFocused();
});

// 4: the row of the header moves into a box when the option comes, so React makes all of it anew.
test("groups that arrive leave an open column menu open", async ({ page }) => {
  await open(page, "?groups=off");
  await header(page, "c4").locator(".bmesh-header-cell-controls button").first().click();
  await expect(page.getByRole("menu")).toHaveCount(1);
  await bringGroups(page);
  await expect(page.locator(".bmesh-header-group").first()).toBeVisible();
  await page.waitForTimeout(300);
  await expect(page.getByRole("menu")).toHaveCount(1);
});

test("groups that arrive during a resize leave no line over the rows", async ({ page }) => {
  await open(page, "?groups=off");
  const handle = (await header(page, "c5").locator("[data-bmesh-resize-handle]").boundingBox())!;
  await page.mouse.move(handle.x + 2, handle.y + 10);
  await page.mouse.down();
  await page.mouse.move(handle.x + 40, handle.y + 10, { steps: 4 });
  await bringGroups(page);
  await page.mouse.up();
  await expect
    .poll(() =>
      page
        .locator(".bmesh-root")
        .evaluate((root) => root.style.getPropertyValue("--bmesh-resize-x")),
    )
    .toBe("");
});
