/** Creating items (R-PRO-15 to R-PRO-17) on the Items page. */
import { expect, test, type Page } from "@playwright/test";
import {
  asked,
  cell,
  footer,
  forget,
  header,
  items,
  open,
  openLayout,
  paneOf,
  rows,
  settle,
  sortBy,
  toast,
  toolbar,
  viewport,
  type PaneKind,
} from "./page";

const add = (page: Page, pane: PaneKind = "standard") =>
  toolbar(page, pane).getByRole("button", { name: "New item" });
const drafts = (page: Page, pane: PaneKind = "standard") =>
  paneOf(page, pane).locator("[data-bmesh-draft-id]");
/** The field of a column in the n-th new item. */
const field = (page: Page, column: string, n = 0, pane: PaneKind = "standard") =>
  drafts(page, pane).nth(n).locator(`[data-bmesh-draft-field="${column}"]`);
const bar = (page: Page) => page.getByRole("region", { name: /^New / });
const paste = (page: Page, text: string): Promise<void> =>
  page.evaluate((value) => {
    const data = new DataTransfer();
    data.setData("text/plain", value);
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
    // Firefox leaves the data of an event that a script made empty.
    Object.defineProperty(event, "clipboardData", { value: data });
    document.activeElement!.dispatchEvent(event);
  }, text);
/** From the side on: side, date, description, reference, amount, currency, account. */
const LINE = ["Bank", "03/12/2026", "Rent", "NEW-1", "(1,250.50)", "gbp", "Suspense"];

test("T-PX-15 R-PRO-15: new items stand above the list, in every state of it, in Firefox too", async ({
  page,
}) => {
  await open(page);
  await expect(bar(page)).toHaveCount(0);
  const total = await footer(page).innerText();
  await add(page).click();
  await expect(drafts(page)).toHaveCount(1);
  await expect(bar(page)).toContainText("1 new item, not created yet");
  await expect(bar(page)).toContainText("Enter at least one item to create.");
  // The keyboard is in its first field.
  await expect
    .poll(() => page.evaluate(() => !!document.activeElement?.closest(".bmesh-drafts")))
    .toBe(true);
  await field(page, "description").fill("Rent");
  await page.keyboard.press("Alt+Shift+Enter");
  await expect(drafts(page)).toHaveCount(2);
  await expect(field(page, "description", 1)).toHaveValue("Rent");
  await page.keyboard.press("Alt+Shift+Backspace");
  await expect(drafts(page)).toHaveCount(1);
  await expect(footer(page)).toHaveText(total, { useInnerText: true });

  // A search without a match leaves it, and so does a sort.
  await toolbar(page).getByRole("searchbox").fill("no such item");
  await expect(page.getByText("No items match")).toBeVisible();
  await expect(field(page, "description")).toHaveValue("Rent");

  // Discard asks, as there is something to lose; "Keep" keeps, and the focus goes back.
  await bar(page).getByRole("button", { name: "Discard" }).click();
  await expect(bar(page).getByRole("button", { name: "Keep" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(bar(page).getByRole("button", { name: "Discard" })).toBeFocused();
  await expect(drafts(page)).toHaveCount(1);
  await page.keyboard.press("Enter");
  await bar(page).getByRole("group").getByRole("button", { name: "Discard" }).click();
  await expect(drafts(page)).toHaveCount(0);
  await expect(bar(page)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.activeElement !== document.body)).toBe(true);
});

test("T-PX-15 R-PRO-15: a hidden column that an item needs shows meanwhile, and the view stays as it was", async ({
  page,
}) => {
  await open(page);
  await paneOf(page).getByRole("button", { name: "Column menu: Account", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Hide/ }).click();
  await expect(header(page, "account")).toHaveCount(0);
  const stored = () => page.evaluate(() => localStorage.getItem("bmesh-items-workbench"));
  await settle(page);
  const before = await stored();
  await add(page).click();
  await expect(header(page, "account")).toBeAttached();
  await expect(bar(page)).toContainText("Account is shown while you create items.");
  await settle(page);
  expect(await stored()).toBe(before);
  await bar(page).getByRole("button", { name: "Discard" }).click();
  await expect(header(page, "account")).toHaveCount(0);
});

test("T-PX-15 R-PRO-15: each side has its own new items, and knows its side", async ({ page }) => {
  await open(page);
  await openLayout(page, "Split");
  await add(page, "bank").click();
  await field(page, "reference", 0, "bank").fill("ONLY-BANK");
  await expect(drafts(page, "bank")).toHaveCount(1);
  await expect(drafts(page, "ledger")).toHaveCount(0);
  await expect(bar(page)).toHaveAccessibleName("New bank items");
  // Another layout and back: what was typed is still there.
  await page.getByRole("radio", { name: "Standard" }).check();
  await expect(rows(page).first()).toBeVisible();
  await expect(drafts(page)).toHaveCount(0);
  await page.getByRole("radio", { name: "Split" }).check();
  await expect(field(page, "reference", 0, "bank")).toHaveValue("ONLY-BANK");
});

test("T-PX-16 R-PRO-16: rows of a sheet go over the fields and the items below, in Firefox too", async ({
  page,
}) => {
  await open(page);
  await add(page).click();
  await field(page, "side").focus();
  const second = ["ledger", "2026-12-04", "Rates", "NEW-2", "−12.00", "EUR", "suspense"];
  await paste(page, `${LINE.join("\t")}\r\n${second.join("\t")}\r\n\r\n`);
  await expect(drafts(page)).toHaveCount(2);
  await expect(field(page, "reference", 0)).toHaveValue("NEW-1");
  await expect(field(page, "reference", 1)).toHaveValue("NEW-2");
  await expect(bar(page)).toContainText("Total EUR −12.00, GBP −1,250.50");
  await expect(bar(page).getByRole("button", { name: "Create 2 items" })).toBeVisible();
  // At most 500 rows.
  await field(page, "description").focus();
  await paste(page, Array.from({ length: 600 }, (_, i) => `Row ${i}\tR-${i}`).join("\n"));
  await expect(bar(page)).toContainText("500 new items, not created yet");
  await expect(field(page, "description", 1)).toHaveValue("Row 1");
});

test("T-PX-17 R-PRO-17: nothing is created while an item is wrong; then they stand on top", async ({
  page,
}) => {
  await open(page);
  await add(page).click();
  await field(page, "side").focus();
  await paste(
    page,
    [LINE, ["Bank", "", "No date", "NEW-2", "5", "GBP", "Suspense"]]
      .map((r) => r.join("\t"))
      .join("\n"),
  );
  await forget(page);
  await bar(page).getByRole("button", { name: "Create 2 items" }).click();
  await expect(toast(page)).toHaveText("1 new item needs fixing before it can be created");
  await expect(field(page, "transactionDate", 1)).toBeFocused();
  await expect(field(page, "transactionDate", 1)).toHaveAttribute("aria-invalid", "true");
  expect(await asked(page)).toEqual([]);

  await field(page, "transactionDate", 1).fill("2026-12-04");
  await bar(page).getByRole("button", { name: "Create 2 items" }).click();
  await expect(toast(page)).toHaveText("2 items created");
  await expect(drafts(page)).toHaveCount(0);
  const made = (await items(page)).filter((i) => i.reference.startsWith("NEW-"));
  expect(
    made.map(({ reference, amount, transactionDate }) => [reference, amount, transactionDate]),
  ).toEqual([
    ["NEW-1", "-1250.50", "2026-12-03"],
    ["NEW-2", "5", "2026-12-04"],
  ]);
  for (const { id } of made) await expect(cell(page, id, "reference")).toBeVisible();
  await expect(viewport(page).locator(".bmesh-row-created")).toHaveCount(2);
  // Until the next query: a sort puts them where they belong.
  await sortBy(page, "reference");
  await expect(viewport(page).locator(".bmesh-row-created")).toHaveCount(0);
});

test("T-PX-17 R-PRO-17: what the server refuses stays with its words; what the filter hides is counted", async ({
  page,
}) => {
  await open(page);
  const taken = (await items(page)).find((i) => i.side === "Bank" && i.currency === "GBP")!;
  await toolbar(page).getByRole("searchbox").fill("rent");
  await settle(page);
  await add(page).click();
  await field(page, "side").focus();
  const twice = ["Bank", "2026-12-04", "Again", taken.reference, taken.amount, "GBP", "Suspense"];
  const unseen = ["Bank", "2026-12-04", "Other", "NEW-3", "7", "GBP", "Suspense"];
  await paste(page, [LINE, twice, unseen].map((r) => r.join("\t")).join("\n"));
  await bar(page).getByRole("button", { name: "Create 3 items" }).click();
  await expect(toast(page)).toHaveText(
    "2 items created. 1 item could not be. 1 is hidden by the search or filters",
  );
  await expect(drafts(page)).toHaveCount(1);
  await expect(field(page, "reference")).toHaveValue(taken.reference);
  await expect(field(page, "reference")).toHaveAccessibleDescription(
    /There is an item like this already/,
  );
});
