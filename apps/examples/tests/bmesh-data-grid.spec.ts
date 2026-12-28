/** `<DataGrid>` of `@bmesh/base-ui`, as the default route ("/", `batteries.tsx`) mounts it. */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { exemptBodyScroller } from "./axe-exemption";

const ran: string[] = [];

test.beforeEach(async ({ page }) => {
  ran.length = 0;
  page.on("console", (message) => {
    // Only what the actions of the example print; the dev server logs as well.
    if (/^(Escalating|Archiving|Reviewing|Writing off) /.test(message.text()))
      ran.push(message.text());
  });
  await page.goto("/?example=batteries-basic");
  await expect(cell(page, "0", "account")).toBeVisible();
});

const cell = (page: Page, rowId: string, columnId: string) =>
  page.locator(`[data-bmesh-row-id="${rowId}"] [data-bmesh-column-id="${columnId}"]`);
const rowButton = (page: Page, rowId: string, action: string) =>
  page.locator(`[data-bmesh-row-id="${rowId}"] [data-bmesh-action-id="${action}"]`);
const dialog = (page: Page) => page.locator("[data-bmesh-confirm-dialog]");
const menu = (page: Page) => page.locator("[data-bmesh-context-menu]");
const answer = (page: Page, yes: boolean) =>
  dialog(page)
    .getByRole("button", { name: yes ? "Confirm" : "Cancel" })
    .click();
const tick = (page: Page, rowId: string) => cell(page, rowId, "bmesh:selection").click();

/** Excepted: the focus guards of Base UI, and `region` for its menus, which stand outside of the landmarks. */
const expectNoViolations = async (page: Page) => {
  const { violations } = await new AxeBuilder({ page }).analyze();
  const isExcepted = (id: string, html: string): boolean =>
    id === "region"
      ? html.includes('role="menu"')
      : id === "aria-hidden-focus" && html.includes("data-base-ui-focus-guard");
  const left = exemptBodyScroller(violations).flatMap(({ id, nodes }) =>
    nodes.filter(({ html }) => !isExcepted(id, html)).map(({ html }) => [id, html]),
  );
  expect(left).toEqual([]);
};

test("asks before a row button action: no runs nothing, yes runs it", async ({ page }) => {
  const button = rowButton(page, "0", "escalate");
  await button.click();
  await expect(dialog(page)).toContainText("Escalate");
  await expectNoViolations(page);
  await answer(page, false);
  await expect(dialog(page)).toHaveCount(0);
  // The keys of the grid act on the cell of the button again (INV-12).
  await expect(cell(page, "0", "actions")).toBeFocused();
  expect(ran).toEqual([]);

  await button.click();
  await answer(page, true);
  await expect.poll(() => ran).toEqual(["Escalating account Account 000000"]);
});

test("Escape closes the dialog as a no, and the focus goes back", async ({ page }) => {
  const actions = cell(page, "1", "actions");
  await actions.click({ position: { x: 190, y: 10 } });
  await page.keyboard.press("Enter");
  await expect(rowButton(page, "1", "review")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toBeVisible();
  // The dialog takes the focus a moment after it shows; a key before that is one for the grid.
  await expect(dialog(page).getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect(rowButton(page, "1", "escalate")).toBeFocused();
  expect(ran).toEqual([]);
});

test("asks before an action of the context menu, and gives the focus back", async ({ page }) => {
  const account = cell(page, "2", "account");
  await account.click({ button: "right" });
  await expect(menu(page)).toBeVisible();
  await expectNoViolations(page);
  await menu(page).getByRole("menuitem", { name: "Escalate" }).click();
  await expect(menu(page)).toHaveCount(0);
  await answer(page, false);
  await expect(account).toBeFocused();
  expect(ran).toEqual([]);

  await account.click({ button: "right" });
  await menu(page).getByRole("menuitem", { name: "Escalate" }).click();
  await answer(page, true);
  await expect.poll(() => ran).toEqual(["Escalating account Account 000002"]);
  await expect(account).toBeFocused();
});

test("opens the context menu from the keyboard, and Escape gives the focus back", async ({
  page,
}) => {
  const account = cell(page, "3", "account");
  await account.click();
  await page.keyboard.press("Shift+F10");
  await expect(menu(page)).toBeVisible();
  await expect(menu(page).getByRole("menuitem", { name: "Review" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
  await expect(account).toBeFocused();
});

test("asks before a bulk action, and says for how many rows", async ({ page }) => {
  await tick(page, "0");
  await tick(page, "1");
  const archive = page.getByRole("button", { name: "Archive" });
  await archive.click();
  await expect(dialog(page)).toContainText("2 rows selected");
  await answer(page, false);
  await expect(archive).toBeFocused();
  expect(ran).toEqual([]);

  await archive.click();
  await answer(page, true);
  await expect.poll(() => ran).toEqual(["Archiving 2 rows"]);
  await expect(page.locator(".bmesh-status")).toContainText("Archive applied to 2 rows");
});

test("offers to select all matching rows in the banner", async ({ page }) => {
  await expect(page.locator(".bmesh-select-all-banner")).toHaveCount(0);
  await tick(page, "0");
  const banner = page.locator(".bmesh-select-all-banner");
  await banner.getByRole("button", { name: "Select all 500" }).click();
  await expect(banner).toContainText("All matching rows selected");
  await expectNoViolations(page);
  await banner.getByRole("button", { name: "Clear selection" }).click();
  await expect(banner).toHaveCount(0);
});

test("sorts from the header menu, and Escape gives the focus back", async ({ page }) => {
  const trigger = page.getByRole("button", { name: "Column menu: Account" });
  await trigger.click();
  await page.getByRole("menuitem", { name: "Sort descending" }).click();
  await expect(cell(page, "499", "account")).toBeVisible();
  await trigger.click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.getByRole("columnheader", { name: /Account/ })).toBeFocused();
});

test("filters from the popover of a column, shows a chip and takes it away", async ({ page }) => {
  const trigger = page.getByRole("button", { name: "Filter: Account" });
  await trigger.click();
  const popover = page.locator("[data-bmesh-column-filter-popover]");
  await popover.getByRole("textbox", { name: "Account" }).fill("000007");
  await expect(cell(page, "7", "account")).toBeVisible();
  await expect(cell(page, "0", "account")).toHaveCount(0);
  await expectNoViolations(page);
  await page.keyboard.press("Escape");
  await expect(popover).toHaveCount(0);
  await expect(trigger).toBeFocused();
  const chips = page.locator(".bmesh-filter-chip-bar");
  await chips.getByRole("button", { name: "Remove filter" }).click();
  await expect(chips).toHaveCount(0);
  await expect(cell(page, "0", "account")).toBeVisible();
});

test("ticks a group and runs a bulk action on it; its menu closes it", async ({ page }) => {
  await page.getByRole("button", { name: "Column menu: Region" }).click();
  await page.getByRole("menuitem", { name: "Group by Region" }).click();
  const group = page.locator(".bmesh-group-row").first();
  await expect(group).toBeVisible();
  await group.locator("[data-bmesh-group-checkbox]").click();
  await expect(page.locator(".bmesh-toolbar-selection")).toContainText("167 selected");
  await page.getByRole("button", { name: "Archive" }).click();
  await expect(dialog(page)).toContainText("167 rows selected");
  await answer(page, false);
  await expectNoViolations(page);

  await group.locator('[role="gridcell"]').last().click({ button: "right" });
  await menu(page)
    .getByRole("menuitem", { name: /^Show / })
    .click();
  await expect(group).toHaveAttribute("aria-expanded", "true");
});

test("works right to left", async ({ page }) => {
  await page.getByRole("combobox", { name: "Direction" }).selectOption("rtl");
  const account = cell(page, "0", "account");
  await account.click({ button: "right", position: { x: 20, y: 10 } });
  await expect(menu(page)).toBeVisible();
  await expect(menu(page)).toHaveCSS("direction", "rtl");
  // It opens to the left of the pointer, as a menu of a right-to-left page does.
  const pointer = (await account.boundingBox())!.x + 20;
  await expect
    .poll(async () => {
      const box = (await menu(page).boundingBox())!;
      return Math.abs(box.x + box.width - pointer);
    })
    .toBeLessThan(4);
  await page.keyboard.press("Escape");
  await expect(account).toBeFocused();
  await page.getByRole("button", { name: "Column menu: Account" }).click();
  await expect(page.getByRole("menu")).toHaveCSS("direction", "rtl");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Filter: Account" }).click();
  await expect(page.locator("[data-bmesh-column-filter-popover]")).toHaveCSS("direction", "rtl");
  await page.keyboard.press("Escape");
  await tick(page, "0");
  await page.getByRole("button", { name: "Archive" }).click();
  const box = (await dialog(page).boundingBox())!;
  const { width } = page.viewportSize()!;
  expect(Math.abs(box.x + box.width / 2 - width / 2)).toBeLessThan(2);
  await answer(page, true);
  await expect.poll(() => ran).toEqual(["Archiving 1 rows"]);
});

test("has no axe violations as it loads; a filter chip and the first tick find their room", async ({
  page,
}) => {
  const top = async () => (await page.locator("[data-bmesh-root]").boundingBox())!.y;
  const frame = (await page.locator(".examples-grid-frame").boundingBox())!;
  // Nothing filtered and nothing selected: only the line of the selection is above the grid.
  const room = (await page.locator(".bmesh-selection-room").boundingBox())!;
  expect((await top()) - frame.y).toBe(room.height);
  await expectNoViolations(page);
  await tick(page, "0");
  await expect(page.locator(".bmesh-select-all-banner")).toBeVisible();
  await expect(page.locator(".bmesh-bulk-toolbar")).toBeVisible();
  expect((await top()) - frame.y).toBe(room.height);
});
