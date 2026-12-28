/** A finger on the grid: the focus goes to the cell that was tapped, so Enter of a keyboard never sorts. */
import { expect, test, type Page } from "@playwright/test";

test.use({ hasTouch: true });

const cell = (page: Page, rowId: string, columnId: string) =>
  page.locator(
    `[role="row"][data-bmesh-row-id="${rowId}"] [role="gridcell"][data-bmesh-column-id="${columnId}"]`,
  );
/** The row and column that hold the focus, also with the focus on a control inside the cell. */
const focused = (page: Page) =>
  page.evaluate(() => {
    const element = document.activeElement;
    const row = element?.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id");
    const column = element?.closest("[data-bmesh-column-id]")?.getAttribute("data-bmesh-column-id");
    return `${row ?? element?.getAttribute("role")}.${column}`;
  });
const sorted = (page: Page) =>
  page.locator('[role="columnheader"][aria-sort]:not([aria-sort="none"])');
/** The grid looks after the focus in the next frame: what it would move has moved after two. */
const settle = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
const enterSortsNothing = async (page: Page) => {
  await page.keyboard.press("Enter");
  await settle(page);
  await expect(sorted(page)).toHaveCount(0);
};

test("two taps on a cell open its editor, and the focus stays with the cell", async ({ page }) => {
  await page.goto("/?example=editing");
  const amount = cell(page, "PAY-0002", "amount");
  await expect(amount).toHaveText("£137.31");
  await amount.tap();
  await amount.tap();
  const editor = page.locator(".bmesh-edit-host .bmesh-edit-input");
  await expect(editor).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(amount).toBeFocused();
  await enterSortsNothing(page);
});

test("a tap while live data comes in focuses the cell", async ({ page }) => {
  await page.goto("/?example=live");
  await expect(cell(page, "1", "account")).toBeVisible();
  await page.getByRole("button", { name: "Start ticker" }).tap();
  for (const row of ["1", "4", "2", "6", "3"]) {
    await cell(page, row, "account").tap();
    await settle(page);
    expect(await focused(page)).toBe(`${row}.account`);
    await page.waitForTimeout(120); // some ticks between two taps
    expect(await focused(page)).toBe(`${row}.account`);
  }
  await enterSortsNothing(page);
});

test("a long press opens the menu of the row, and the focus comes back to the cell", async ({
  page,
}) => {
  await page.goto("/?example=actions");
  const target = cell(page, "2", "account");
  await expect(target).toBeVisible();
  const box = (await target.boundingBox())!;
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  // Playwright has no long press: the browser is asked for a finger that stays down for a second. Its own
  // gesture, so that it decides what follows a long press (a `contextmenu` of its own, and no click).
  const finger = await page.context().newCDPSession(page);
  await finger.send("Input.synthesizeTapGesture", {
    ...at,
    duration: 1000,
    gestureSourceType: "touch",
  });
  const menu = page.locator("[data-bmesh-context-menu]");
  await settle(page);
  await expect(menu).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(target).toBeFocused();
  await enterSortsNothing(page);
});

test("a tap on a checkbox ticks it, and the focus is in its cell", async ({ page }) => {
  await page.goto("/?example=selection-column");
  const boxCell = cell(page, "4", "bmesh:selection");
  const box = boxCell.locator("input");
  // The cell takes the finger for its box.
  await boxCell.tap();
  await expect(box).toBeChecked();
  await settle(page);
  expect(await focused(page)).toBe("4.bmesh:selection");
  await enterSortsNothing(page);
});

test("a tap on a button in a cell presses it, and the grid does not take the focus back", async ({
  page,
}) => {
  await page.goto("/?example=actions");
  const button = cell(page, "1", "actions").getByRole("button", { name: /^Escalate/ });
  await button.tap();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  await settle(page);
  await expect(dialog.locator(":focus")).toHaveCount(1);
  await dialog.getByRole("button", { name: "Cancel" }).tap();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => focused(page)).toBe("1.actions");
  await expect(sorted(page)).toHaveCount(0);
});
