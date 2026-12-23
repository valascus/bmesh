import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { exemptBodyScroller } from "./axe-exemption";

const open = async (page: Page, query = ""): Promise<void> => {
  await page.goto(`/?example=selection-column${query}`);
  await cell(page, "0").locator("input").waitFor({ state: "attached" });
};
const cell = (page: Page, id: string) =>
  page.locator(`[data-bmesh-row-id="${id}"] [data-bmesh-column-type="selection"]`);
const box = (page: Page, id: string) => cell(page, id).locator("input");
const header = (page: Page) =>
  page.locator('[role="columnheader"][data-bmesh-column-type="selection"]');
const selected = (page: Page) => page.getByTestId("selected");
const active = (page: Page) =>
  page.evaluate(() => {
    const cell = document.activeElement!;
    const row = cell.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id");
    return `${row ?? "header"} ${cell.getAttribute("data-bmesh-column-id")}`;
  });
const isPartial = (page: Page) =>
  header(page)
    .locator("input")
    .evaluate((input: HTMLInputElement) => input.indeterminate);

test("T-SL-18 the mouse: a click on the box and one beside it, a range, a drag", async ({
  page,
}) => {
  await open(page);
  const place = (await cell(page, "2").boundingBox())!;
  expect(Math.round(place.width)).toBe(40);
  // The middle of the cell is the box.
  await page.mouse.click(place.x + place.width / 2, place.y + place.height / 2);
  await expect(box(page, "2")).toBeChecked();
  await expect(page.locator('[data-bmesh-row-id="2"]')).toHaveAttribute("aria-selected", "true");
  // The cell has the focus, not the box: the arrow keys go on from it.
  expect(await active(page)).toBe("2 bmesh:selection");
  await page.keyboard.press("ArrowDown");
  expect(await active(page)).toBe("3 bmesh:selection");
  await cell(page, "2").click({ position: { x: 2, y: 2 } });
  await expect(box(page, "2")).not.toBeChecked();

  await cell(page, "4").click();
  await cell(page, "8").click({ modifiers: ["Shift"] });
  await expect(selected(page)).toHaveText("5 selected");
  expect(await page.evaluate(() => getSelection()!.toString())).toBe("");

  const from = (await cell(page, "5").boundingBox())!;
  const to = (await cell(page, "9").boundingBox())!;
  await page.mouse.move(from.x + 20, from.y + 10);
  await page.mouse.down();
  await page.mouse.move(to.x + 20, to.y + 10, { steps: 5 });
  await page.mouse.up();
  expect(await page.evaluate(() => getSelection()!.toString())).toBe("");
  // The row does not open (`rowClick: "open"`), and one that is locked out stays as it is.
  await cell(page, "3").click();
  await expect(box(page, "3")).toBeDisabled();
  await expect(box(page, "3")).not.toBeChecked();
  await expect(page.locator(".bmesh-row-open")).toHaveCount(0);
});

test("T-SL-17 T-SL-28 the header: every matching row, partial, nothing to select", async ({
  page,
}) => {
  await open(page);
  await expect(
    header(page).getByRole("checkbox", { name: "Select all matching rows" }),
  ).toHaveCount(1);
  await header(page).click();
  await expect(selected(page)).toHaveText("100000 selected");
  await cell(page, "2").click();
  await expect(selected(page)).toHaveText("99999 selected");
  expect(await isPartial(page)).toBe(true);
  // Rows that come in later know it too.
  await page.locator(".bmesh-viewport").evaluate((el) => el.scrollTo({ top: 200_000 }));
  // Row 2 has the focus, so it stays in the document, in its place: before them.
  await expect(page.locator(".bmesh-viewport input").first()).not.toBeChecked();
  await expect(page.locator(".bmesh-viewport input").nth(1)).toBeChecked();
  await expect(page.locator(".bmesh-viewport input:not(:checked)")).toHaveCount(1);
  await expect(box(page, "2")).not.toBeChecked();
  await header(page).click();
  await expect(selected(page)).toHaveText("100000 selected");
  expect(await isPartial(page)).toBe(false);
  await header(page).click();
  await expect(selected(page)).toHaveText("0 selected");

  await page.getByRole("button", { name: "Filter to nothing" }).click();
  await expect(header(page).locator("input")).toBeDisabled();
});

const keyboard = async (page: Page): Promise<void> => {
  await open(page);
  await expect(page.locator('.bmesh [tabindex="0"]')).toHaveCount(1);
  await cell(page, "0").click();
  await page.keyboard.press("Space");
  await expect(selected(page)).toHaveText("0 selected");
  await page.keyboard.press("Space");
  await expect(box(page, "0")).toBeChecked();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Shift+Space");
  await expect(selected(page)).toHaveText("3 selected");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  expect(await active(page)).toBe("header bmesh:selection");
  await page.keyboard.press("Space");
  await expect(selected(page)).toHaveText("100000 selected");
  await page.keyboard.press("Space");
  await expect(selected(page)).toHaveText("0 selected");
  await page.keyboard.press("ControlOrMeta+a");
  await expect(header(page).locator("input")).toBeChecked();
  await expect(page.locator('.bmesh [tabindex="0"]')).toHaveCount(1);
};

test("T-KB-05 the keyboard: Space, Shift+Space, the header, Ctrl+A", async ({ page }) => {
  await keyboard(page);
});

// In the `firefox` project (playwright.config.ts).
test("T-KB-05 the checkbox column in Firefox", async ({ page, browserName }) => {
  test.skip(browserName !== "firefox", "runs in the firefox project");
  await keyboard(page);
  await cell(page, "2").click();
  expect(await isPartial(page)).toBe(true);
  await cell(page, "6").click({ modifiers: ["Shift"] });
  await expect(box(page, "4")).not.toBeChecked();
  expect(await page.evaluate(() => getSelection()!.toString())).toBe("");
});

test("T-SL-30 groups, and lines of a row", async ({ page }) => {
  await open(page);
  await page.locator('[data-bmesh-row-id="1"] [data-bmesh-tree-toggle]').click();
  await expect(page.locator(".bmesh-child-row")).toHaveCount(2);
  await expect(page.locator(".bmesh-child-row input")).toHaveCount(0);

  await page.getByRole("button", { name: "Group by region" }).click();
  const group = page.locator(".bmesh-group-row").first();
  const groupBox = group.getByRole("checkbox", { name: /^Select the 33,33\d items in / });
  await expect(groupBox).toHaveCount(1);
  await group.locator("[data-bmesh-group-checkbox]").click();
  await expect(groupBox).toBeChecked();
  await expect(group).toHaveAttribute("aria-expanded", "false");
  expect(await isPartial(page)).toBe(true);
  await group.locator("[data-bmesh-group-toggle]").click();
  const first = page.locator('[aria-rowindex="3"] [data-bmesh-column-type="selection"]');
  await expect(first.locator("input")).toBeChecked();
  await first.click();
  await expect(first.locator("input")).not.toBeChecked();
  await expect
    .poll(() => groupBox.evaluate((input: HTMLInputElement) => input.indeterminate))
    .toBe(true);
  await group.locator("[data-bmesh-group-cell]").focus();
  await page.keyboard.press("Space");
  await expect(groupBox).toBeChecked();
});

test("R-APP-36 without the checkbox of the header", async ({ page }) => {
  await open(page, "&header=none");
  await expect(header(page).locator("input")).toHaveCount(0);
  await expect(header(page)).toHaveText("Selection");
});

test("reads right in both directions, dense, in forced colours; axe finds nothing", async ({
  page,
}) => {
  await open(page);
  await cell(page, "2").click();
  const centred = async (): Promise<void> => {
    for (const holder of [cell(page, "2"), header(page)]) {
      const outer = (await holder.boundingBox())!;
      const inner = (await holder.locator("input").boundingBox())!;
      expect(Math.abs(inner.x + inner.width / 2 - (outer.x + outer.width / 2))).toBeLessThan(1.5);
      expect(Math.abs(inner.y + inner.height / 2 - (outer.y + outer.height / 2))).toBeLessThan(2.5);
      expect(inner.height).toBeLessThan(outer.height);
    }
  };
  await centred();
  const axe = await new AxeBuilder({ page }).include("[data-bmesh-root]").analyze();
  expect(exemptBodyScroller(axe.violations)).toEqual([]);
  await page.getByLabel("Direction").selectOption("rtl");
  await page.getByLabel("Density").selectOption("compact");
  await centred();
  const grid = (await page.locator("[data-bmesh-root]").boundingBox())!;
  const place = (await cell(page, "2").boundingBox())!;
  expect(place.x + place.width).toBeGreaterThan(grid.x + grid.width - 25);
  await page.emulateMedia({ forcedColors: "active" });
  await centred();
  await expect(box(page, "2")).toBeChecked();
});
