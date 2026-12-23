import { expect, test, type Page } from "@playwright/test";

// The checkbox column by hand, in real browsers.
// `replace`: the example with the default click policy of the grid (it sets "open" itself).
const open = async (page: Page, replace = false): Promise<void> => {
  if (replace) {
    await page.route("**/examples/selection-column.tsx*", async (route) => {
      const answer = await route.fetch();
      const body = (await answer.text()).replace('rowClick: "open"', 'rowClick: "replace"');
      await route.fulfill({ response: answer, body });
    });
  }
  await page.goto("/?example=selection-column");
  await cell(page, "0").locator("input").waitFor({ state: "attached" });
};
const cell = (page: Page, id: string) =>
  page.locator(`[data-bmesh-row-id="${id}"] [data-bmesh-column-type="selection"]`);
const box = (page: Page, id: string) => cell(page, id).locator("input");
const header = (page: Page) =>
  page.locator('[role="columnheader"][data-bmesh-column-type="selection"]');
const selected = (page: Page) => page.getByTestId("selected");
const outOfStep = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".bmesh-viewport .bmesh-row[data-bmesh-row-id]")]
      .filter((row) => {
        const input = row.querySelector<HTMLInputElement>("input.bmesh-checkbox");
        return !input || input.checked !== (row.getAttribute("aria-selected") === "true");
      })
      .map((row) => row.dataset.bmeshRowId),
  );

test("T-SL-88 in Firefox too: a press on a box that slips into the next cell keeps the other ticks", async ({
  page,
}) => {
  await open(page, true);
  for (const id of ["5", "6", "7"]) await cell(page, id).click();
  await expect(selected(page)).toHaveText("3 selected");
  const place = (await cell(page, "9").boundingBox())!;
  await page.mouse.move(place.x + 30, place.y + 10);
  await page.mouse.down();
  await page.mouse.move(place.x + 50, place.y + 11, { steps: 4 });
  await page.mouse.up();
  await expect(box(page, "5")).toBeChecked();
  await expect(box(page, "6")).toBeChecked();
});

test("T-SL-88 in Firefox too: a click on the box itself, as a screen reader does it", async ({
  page,
}) => {
  await open(page);
  // A click of the browser, not of a script: only that one puts the box back after the listeners.
  await page.addStyleTag({ content: ".bmesh-checkbox { pointer-events: auto !important }" });
  const press = (target: ReturnType<typeof box>, shiftKey = false) =>
    target.click(shiftKey ? { modifiers: ["Shift"] } : {});
  await press(box(page, "5"));
  await expect(selected(page)).toHaveText("1 selected");
  await expect(box(page, "5")).toBeChecked();
  await press(box(page, "7"), true);
  await expect(selected(page)).toHaveText("3 selected");
  await expect(box(page, "7")).toBeChecked();
  await press(box(page, "7"));
  await expect(selected(page)).toHaveText("2 selected");
  await expect(box(page, "7")).not.toBeChecked();
  const all = header(page).locator("input");
  await press(all);
  await expect(selected(page)).toHaveText("100000 selected");
  await expect(all).toBeChecked();
  expect(await all.evaluate((input: HTMLInputElement) => input.indeterminate)).toBe(false);
  await press(box(page, "5"));
  await expect(box(page, "5")).not.toBeChecked();
  await expect
    .poll(() => all.evaluate((input: HTMLInputElement) => input.indeterminate))
    .toBe(true);
});

test("T-SL-88 in Firefox too: a drag down over boxes ticks nothing", async ({ page }) => {
  await open(page, true);
  await cell(page, "5").click();
  const from = (await cell(page, "7").boundingBox())!;
  const to = (await cell(page, "9").boundingBox())!;
  await page.mouse.move(from.x + 20, from.y + 10);
  await page.mouse.down();
  await page.mouse.move(to.x + 20, to.y + 10, { steps: 4 });
  await page.mouse.up();
  await expect(selected(page)).toHaveText("1 selected");
});

test("T-SL-88 in Firefox too: a double click on a box is two ticks", async ({ page }) => {
  await open(page, true);
  await cell(page, "5").click();
  await cell(page, "6").dblclick();
  await expect(selected(page)).toHaveText("1 selected");
  await expect(page.locator(".bmesh-row-open")).toHaveCount(0);
});

test("T-SL-88 in Firefox too: keys faster than the grid draws, up and down", async ({ page }) => {
  await open(page);
  await cell(page, "0").click();
  await page.keyboard.press("Space");
  // Far jumps with a tick after each: the tick is for the row the keys went to.
  const jump = async (keys: string[]) => {
    for (const key of keys) void page.keyboard.press(key);
    await page.keyboard.press("Shift");
  };
  await jump(["PageDown", "PageDown", "PageDown", "Space", "ArrowDown", "Space"]);
  await expect(selected(page)).toHaveText("2 selected");
  const ticked = await page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>(
        '.bmesh-row[data-bmesh-row-id][aria-selected="true"]',
      ),
    ].map((row) => Number(row.dataset.bmeshRowId)),
  );
  expect(ticked).toHaveLength(2);
  expect(ticked[1]! - ticked[0]!).toBe(1);
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Space");
  await expect(selected(page)).toHaveText("3 selected");
  await expect(box(page, "99999")).toBeChecked();
  expect(await outOfStep(page)).toEqual([]);
});

test("T-SL-88 in Firefox too: fast scrolling with a select-all and exceptions, boxes in step", async ({
  page,
}) => {
  await open(page);
  await header(page).click();
  for (const id of ["1", "4"]) await cell(page, id).click();
  for (const top of [90_000, 300, 1_500_000, 0, 700_000, 60, 0]) {
    await page.locator(".bmesh-viewport").evaluate((el, y) => el.scrollTo({ top: y }), top);
    await page.waitForTimeout(40);
  }
  await expect(box(page, "4")).not.toBeChecked();
  await expect(box(page, "5")).toBeChecked();
  await expect.poll(() => outOfStep(page)).toEqual([]);
});

test("T-SL-88 in Firefox too: right to left, a click and a range", async ({ page }) => {
  await open(page);
  await page.getByLabel("Direction").selectOption("rtl");
  await cell(page, "8").click();
  await cell(page, "5").click({ modifiers: ["Shift"] });
  await expect(selected(page)).toHaveText("4 selected");
  await page.keyboard.press("ArrowLeft");
  expect(
    await page.evaluate(() => document.activeElement!.getAttribute("data-bmesh-column-id")),
  ).not.toBe("bmesh:selection");
});

test("T-SL-88 in Firefox too: a range over a locked row says that it takes it", async ({
  page,
}) => {
  await open(page);
  await cell(page, "2").click();
  await cell(page, "5").click({ modifiers: ["Shift"] });
  await expect(selected(page)).toHaveText("4 selected");
  await expect(box(page, "3")).toBeDisabled();
  await expect(box(page, "3")).toBeChecked();
});

test("T-SL-88 what is announced for a tick, a select-all and an exception", async ({ page }) => {
  await open(page);
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    const said: string[] = ((globalThis as never as { said: string[] }).said = []);
    for (const region of document.querySelectorAll('[role="status"],[aria-live]'))
      new MutationObserver(() => region.textContent && said.push(region.textContent)).observe(
        region,
        { childList: true, characterData: true, subtree: true },
      );
  });
  await cell(page, "2").click();
  await page.waitForTimeout(500);
  await header(page).click();
  await page.waitForTimeout(500);
  await cell(page, "4").click();
  await page.waitForTimeout(500);
  const said = await page.evaluate(() => (globalThis as never as { said: string[] }).said);
  expect(said).toHaveLength(3);
});

test.describe("touch", () => {
  test.use({ hasTouch: true });
  test("T-SL-88 a tap ticks one row and drops none", async ({ page }) => {
    await open(page, true);
    await cell(page, "5").tap();
    await cell(page, "6").tap();
    await expect(selected(page)).toHaveText("2 selected");
  });
});
