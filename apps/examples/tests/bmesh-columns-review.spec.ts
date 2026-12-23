import { expect, test, type Page } from "@playwright/test";

type Api = {
  setColumnFilter(id: string, model: unknown): unknown;
  applyColumnState(state: unknown): unknown;
  getState(): { columns: { order: string[]; widths: Record<string, number> } };
};
const open = async (page: Page, example = "columns") => {
  await page.goto(`/?example=${example}`);
  await page.waitForFunction(() => "gridApi" in window, undefined, { timeout: 10_000 });
  await expect(page.locator('[data-bmesh-row-id="0"]')).toBeVisible();
};
const withApi = (page: Page, act: string) =>
  page.evaluate((code) => {
    new Function("api", code)((window as unknown as { gridApi: Api }).gridApi);
  }, act);
const active = (page: Page) =>
  page.evaluate(() => {
    const e = document.activeElement as HTMLElement | null;
    return `${e?.tagName}|${e?.getAttribute("aria-label") ?? e?.textContent?.slice(0, 40)}`;
  });
const header = (page: Page, id: string) =>
  page.locator(`[role="columnheader"][data-bmesh-column-id="${id}"]`);
const inPopover = (page: Page) =>
  page.evaluate(() => document.activeElement?.closest("[data-bmesh-toolbar-popover]") != null);

test("review in Firefox: focus stays in the dialog after a filter is removed", async ({ page }) => {
  await open(page);
  await withApi(
    page,
    `api.setColumnFilter("region",{op:"neq",value:"x"});api.setColumnFilter("account",{op:"neq",value:"x"});`,
  );
  await page.getByRole("button", { name: "2 filters" }).click();
  await page
    .getByRole("button", { name: /^Remove filter/ })
    .first()
    .focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: /^Remove filter/ })).toHaveCount(1);
  await page.waitForTimeout(200);
  console.log("after remove filter:", await active(page));
  expect(await inPopover(page)).toBe(true);
});

test("review in Firefox: focus stays in the dialog after a group is added", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Group", exact: true }).click();
  await page.getByRole("button", { name: "Group by Region" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Stop grouping by Region" })).toBeVisible();
  await page.waitForTimeout(200);
  console.log("after group:", await active(page));
  expect(await inPopover(page)).toBe(true);
});

test("review in Firefox: focus is somewhere after Clear filters", async ({ page }) => {
  await open(page);
  await withApi(page, `api.setColumnFilter("region",{op:"neq",value:"x"})`);
  await page.getByRole("button", { name: "Clear filters" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Clear filters" })).toHaveCount(0);
  await page.waitForTimeout(200);
  console.log("after clear:", await active(page));
  expect(await active(page)).not.toMatch(/^BODY/);
});

test("review in Firefox: Reset, then Tab and Escape still work", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Columns", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Columns" });
  await dialog.getByRole("checkbox", { name: "Region" }).uncheck();
  await dialog.getByRole("button", { name: "Reset columns" }).focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(200);
  console.log("after reset:", await active(page));
  const stayed = await inPopover(page);
  await page.keyboard.press("Tab");
  console.log("after reset + Tab:", await active(page));
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.waitForTimeout(200);
  console.log("after reset + Escape:", await active(page));
  expect(stayed).toBe(true);
});

test("review in Firefox: in a dialog of the app, hide and move keep the focus on a header", async ({
  page,
}) => {
  await open(page, "review-dialog");
  await header(page, "region").focus();
  await page.keyboard.press("Alt+ArrowDown");
  await page.getByRole("menuitem", { name: "Hide column" }).focus();
  await page.keyboard.press("Enter");
  await expect(header(page, "region")).toHaveCount(0);
  await page.waitForTimeout(700);
  console.log("dialog, hide:", await active(page));
  await expect(header(page, "owner")).toBeFocused();
  await page.keyboard.press("Alt+ArrowDown");
  await page.getByRole("menuitem", { name: "Pin end" }).focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(700);
  console.log("dialog, pin:", await active(page));
  await expect(header(page, "owner")).toBeFocused();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(page.getByRole("menuitem", { name: "Hide column" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menuitem", { name: "Hide column" })).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "App dialog" })).toBeVisible();
  await page.getByRole("button", { name: "Columns", exact: true }).click();
  await page.getByRole("checkbox", { name: "Region" }).check();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Columns" })).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "App dialog" })).toBeVisible();
  await expect(header(page, "region")).toBeVisible();
});

test("review in Firefox: a click outside the menu and the chooser", async ({ page }) => {
  await open(page);
  await header(page, "region").focus();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(page.getByRole("menuitem", { name: "Hide column" })).toBeVisible();
  await page.locator('[data-bmesh-row-id="8"] [data-bmesh-column-id="score"]').click();
  await expect(page.getByRole("menuitem", { name: "Hide column" })).toHaveCount(0);
  await page.waitForTimeout(200);
  console.log("click outside menu:", await active(page));
  await page.getByRole("button", { name: "Columns", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.locator('[data-bmesh-row-id="8"] [data-bmesh-column-id="score"]').click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.waitForTimeout(200);
  console.log("click outside chooser:", await active(page));
  expect(await active(page)).not.toMatch(/^BODY/);
});

test("review in Firefox: search and move at the same time", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Columns", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Columns" });
  await dialog.getByRole("searchbox").fill("o");
  console.log(
    "search o:",
    (
      await dialog
        .locator("[data-bmesh-chooser-item]")
        .evaluateAll((l) => l.map((e) => (e as HTMLElement).dataset.bmeshChooserItem))
    ).join(),
  );
  const grip = dialog.getByRole("button", { name: /^Move Region/ });
  await grip.focus();
  const before = await dialog
    .locator("[data-bmesh-chooser-item]")
    .evaluateAll((l) => l.map((e) => (e as HTMLElement).dataset.bmeshChooserItem));
  await page.keyboard.press("ArrowUp");
  await expect(grip).toBeFocused();
  const after = await dialog
    .locator("[data-bmesh-chooser-item]")
    .evaluateAll((l) => l.map((e) => (e as HTMLElement).dataset.bmeshChooserItem));
  console.log(
    "moved in search:",
    before.join(),
    "->",
    after.join(),
    await dialog.getByRole("status").textContent(),
  );
});

test("review in Firefox: a drag released above the list does not move the column", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 380 });
  await open(page);
  await page.getByRole("button", { name: "Columns", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Columns" });
  const list = dialog.locator("[data-bmesh-chooser-list]");
  await list.evaluate((e) => (e.scrollTop = e.scrollHeight));
  await page.waitForTimeout(100);
  const grips = dialog.locator('ul[aria-label="Not pinned"] [data-bmesh-chooser-grip]');
  const last = (await grips.last().boundingBox())!;
  const edge = (await list.boundingBox())!;
  const order = () =>
    page.evaluate(() =>
      (window as unknown as { gridApi: Api }).gridApi.getState().columns.order.join(),
    );
  const before = await order();
  await page.mouse.move(last.x + 5, last.y + 5);
  await page.mouse.down();
  await page.mouse.move(last.x + 5, edge.y - 40, { steps: 3 });
  await page.mouse.up();
  console.log("drag outside:", before, "->", await order());
  expect(await order()).toBe(before);
});
