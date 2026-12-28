/** Review of "a grid in a shadow root works as in a page". Each test runs in the page as well, as the measure. */
import { expect, test, type Page } from "@playwright/test";
import type { ReviewPage } from "./fixtures/shadow-root-review";

type ReviewWindow = { reviewPage: ReviewPage };
test.use({ viewport: { width: 1000, height: 700 } });

const cell = (page: Page, row: string, column: string) =>
  page.locator(`[role="row"][data-bmesh-row-id="${row}"] [data-bmesh-column-id="${column}"]`);
const editor = (page: Page) => page.locator(".bmesh-edit-input");
const log = (page: Page) =>
  page.evaluate(() => (window as unknown as ReviewWindow).reviewPage.log.slice());
/** `row.column` of the focus, else its tag, else nothing. */
const at = (page: Page) =>
  page.evaluate(() => {
    const element = (window as unknown as ReviewWindow).reviewPage.root.activeElement;
    if (!element || element === document.body) return "nothing";
    const row = element.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id");
    const column = element.closest("[data-bmesh-column-id]")?.getAttribute("data-bmesh-column-id");
    return column ? `${row}.${column}` : (element.getAttribute("role") ?? element.tagName);
  });
const open = async (page: Page, root: string, query = "") => {
  await page.goto(
    `/tests/fixtures/shadow-root-review.html?${root === "page" ? "" : `root=${root}`}${query}`,
  );
  await expect(cell(page, "r3", "b")).toBeVisible();
};
const type = async (page: Page, row: string, column: string, value: string) => {
  await cell(page, row, column).dblclick();
  await expect(editor(page)).toBeFocused();
  await editor(page).fill(value);
};

for (const root of ["page", "open"]) {
  test.describe(root === "page" ? "in the page" : "in a shadow root", () => {
    test("a press on the room of the host beside the grid sends what is typed", async ({
      page,
    }) => {
      await open(page, root);
      await type(page, "r1", "a", "typed");
      const box = (await page.locator("#app").boundingBox())!;
      await page.mouse.click(box.x + 300, box.y + box.height - 40);
      await expect.poll(() => log(page)).toEqual(["r1 a typed"]);
    });

    test("the message of a cell goes with it when the host scrolls", async ({ page }) => {
      await open(page, root, "&scroll");
      await type(page, "r2", "a", "bad");
      await page.keyboard.press("Enter");
      await cell(page, "r2", "a").click();
      const tip = page.locator(".bmesh-edit-message[data-visible]").last();
      await expect(tip).toBeVisible();
      const gap = async () =>
        Math.round((await tip.boundingBox())!.y - (await cell(page, "r2", "a").boundingBox())!.y);
      const before = await gap();
      await page.locator("#app").evaluate((host) => host.scrollBy(0, 60));
      await page.waitForTimeout(150);
      expect(await gap()).toBe(before);
    });

    test("text that is selected beside the grid is what Ctrl+C copies", async ({ page }) => {
      await open(page, root);
      await cell(page, "r1", "a").click();
      await page.evaluate(() => {
        const text = (window as unknown as ReviewWindow).reviewPage.root.querySelector("#text")!;
        getSelection()!.setBaseAndExtent(text.firstChild!, 0, text.firstChild!, 10);
      });
      await page.keyboard.press("ControlOrMeta+c");
      await page.waitForTimeout(200); // nothing tells that nothing is copied
      expect(await log(page)).toEqual([]);
    });

    test("text selected with the mouse beside the grid is what Ctrl+C copies", async ({ page }) => {
      await open(page, root);
      await cell(page, "r1", "a").click();
      const box = (await page.locator("#text").boundingBox())!;
      await page.mouse.move(box.x + 1, box.y + 8);
      await page.mouse.down();
      await page.mouse.move(box.x + 60, box.y + 8, { steps: 4 });
      await page.mouse.up();
      await page.keyboard.press("ControlOrMeta+c");
      await page.waitForTimeout(200);
      expect(await log(page)).toEqual([]);
    });

    test("a click on a cell after that is about the cell again", async ({ page }) => {
      await open(page, root);
      const box = (await page.locator("#text").boundingBox())!;
      await page.mouse.move(box.x + 1, box.y + 8);
      await page.mouse.down();
      await page.mouse.move(box.x + 60, box.y + 8, { steps: 4 });
      await page.mouse.up();
      await cell(page, "r1", "a").click();
      await page.keyboard.press("ControlOrMeta+c");
      await expect.poll(() => log(page)).toEqual(["copied 1"]);
    });

    test("cut text has a tooltip, and Escape takes it away and keeps the range", async ({
      page,
    }) => {
      await open(page, root);
      await cell(page, "r1", "c").click();
      await page.mouse.move(5, 690);
      await cell(page, "r2", "c").hover();
      const tooltip = page.locator('[data-bmesh-part="truncation-tooltip"]');
      await expect(tooltip).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(tooltip).toHaveCount(0);
      expect(await at(page)).toBe("r1.c");
    });

    for (const [what, row, top] of [
      ["is drawn", "r0", 0],
      ["is not drawn", "r0", 2500],
      ["is not of the grid", "other", 0],
    ] as const)
      test(`the menu of an ActionsCell beside the grid gives the focus back to its button, the row ${what}`, async ({
        page,
      }) => {
        await open(page, root, `&card=${row}`);
        if (top) {
          await page.locator(".bmesh-viewport").evaluate((list, to) => list.scrollTo(0, to), top);
          await expect(cell(page, "r0", "a")).toHaveCount(0);
        }
        const button = page.locator("#card .bmesh-actions-kebab");
        await button.click();
        await page.getByRole("menuitem", { name: "Drop" }).click();
        await expect.poll(() => log(page)).toEqual(["asked at the button", `drop ${row}`]);
        await expect(button).toBeFocused();
      });
  });
}

test("a grid that was drawn in the page and then moved into a shadow root", async ({ page }) => {
  await open(page, "open", "&moved");
  await page.waitForFunction(
    () =>
      !!(window as unknown as ReviewWindow).reviewPage.root.querySelector(
        '[data-bmesh-row-id="r3"] [data-bmesh-column-id="b"]',
      ),
  );
  await cell(page, "r1", "a").click();
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => at(page)).toBe("r2.a");
  await type(page, "r2", "a", "typed");
  await cell(page, "r4", "b").click();
  await expect.poll(() => log(page)).toEqual(["r2 a typed"]);
});

for (const how of ["page", "open", "open&moved"])
  test(`the message of a cell goes with it when the list scrolls, ${how}`, async ({ page }) => {
    await open(page, how);
    await page.waitForFunction(
      () =>
        !!(window as unknown as ReviewWindow).reviewPage.root.querySelector(
          '[data-bmesh-row-id="r3"]',
        ),
    );
    await type(page, "r5", "a", "bad");
    await page.keyboard.press("Enter");
    await cell(page, "r5", "a").click();
    const tip = page.locator(".bmesh-edit-message[data-visible]").last();
    await expect(tip).toBeVisible();
    const gap = async () =>
      Math.round((await tip.boundingBox())!.y - (await cell(page, "r5", "a").boundingBox())!.y);
    const before = await gap();
    await page.locator(".bmesh-viewport").evaluate((list) => list.scrollBy(0, 20));
    await page.waitForTimeout(150);
    expect(await gap()).toBe(before);
  });

for (const how of ["open", "open&moved"])
  test(`an editor stays open when its window gets the focus back, ${how}`, async ({ page }) => {
    await open(page, how);
    await page.waitForFunction(
      () =>
        !!(window as unknown as ReviewWindow).reviewPage.root.querySelector(
          '[data-bmesh-row-id="r3"]',
        ),
    );
    await type(page, "r1", "a", "typed");
    // What a browser sends then: from nothing, so it leaves the root and seems to come from the host.
    await editor(page).evaluate((input) =>
      input.dispatchEvent(new FocusEvent("focusin", { bubbles: true, composed: true })),
    );
    await page.waitForTimeout(200); // nothing tells that nothing closes
    await expect(editor(page)).toHaveCount(1);
  });

test("a React root outside with a portal into the shadow root", async ({ page }) => {
  await open(page, "open", "&portal");
  await cell(page, "r1", "a").click();
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => at(page)).toBe("r2.a");
  await type(page, "r2", "a", "typed");
  await cell(page, "r4", "b").click();
  await expect.poll(() => log(page)).toEqual(["r2 a typed"]);
  await page.keyboard.press("ControlOrMeta+c");
  await expect.poll(() => log(page)).toEqual(["r2 a typed", "copied 1"]);
});

test.describe("a finger", () => {
  test.use({ hasTouch: true });
  for (const root of ["page", "open"])
    test(`a tap focuses the cell, ${root}`, async ({ page }) => {
      await open(page, root);
      await cell(page, "r2", "b").tap();
      await expect.poll(() => at(page)).toBe("r2.b");
    });
});
