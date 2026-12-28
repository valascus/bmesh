/** Review of `<DataGrid>`: nested in a detail row, child rows, pinned columns, focus, axe, print, right to left. */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { exemptBodyScroller } from "./axe-exemption";
import type { ReviewPage } from "./fixtures/data-grid-review";

declare global {
  interface Window {
    review: ReviewPage;
  }
}

const open = async (page: Page, query = "") => {
  await page.goto(`/tests/fixtures/data-grid-review.html${query}`);
  await expect(cell(page, "outer0", "name")).toBeVisible();
};
const cell = (page: Page, rowId: string, columnId: string) =>
  page.locator(
    `[data-bmesh-row-id="${rowId}"] [role="gridcell"][data-bmesh-column-id="${columnId}"]`,
  );
const rowButton = (page: Page, rowId: string, action: string) =>
  page.locator(`[data-bmesh-row-id="${rowId}"] [data-bmesh-action-id="${action}"]`);
const menu = (page: Page) => page.locator("[data-bmesh-context-menu]");
const dialog = (page: Page) => page.locator("[data-bmesh-confirm-dialog]");
const ran = (page: Page) => page.evaluate(() => window.review.ran);
const tick = (page: Page, rowId: string) => cell(page, rowId, "bmesh:selection").click();
const showDetail = async (page: Page) => {
  await page.evaluate(() => void window.review.outer.toggleDetail("outer1"));
  await expect(cell(page, "inner0", "name")).toBeVisible();
};
const active = (page: Page) =>
  page.evaluate(() => {
    const { activeElement: element } = document;
    return element === null || element === document.body
      ? "body"
      : `${element.getAttribute("role") ?? element.tagName}:${element.closest("[data-frame]")?.getAttribute("data-frame")}`;
  });

test("a nested DataGrid opens one menu and one dialog, and acts on its own row", async ({
  page,
}) => {
  await open(page);
  await showDetail(page);
  await cell(page, "inner1", "name").click({ button: "right" });
  await expect(menu(page)).toHaveCount(1);
  await menu(page).getByRole("menuitem", { name: "Remove" }).click();
  await expect(dialog(page)).toHaveCount(1);
  await dialog(page).getByRole("button", { name: "Confirm" }).click();
  await expect.poll(() => ran(page)).toEqual(["inner remove inner1"]);
  await rowButton(page, "inner2", "remove").click();
  await expect(dialog(page)).toHaveCount(1);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect.poll(() => ran(page)).toEqual(["inner remove inner1", "inner remove inner2"]);
});

test("a right click in the text of a detail row opens no menu of a row", async ({ page }) => {
  await open(page);
  await showDetail(page);
  await page.locator("[data-detail]").click({ button: "right" });
  await page.waitForTimeout(200);
  await expect(menu(page)).toHaveCount(0);
});

test("a child row has no row menu", async ({ page }) => {
  await open(page);
  expect(
    await page.evaluate(() => JSON.stringify(window.review.outer.toggleChildren("outer2"))),
  ).toContain('"ok":true');
  const child = page.getByRole("gridcell", { name: "outer2x1", exact: true });
  await expect(child).toBeVisible();
  await child.click({ button: "right" });
  await page.waitForTimeout(200);
  await expect(menu(page)).toHaveCount(0);
});

test("pinned columns: the menu names the row of the pane that was clicked", async ({ page }) => {
  await open(page);
  for (const [row, column] of [
    ["outer3", "name"],
    ["outer4", "id"],
    ["outer5", "actions"],
  ] as const) {
    await cell(page, row, column).click({ button: "right", position: { x: 4, y: 4 } });
    await menu(page).getByRole("menuitem", { name: "Open" }).click();
  }
  expect(await ran(page)).toEqual(["outer open outer3", "outer open outer4", "outer open outer5"]);
});

test("INV-12 the focus is in the grid after each popup, also when the act took the row away", async ({
  page,
}) => {
  await open(page);
  const seen: Record<string, string> = {};
  const settle = async (name: string) => {
    await page.waitForTimeout(250);
    seen[name] = await active(page);
  };
  await rowButton(page, "outer3", "remove").click();
  await dialog(page).getByRole("button", { name: "Confirm" }).click();
  await settle("row button, row gone");
  await cell(page, "outer4", "name").click();
  await page.keyboard.press("Shift+F10");
  await menu(page).getByRole("menuitem", { name: "Remove" }).press("Enter");
  await expect(dialog(page)).toBeVisible();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await settle("menu by keyboard, row gone");
  await page.getByRole("button", { name: "Filter: Name" }).click();
  await page.locator("[data-bmesh-column-filter-popover]").getByRole("textbox").fill("outer1");
  await page.waitForTimeout(400);
  await page.keyboard.press("Escape");
  await settle("filter popover");
  await page.getByRole("button", { name: "Remove filter" }).click();
  await settle("chip removed");
  await tick(page, "outer1");
  await page.locator(".bmesh-select-all-banner-action").click();
  await settle("select all");
  await page.locator(".bmesh-select-all-banner-action").click();
  await settle("banner clear");
  await tick(page, "outer1");
  await page.locator(".bmesh-bulk-clear").click();
  await settle("bulk clear");
  expect(Object.entries(seen).filter(([, where]) => where === "body")).toEqual([]);
});

test("the rows keep their place when the first one is ticked (INV-24)", async ({ page }) => {
  await open(page);
  const before = (await cell(page, "outer1", "name").boundingBox())!.y;
  await tick(page, "outer1");
  await expect(page.locator(".bmesh-bulk-toolbar")).toBeVisible();
  expect((await cell(page, "outer1", "name").boundingBox())!.y - before).toBe(0);
});

for (const part of ["none", "dialog", "menu", "filter", "column", "bulk"]) {
  test(`axe finds only what the author excepted, in popups of Base UI only: ${part}`, async ({
    page,
  }) => {
    await open(page);
    if (part === "dialog") await rowButton(page, "outer1", "remove").click();
    if (part === "menu") await cell(page, "outer1", "name").click({ button: "right" });
    if (part === "filter") await page.getByRole("button", { name: "Filter: Name" }).click();
    if (part === "column") await page.getByRole("button", { name: "Column menu: Name" }).click();
    if (part === "bulk") await tick(page, "outer1");
    await page.waitForTimeout(200);
    const { violations } = await new AxeBuilder({ page }).analyze();
    const isExcepted = (id: string, html: string): boolean =>
      id === "region"
        ? html.includes('role="menu"')
        : id === "aria-hidden-focus" && html.includes("data-base-ui-focus-guard");
    const left = exemptBodyScroller(violations).flatMap(({ id, nodes }) =>
      nodes.filter(({ html }) => !isExcepted(id, html)).map(({ html }) => [id, html]),
    );
    expect(left).toEqual([]);
  });
}

test("a double click on a checkbox ticks no other row", async ({ page }) => {
  await open(page);
  await cell(page, "outer5", "bmesh:selection").dblclick();
  await page.waitForTimeout(200);
  const ids = await page.evaluate(() => [
    ...window.review.outer.getSnapshot().selection.include.keys(),
  ]);
  expect(ids.filter((id) => id !== "outer5")).toEqual([]);
});

test("the dialog reads right to left where its grid does", async ({ page }) => {
  await open(page, "?dir=rtl");
  await rowButton(page, "outer1", "remove").click();
  await expect(dialog(page)).toHaveCSS("direction", "rtl");
});

test("the dialog reads right to left also when its grid draws no row", async ({ page }) => {
  await open(page, "?dir=rtl&ask");
  await page.evaluate(() => {
    window.review.empty();
    void window.review.outer.refresh();
  });
  await expect(page.locator('[data-frame="outer"] [data-bmesh-row-id]')).toHaveCount(0);
  await page.getByRole("button", { name: "Clear all" }).click();
  await expect(dialog(page)).toHaveCSS("direction", "rtl");
});

test("print leaves out the toolbar, the banner and the header buttons", async ({ page }) => {
  await open(page);
  await tick(page, "outer1");
  await page.emulateMedia({ media: "print" });
  const shown = await page
    .locator(".bmesh-toolbar button, .bmesh-select-all-banner, [data-bmesh-column-menu-trigger]")
    .evaluateAll((all) =>
      all.filter((e) => (e as HTMLElement).offsetHeight > 0).map((e) => e.className),
    );
  expect(shown).toEqual([]);
});
