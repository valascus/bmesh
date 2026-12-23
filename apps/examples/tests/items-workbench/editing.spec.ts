/** Saving cells (R-PRO-05 to R-PRO-09) on the Items page. */
import { expect, test, type Page } from "@playwright/test";
import {
  asked,
  cell,
  dialog,
  forget,
  items,
  open,
  openLayout,
  panel,
  row,
  rows,
  settle,
  toast,
  toolbar,
  viewport,
  type PaneKind,
  type TestItem,
} from "./page";

/** The first drawn item for which `test` holds. */
const find = async (
  page: Page,
  test: (item: TestItem) => boolean,
  pane: PaneKind = "standard",
): Promise<TestItem> => {
  const all = new Map((await items(page)).map((item) => [item.id, item]));
  const ids = await rows(page, pane).evaluateAll((r) =>
    r.map((e) => e.getAttribute("data-bmesh-row-id")!),
  );
  return ids.map((id) => all.get(id)!).find((item) => item && test(item))!;
};
const isOpen = (item: TestItem): boolean => item.status === "outstanding";
const itemNow = async (page: Page, id: string): Promise<TestItem> =>
  (await items(page)).find((item) => item.id === id)!;
const editor = (page: Page, column: string, name: string) =>
  page.getByRole("textbox", { name: `${column} of ${name}` });
/** The server answers after twice this. */
const SLOW = 400;

test("T-PX-05 R-PRO-05: F2, Enter and a double click edit one cell at a time, in Firefox too", async ({
  page,
}) => {
  await open(page);
  const item = await find(page, isOpen);
  await cell(page, item.id, "description").click();
  await page.keyboard.press("F2");
  const field = editor(page, "Description", item.reference);
  await expect(field).toBeFocused();
  // It begins with the value as it is.
  await expect(field).toHaveValue(item.description);
  await page.keyboard.press("Escape");
  await expect(field).toHaveCount(0);
  await expect(cell(page, item.id, "description")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(field).toBeFocused();
  await cell(page, item.id, "amount").dblclick();
  await expect(editor(page, "Amount", item.reference)).toHaveValue(item.amount);
  await expect(field).toHaveCount(0);
  // Another column is not for editing: Enter opens the item.
  await page.keyboard.press("Escape");
  await panel(page).getByRole("button", { name: "Close" }).click();
  await expect(panel(page)).toHaveCount(0);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await expect(panel(page)).toBeVisible();
  await expect(page.locator("[data-bmesh-editor]")).toHaveCount(0);
});

test("T-PX-05 R-PRO-05: a matched item cannot be edited, and the page says so", async ({
  page,
}) => {
  await open(page);
  const locked = await find(page, (item) => item.status === "matched");
  await cell(page, locked.id, "description").click();
  await page.keyboard.press("F2");
  await expect(toast(page)).toHaveText("A matched item cannot be edited");
  await expect(page.locator("[data-bmesh-editor]")).toHaveCount(0);
  // A line of a split item has no editor either.
  const split = (await items(page)).find((item) => item.childCount > 0)!;
  await toolbar(page).getByRole("searchbox").fill(split.reference);
  await expect.poll(() => rows(page).count()).toBeLessThan(3);
  const lines = viewport(page).locator("[data-bmesh-row-id]").filter({ hasText: "Line 1 of" });
  await row(page, split.id).locator("[data-bmesh-tree-toggle]").click();
  await lines.locator('[data-bmesh-column-id="description"]').dblclick();
  await expect(page.locator("[data-bmesh-editor]")).toHaveCount(0);
});

test("T-PX-06 R-PRO-06: Enter saves, Escape does not, Tab goes on to the next cell, in Firefox too", async ({
  page,
}) => {
  await open(page);
  const item = await find(page, isOpen);
  await cell(page, item.id, "description").click();
  await page.keyboard.press("F2");
  const field = editor(page, "Description", item.reference);
  await field.fill("Corrected by hand");
  await page.keyboard.press("Tab");
  await expect(editor(page, "Reference", item.reference)).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(field).toBeFocused();
  await field.fill("This is not saved");
  await page.keyboard.press("Escape");
  await expect(cell(page, item.id, "description")).toHaveText("Corrected by hand");
  await expect(cell(page, item.id, "description")).toBeFocused();
  await expect
    .poll(async () => (await itemNow(page, item.id)).description)
    .toBe("Corrected by hand");
  // The keys of the grid belong to the field while it is open.
  await page.keyboard.press("F2");
  await page.keyboard.press("Home");
  await page.keyboard.press("Space");
  await expect(field).toBeFocused();
  await expect(cell(page, item.id, "bmesh:selection").getByRole("checkbox")).not.toBeChecked();
});

test("T-PX-07 R-PRO-07: an amount has the decimals of its currency, and a text at most 120 characters", async ({
  page,
}) => {
  await open(page);
  const item = await find(page, (i) => isOpen(i) && i.currency !== "JPY");
  await cell(page, item.id, "amount").click();
  await page.keyboard.press("F2");
  const amount = editor(page, "Amount", item.reference);
  await amount.fill("12.345");
  await page.keyboard.press("Enter");
  await expect(amount).toBeFocused();
  await expect(amount).toHaveAttribute("aria-invalid", "true");
  await expect(amount).toHaveAccessibleDescription(/Enter a number with up to two decimal places/);
  await page.keyboard.type("6");
  await expect(amount).not.toHaveAttribute("aria-invalid", "true");
  await page.keyboard.press("Escape");

  await cell(page, item.id, "description").click();
  await page.keyboard.press("F2");
  await editor(page, "Description", item.reference).fill("x".repeat(121));
  await page.keyboard.press("Enter");
  await expect(editor(page, "Description", item.reference)).toHaveAccessibleDescription(
    /Use 120 characters or fewer/,
  );
  expect((await asked(page)).filter((r) => r.includes("/edit/"))).toEqual([]);

  // Yen have none.
  await page.keyboard.press("Escape");
  await toolbar(page).getByRole("searchbox").fill("JPY");
  await expect.poll(async () => (await find(page, () => true))?.currency).toBe("JPY");
  await settle(page);
  const yen = await find(page, isOpen);
  await cell(page, yen.id, "amount").click();
  await page.keyboard.press("F2");
  await editor(page, "Amount", yen.reference).fill("12.5");
  await page.keyboard.press("Enter");
  await expect(editor(page, "Amount", yen.reference)).toHaveAccessibleDescription(
    /Enter a whole number/,
  );
});

test("T-PX-08 R-PRO-08: the new value waits in its cell, and the same value is not saved", async ({
  page,
}) => {
  await open(page, { latency: SLOW });
  const item = await find(page, (i) => isOpen(i) && i.currency !== "JPY");
  await forget(page);
  const amount = cell(page, item.id, "amount");
  await amount.click();
  await page.keyboard.press("F2");
  // The same amount in other words.
  await editor(page, "Amount", item.reference).fill(`${item.amount}000`.replace(/0+$/, ""));
  await page.keyboard.press("Enter");
  await settle(page);
  expect((await asked(page)).filter((r) => r.includes("/edit/"))).toEqual([]);

  await page.keyboard.press("F2");
  await editor(page, "Amount", item.reference).fill("1234.5");
  await page.keyboard.press("Enter");
  await expect(amount).toContainText("1,234.50");
  await expect(page.locator('[aria-busy="true"]').filter({ hasText: "1,234.50" })).toHaveCount(1);
  await expect.poll(async () => (await itemNow(page, item.id)).amount).toBe("1234.5");
  await expect(page.locator('[aria-busy="true"]').filter({ hasText: "1,234.50" })).toHaveCount(0);
  // One save, and no rows are read for it. The user's own change is no news to this list.
  expect((await asked(page)).filter((r) => !r.includes("aux:") && !r.includes("summary"))).toEqual([
    `page/edit/${item.id}/amount`,
  ]);
  await expect(page.locator(".iw-banner")).toHaveCount(0);
});

test("T-PX-08 R-PRO-08: a save that fails keeps the value and says why; the next one goes", async ({
  page,
}) => {
  await open(page);
  const item = await find(page, isOpen);
  const description = cell(page, item.id, "description");
  await description.click();
  await page.keyboard.press("F2");
  // Somebody matches it meanwhile, which waits behind the banner here: the server refuses.
  await page.evaluate((id) => {
    type Harness = {
      itemsWorkbench: { server: { act(k: string, t: object): Promise<unknown> } };
    };
    return (window as unknown as Harness).itemsWorkbench.server.act("match", { ids: [id] });
  }, item.id);
  await editor(page, "Description", item.reference).fill("Too late");
  await page.keyboard.press("Enter");
  await expect(description).toContainText("Too late");
  await expect(page.getByText("This item was matched meanwhile.").first()).toBeAttached();
  expect((await itemNow(page, item.id)).description).toBe(item.description);
  // Escape on the cell gives the value of the list back.
  await description.focus();
  await page.keyboard.press("Escape");
  await expect(description).toHaveText(item.description);
});

test("T-PX-09 R-PRO-09: a saved item stays where it is, also when it does not match any more", async ({
  page,
}) => {
  await open(page);
  const item = await find(page, isOpen);
  await toolbar(page)
    .getByRole("button", { name: /^Filters/ })
    .click();
  await dialog(page).getByLabel("Add filter").selectOption({ label: "Description" });
  await dialog(page).getByRole("textbox").fill(item.description.slice(0, 6));
  await page.keyboard.press("Escape");
  await settle(page);
  const target = await find(page, isOpen);
  const at = async () =>
    (
      await rows(page).evaluateAll((r) => r.map((e) => e.getAttribute("data-bmesh-row-id")))
    ).indexOf(target.id);
  const index = await at();
  await forget(page);
  await cell(page, target.id, "description").click();
  await page.keyboard.press("F2");
  await editor(page, "Description", target.reference).fill("Something else");
  await page.keyboard.press("Enter");
  await expect
    .poll(async () => (await itemNow(page, target.id)).description)
    .toBe("Something else");
  await settle(page);
  expect(await at()).toBe(index);
  await expect(cell(page, target.id, "description")).toBeFocused();
  await expect(page.getByText("Item no longer matches the filter").first()).toBeAttached();
  expect(
    (await asked(page)).filter((r) => r.startsWith("standard/rows") && !r.includes("aux:")),
  ).toEqual([]);
});

test("T-PX-05 R-PRO-05: each list of a layout saves its own cells", async ({ page }) => {
  await open(page);
  await openLayout(page, "Split");
  const item = await find(page, isOpen, "ledger");
  // The panel of a click covers a part of this list: the keyboard has the cell all the same.
  await cell(page, item.id, "notes", "ledger").click();
  await panel(page).getByRole("button", { name: "Close" }).click();
  await expect(cell(page, item.id, "notes", "ledger")).toBeFocused();
  for (let i = 0; i < 2; i += 1) await page.keyboard.press("ArrowRight");
  await page.keyboard.press("F2");
  await editor(page, "Description", item.reference).fill("From the ledger");
  await page.keyboard.press("Enter");
  await expect(cell(page, item.id, "description", "ledger")).toHaveText("From the ledger");
  await expect.poll(async () => (await itemNow(page, item.id)).description).toBe("From the ledger");
});
