/** A grid right to left in a page left to right: every popup stands at the right edge of its button. */
import { expect, test, type Locator, type Page } from "@playwright/test";

/** Room on both sides of the grid, so that no popup is pushed back into the window. */
const open = async (page: Page) => {
  await page.setViewportSize({ width: 1700, height: 900 });
  await page.goto("/tests/fixtures/data-grid-review.html?dir=rtl&parts");
  await page.evaluate(() => {
    document.getElementById("app")!.style.margin = "0 450px";
  });
  await expect(page.locator('[data-bmesh-row-id="outer0"]').first()).toBeVisible();
};

const boxOf = async (locator: Locator) => (await locator.boundingBox())!;

/** Which edges of the two line up, in whole pixels. */
const edges = async (popup: Locator, button: Locator) => {
  const [a, b] = [await boxOf(popup), await boxOf(button)];
  return {
    left: Math.round(a.x - b.x),
    right: Math.round(a.x + a.width - (b.x + b.width)),
  };
};

/** The popup hangs from the edge that the reading direction starts at (`start`) or ends at (`end`). */
const expectAligned = async (popup: Locator, button: Locator, align: "start" | "end") => {
  await expect(popup).toBeVisible();
  await expect
    .poll(async () => Math.abs((await edges(popup, button))[align === "start" ? "right" : "left"]))
    .toBeLessThanOrEqual(1);
};

const header = (page: Page, columnId: string) =>
  page.locator(`[role="columnheader"][data-bmesh-column-id="${columnId}"]`).first();
const columnMenu = (page: Page) => page.locator("[data-bmesh-column-menu]");

test("the column menu hangs from the right edge of its button", async ({ page }) => {
  await open(page);
  const button = header(page, "id").locator("[data-bmesh-column-menu-trigger]");
  await button.click();
  await expectAligned(columnMenu(page), button, "start");
});

test("the submenu of the column menu opens to the left of it", async ({ page }) => {
  await open(page);
  const trigger = (columnId: string) =>
    header(page, columnId).locator("[data-bmesh-column-menu-trigger]");
  await trigger("wide").click();
  await columnMenu(page).getByRole("menuitem", { name: "Hide" }).click();
  await expect(header(page, "wide")).toHaveCount(0);
  await trigger("id").click();
  const parent = columnMenu(page).first();
  await parent.getByRole("menuitem", { name: /Add a column/ }).press("ArrowLeft");
  const submenu = columnMenu(page).nth(1);
  await expect(submenu).toBeVisible();
  await expect
    .poll(async () => {
      const [a, b] = [await boxOf(submenu), await boxOf(parent)];
      return a.x + a.width - b.x;
    })
    .toBeLessThanOrEqual(8);
});

test("the list of hidden columns at the edge of a header hangs from its left edge", async ({
  page,
}) => {
  await open(page);
  await header(page, "wide").locator("[data-bmesh-column-menu-trigger]").click();
  await columnMenu(page).getByRole("menuitem", { name: "Hide" }).click();
  await expect(columnMenu(page)).toHaveCount(0);
  const button = header(page, "id").locator("[data-bmesh-column-insert-trigger]");
  await header(page, "id").hover();
  await button.click();
  await expectAligned(columnMenu(page), button, "end");
});

test("the filter popover hangs from the right edge of its button", async ({ page }) => {
  await open(page);
  const button = header(page, "id").locator("[data-bmesh-column-filter-trigger]");
  await button.click();
  await expectAligned(page.locator("[data-bmesh-column-filter-popover]"), button, "start");
});

test("the popover of the toolbar hangs from the right edge of its button", async ({ page }) => {
  await open(page);
  const button = page.locator('[data-frame="outer"] [data-bmesh-toolbar-trigger]');
  await button.click();
  await expectAligned(page.locator("[data-bmesh-toolbar-popover]"), button, "start");
});
