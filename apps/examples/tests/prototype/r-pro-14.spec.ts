/**
 * T-PX-14: the row actions column (R-PRO-14), on the Items page skeleton. The actions are always in
 * the DOM and CSS reveals them; with one inline action at most, two actions sit behind "More".
 */
import { expect, test, type Page } from "@playwright/test";

interface Harness {
  gridApi: { focusCell(rowId: string, columnId: string): unknown };
}

const row = (page: Page, id: string) => page.locator(`[data-bmesh-row-id="${id}"]`);
const actions = (page: Page, id: string) => row(page, id).locator(".bmesh-actions-cell");
const more = (page: Page, id: string) =>
  actions(page, id).getByRole("button", { name: `More actions: Account 00000${id}` });
const focusCell = (page: Page, rowId: string, columnId: string) =>
  page.evaluate(
    ([r, c]) => void (window as unknown as Harness).gridApi.focusCell(r!, c!),
    [rowId, columnId],
  );

const open = async (page: Page): Promise<void> => {
  await page.goto("/?example=items");
  await expect(more(page, "0")).toBeAttached();
};

test("T-PX-14 R-PRO-14: actions are in the DOM, revealed by hover, focus and an open menu", async ({
  page,
}) => {
  await open(page);
  // Menus mount lazily.
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(more(page, "1")).toBeAttached();
  await expect(actions(page, "1")).toHaveCSS("opacity", "0");

  await row(page, "1").hover();
  await expect(actions(page, "1")).toHaveCSS("opacity", "1");
  await page.mouse.move(0, 0);
  await expect(actions(page, "1")).toHaveCSS("opacity", "0");

  await focusCell(page, "1", "account");
  await expect(actions(page, "1")).toHaveCSS("opacity", "1");
  await expect(actions(page, "2")).toHaveCSS("opacity", "0");

  // An open menu keeps them, with the focus and the pointer elsewhere.
  await more(page, "1").click();
  await expect(actions(page, "1").getByRole("menuitem")).toHaveText(["Review", "Escalate"]);
  await focusCell(page, "3", "account");
  await page.mouse.move(0, 0);
  await expect(actions(page, "1")).toHaveCSS("opacity", "1");
});

test("T-PX-14 R-PRO-14: Shift+F10 and a right click open the menu at the cell", async ({
  page,
}) => {
  await open(page);
  const cell = row(page, "1").locator('[data-bmesh-column-id="account"]');
  const menu = page.getByRole("menu");
  const atCell = async () => {
    const [box, popup] = [(await cell.boundingBox())!, (await menu.boundingBox())!];
    return Math.abs(popup.y - (box.y + box.height)) < box.height * 2;
  };

  await focusCell(page, "1", "account");
  await expect(cell).toBeFocused();
  for (const key of ["Shift+F10", "ContextMenu"]) {
    await page.keyboard.press(key);
    await expect(menu.getByRole("menuitem")).toHaveText(["Review", "Escalate"]);
    await expect.poll(atCell).toBe(true);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(cell).toBeFocused();
  }

  await cell.click({ button: "right" });
  await expect(menu.getByRole("menuitem")).toHaveText(["Review", "Escalate"]);
});

test.describe("coarse pointer", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 1280, height: 800 } });

  test("T-PX-14 R-PRO-14: the actions are always visible", async ({ page }) => {
    await open(page);
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
    await expect(actions(page, "1")).toHaveCSS("opacity", "1");
    await expect(actions(page, "2")).toHaveCSS("opacity", "1");
  });
});
