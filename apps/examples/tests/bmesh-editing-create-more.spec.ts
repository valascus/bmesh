/** Creating items in a real browser (`?example=create-items`): scrolling, focus, right to left, colours. */
import { expect, test, type Locator, type Page } from "@playwright/test";

const drafts = (page: Page): Locator => page.locator("[data-bmesh-draft-id]");
const field = (page: Page, row: number, column: string): Locator =>
  drafts(page).nth(row).locator(`[data-bmesh-draft-field="${column}"]`);
const rows = (page: Page): Locator => page.locator("[data-bmesh-row-id]");
const button = (page: Page, name: string): Locator =>
  page.getByRole("button", { name, exact: true });
const focused = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const { activeElement: active } = document;
    const draft = active?.closest("[data-bmesh-draft-id]");
    if (draft) return `draft ${active!.getAttribute("data-bmesh-draft-field")}`;
    return (
      active?.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id") ?? active!.tagName
    );
  });
const lined = async (page: Page, column: string, header: string): Promise<number> => {
  const [a, b] = await Promise.all([
    field(page, 0, column).boundingBox(),
    page.getByRole("columnheader", { name: header }).boundingBox(),
  ]);
  return Math.abs(a!.x - b!.x);
};

test.beforeEach(async ({ page }) => {
  await page.goto("/?example=create-items");
  await expect(rows(page).first()).toBeVisible();
});

test("T-CR-24 a removed item leaves the list where the user was", async ({ page }) => {
  await button(page, "New item").click();
  await page.keyboard.type("Acme");
  await page.keyboard.press("Control+Enter");
  await expect(drafts(page)).toHaveCount(0);
  const list = page.locator(".bmesh-viewport");
  await list.evaluate((element) => (element.scrollTop = 6000));
  await page.waitForTimeout(500);
  const box = (await list.boundingBox())!;
  await page.mouse.click(box.x + 200, box.y + box.height / 2); // a cell in the middle
  expect(await focused(page)).toMatch(/^INV-0[1-9]/);
  const at = await list.evaluate((element) => element.scrollTop);
  await button(page, "New item").click();
  await expect(field(page, 0, "payee")).toBeFocused();
  await page.keyboard.press("Alt+Shift+Backspace");
  await expect(drafts(page)).toHaveCount(0);
  await page.waitForTimeout(500);
  const now = await list.evaluate((element) => element.scrollTop);
  expect(Math.abs(now - at)).toBeLessThan(100);
});

test("T-CR-24 Escape after a click beside the fields keeps what was typed before it", async ({
  page,
}) => {
  await button(page, "New item").click();
  await field(page, 0, "note").click();
  await page.keyboard.type("first");
  await page.locator("h1, h2").first().click();
  await expect(field(page, 0, "note")).not.toBeFocused();
  await field(page, 0, "note").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" second");
  await page.keyboard.press("Escape");
  await expect(field(page, 0, "note")).toHaveValue("first");
});

test("T-CR-24 from right to left the fields stand under their headers, also when scrolled", async ({
  page,
}) => {
  await page.getByLabel("Direction").selectOption("rtl");
  await expect(page.locator(".bmesh-viewport")).toHaveCSS("direction", "rtl");
  await page.setViewportSize({ width: 700, height: 600 });
  await button(page, "New item").click();
  await expect.poll(() => lined(page, "payee", "Payee")).toBeLessThan(2);
  await page.locator(".bmesh-viewport").evaluate((list) => (list.scrollLeft = -260));
  await expect.poll(() => lined(page, "status", "Status")).toBeLessThan(2);
  await field(page, 0, "region").focus();
  await expect.poll(() => lined(page, "region", "Region")).toBeLessThan(2);
});

test("T-CR-24 a field that gets the focus is not under a pinned column", async ({ page }) => {
  await page.setViewportSize({ width: 520, height: 600 });
  await button(page, "New item").click();
  await field(page, 0, "region").focus();
  for (const column of ["note", "status", "due", "amount", "payee"]) {
    await page.keyboard.press("Shift+Tab");
    await expect(field(page, 0, column)).toBeFocused();
    await page.waitForTimeout(100);
    const [box, pane] = await Promise.all([
      field(page, 0, column).boundingBox(),
      drafts(page).first().locator(".bmesh-pane-start").boundingBox(),
    ]);
    expect(box!.x, column).toBeGreaterThanOrEqual(pane!.x + pane!.width - 1);
  }
});

test("T-CR-24 nor from right to left", async ({ page }) => {
  await page.getByLabel("Direction").selectOption("rtl");
  await expect(page.locator(".bmesh-viewport")).toHaveCSS("direction", "rtl");
  await page.setViewportSize({ width: 520, height: 600 });
  await button(page, "New item").click();
  await field(page, 0, "region").focus();
  for (const column of ["note", "status", "due", "amount", "payee"]) {
    await page.keyboard.press("Shift+Tab");
    await expect(field(page, 0, column)).toBeFocused();
    await page.waitForTimeout(100);
    const [box, pane] = await Promise.all([
      field(page, 0, column).boundingBox(),
      drafts(page).first().locator(".bmesh-pane-start").boundingBox(),
    ]);
    expect(box!.x + box!.width, column).toBeLessThanOrEqual(pane!.x + 1);
  }
});

test("T-CR-24 forced colours show the focus and the error of a field", async ({ page }) => {
  await page.emulateMedia({ forcedColors: "active" });
  await button(page, "New item").click();
  await field(page, 0, "amount").fill("many");
  await button(page, "Create").click();
  await expect(field(page, 0, "payee")).toBeFocused();
  const [outline, mark] = await page.evaluate(() => [
    getComputedStyle(document.activeElement!).outlineStyle,
    getComputedStyle(document.querySelector(".bmesh-draft-error")!).backgroundColor,
  ]);
  expect(outline).toBe("solid");
  expect(mark).not.toBe("rgba(0, 0, 0, 0)");
});

test("T-CR-24 no key of the drafts reaches the grid, and the focus never falls to the page", async ({
  page,
}) => {
  await rows(page).nth(2).getByText("Supplier").click();
  await button(page, "New item").click();
  await button(page, "New item").click();
  const before = await rows(page).nth(2).getAttribute("aria-selected");
  for (const key of ["ArrowDown", "Home", "End", "PageDown", "Space", "Control+a", "Delete"]) {
    await page.keyboard.press(key);
    expect(await focused(page), key).toBe("draft payee");
  }
  expect(await rows(page).nth(2).getAttribute("aria-selected")).toBe(before);
  await page.keyboard.press("Alt+Shift+Backspace");
  expect(await focused(page)).toBe("draft payee");
  await page.keyboard.press("Alt+Shift+Backspace");
  await page.waitForTimeout(200);
  expect(await focused(page)).not.toBe("BODY");
});

test("T-CR-24 a create while the list is scrolled far down goes to the top, once", async ({
  page,
}) => {
  await page.locator(".bmesh-viewport").evaluate((list) => (list.scrollTop = 9000));
  await page.waitForTimeout(300);
  await button(page, "New item").click();
  await page.keyboard.type("Acme");
  await page.keyboard.press("Control+Enter");
  await expect(page.locator('[data-bmesh-row-id="INV-1001"]')).toBeInViewport();
  await expect(page.locator('[data-bmesh-row-id="INV-1001"]')).toHaveCount(1);
});
