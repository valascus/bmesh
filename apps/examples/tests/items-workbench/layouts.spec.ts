/** Standard, Split and Stack, and linked tables (R-PRO-29 to R-PRO-31) on the Items page. */
import { expect, test, type Page } from "@playwright/test";
import {
  asked,
  cell,
  choose,
  forget,
  header,
  headers,
  inDialog,
  items,
  open,
  openLayout,
  paneOf,
  panel,
  rows,
  SELECTION,
  settle,
  sortBy,
  toolbar,
  viewport,
  type PaneKind,
} from "./page";

const layout = (page: Page, name: "Standard" | "Split" | "Stack") =>
  page.getByRole("radio", { name }).check();
const link = (page: Page) => page.getByRole("checkbox", { name: "Link tables" });
const left = (page: Page, pane: PaneKind) => viewport(page, pane).evaluate((el) => el.scrollLeft);
const COMMON = ["status", "notes", "transactionDate", "description", "reference", "amount"];
/** The order of the columns that both sides have, also of those that are scrolled out. */
const order = (page: Page, pane: PaneKind): Promise<string[]> =>
  page.evaluate((kind) => {
    type Layout = Record<"visibleStart" | "visibleMain", { id: string }[]>;
    type Api = { getSnapshot(): { columnLayout: Layout } };
    const { apis } = (window as unknown as { itemsWorkbench: { apis: Record<string, Api> } })
      .itemsWorkbench;
    const { visibleStart, visibleMain } = apis[kind]!.getSnapshot().columnLayout;
    return [...visibleStart, ...visibleMain].map(({ id }) => id);
  }, pane);

test("T-PX-29 R-PRO-29: each layout asks once for its lists, and never again", async ({ page }) => {
  await open(page);
  await settle(page);
  expect((await asked(page)).sort()).toEqual(["standard/rows/aux:totals", "standard/rows/initial"]);
  await forget(page);
  await openLayout(page, "Split");
  await settle(page);
  expect((await asked(page)).sort()).toEqual([
    "bank/rows/aux:totals",
    "bank/rows/initial",
    "ledger/rows/aux:totals",
    "ledger/rows/initial",
  ]);
  await forget(page);
  for (const name of ["Stack", "Split", "Standard", "Stack", "Standard"] as const) {
    await layout(page, name);
    await expect(rows(page, name === "Standard" ? "standard" : "bank").first()).toBeVisible();
  }
  await settle(page);
  expect(await asked(page)).toEqual([]);
});

test("T-PX-29 R-PRO-29: Split stands side by side and Stack one above the other", async ({
  page,
}) => {
  await open(page);
  const boxes = async () => [
    (await paneOf(page, "bank").boundingBox())!,
    (await paneOf(page, "ledger").boundingBox())!,
  ];
  await openLayout(page, "Split");
  let [bank, ledger] = await boxes();
  expect(ledger!.x).toBeGreaterThanOrEqual(bank!.x + bank!.width);
  expect(Math.abs(ledger!.width - bank!.width)).toBeLessThanOrEqual(1);
  await openLayout(page, "Stack");
  [bank, ledger] = await boxes();
  expect(ledger!.y).toBeGreaterThanOrEqual(bank!.y + bank!.height);
  expect(ledger!.x).toBe(bank!.x);
  // Each side has its own rows and its own columns.
  const all = await items(page);
  for (const [pane, side, own] of [
    ["bank", "Bank", "counterparty"],
    ["ledger", "Ledger", "glCode"],
  ] as const) {
    await expect(paneOf(page, pane).locator(".bmesh-totals")).toContainText(
      `Total, ${all.filter((i) => i.side === side).length.toLocaleString("en-GB")} items`,
    );
    expect(await order(page, pane)).toContain(own);
  }
});

test("T-PX-29 R-PRO-29: sort, filter, selection and place of each list are its own, and are kept", async ({
  page,
}) => {
  await open(page);
  await viewport(page).evaluate((el) => el.scrollTo(0, 1_800));
  await expect.poll(() => viewport(page).evaluate((el) => el.scrollTop)).toBe(1_800);
  await openLayout(page, "Split");
  await sortBy(page, "reference", { pane: "bank" });
  await inDialog(
    page,
    /^Status/,
    (d) => d.getByLabel("Matched", { exact: true }).check(),
    "ledger",
  );
  await expect(header(page, "reference", "bank")).toHaveAttribute("aria-sort", "ascending");
  await expect(header(page, "reference", "ledger")).toHaveAttribute("aria-sort", "none");
  await expect(paneOf(page, "bank").locator(".iw-chips")).toHaveCount(0);
  const first = (await rows(page, "bank").first().getAttribute("data-bmesh-row-id"))!;
  await cell(page, first, SELECTION, "bank").click();

  await layout(page, "Standard");
  await expect(rows(page).first()).toBeVisible();
  await expect(page.locator(".iw-bulk"), "nothing is selected in this list").toHaveCount(0);
  await expect(header(page, "transactionDate")).toHaveAttribute("aria-sort", "descending");
  await expect.poll(() => viewport(page).evaluate((el) => el.scrollTop)).toBe(1_800);
  await layout(page, "Split");
  await expect(header(page, "reference", "bank")).toHaveAttribute("aria-sort", "ascending");
  await expect(cell(page, first, SELECTION, "bank").getByRole("checkbox")).toBeChecked();
  await expect(page.locator(".iw-bulk")).toContainText("1 item selected");
});

test("T-PX-29 R-PRO-29: a search on one side leaves the other alone", async ({ page }) => {
  await open(page);
  await openLayout(page, "Split");
  await settle(page);
  await forget(page);
  await page.evaluate(() => {
    const w = window as unknown as { changes: number };
    w.changes = 0;
    new MutationObserver((records) => (w.changes += records.length)).observe(
      document.querySelector('section[aria-label="Ledger items"]')!,
      { subtree: true, childList: true, attributes: true, characterData: true },
    );
  });
  await toolbar(page, "bank").getByRole("searchbox").fill("osprey");
  await settle(page);
  expect((await asked(page)).every((r) => r.startsWith("bank/"))).toBe(true);
  expect(await page.evaluate(() => (window as unknown as { changes: number }).changes)).toBe(0);
});

test("T-PX-30 R-PRO-30: linking copies the columns of the bank, and then the last change", async ({
  page,
}) => {
  await open(page);
  await expect(link(page), "one list has nothing to link").toHaveCount(0);
  await openLayout(page, "Split");
  await choose(page, "Notes", "Hide column", "bank");
  await choose(page, "Status", "Move right", "ledger");
  await expect.poll(() => order(page, "ledger")).toContain("notes");
  await forget(page);
  await link(page).check();
  await expect.poll(async () => (await order(page, "ledger")).includes("notes")).toBe(false);
  const shared = async (pane: PaneKind) =>
    (await order(page, pane)).filter((id) => COMMON.includes(id));
  expect(await shared("ledger")).toEqual(await shared("bank"));
  // The columns of one side only stand after the shared ones.
  expect((await order(page, "ledger")).slice(-3)).toEqual(["glCode", "period", "journal"]);

  await choose(page, "Status", "Move right", "ledger");
  await expect.poll(async () => (await shared("bank"))[1]).toBe("status");
  await choose(page, "Transaction Date", "Pin start", "bank");
  await expect.poll(async () => (await headers(page, "ledger"))[1]).toBe("transactionDate");
  await inDialog(
    page,
    "Columns",
    async (d) => {
      await expect(d.locator('[data-bmesh-chooser-item="amount"]')).toContainText("(linked)");
      await expect(d.locator('[data-bmesh-chooser-item="counterparty"]')).not.toContainText(
        "(linked)",
      );
    },
    "bank",
  );
  await settle(page);
  expect(await asked(page)).toEqual([]);

  // Never linked: what each side shows of its rows.
  await sortBy(page, "status", { pane: "bank" });
  await expect(header(page, "status", "bank")).toHaveAttribute("aria-sort", "ascending");
  await expect(header(page, "status", "ledger")).toHaveAttribute("aria-sort", "none");

  await link(page).uncheck();
  await choose(page, "Status", "Hide column", "bank");
  await expect(header(page, "status", "bank")).toHaveCount(0);
  await settle(page);
  await expect(header(page, "status", "ledger")).toHaveCount(1);
});

test("T-PX-31 R-PRO-31: linked lists scroll sideways together, each on its own row", async ({
  page,
}) => {
  await open(page);
  await openLayout(page, "Split");
  await viewport(page, "bank").evaluate((el) => el.scrollTo(120, 0));
  await settle(page);
  expect(await left(page, "ledger"), "not before they are linked").toBe(0);
  await link(page).check();
  await expect.poll(() => left(page, "ledger")).toBe(120);
  await forget(page);
  await viewport(page, "ledger").evaluate((el) => el.scrollTo(300, 720));
  await expect.poll(() => left(page, "bank")).toBe(300);
  await settle(page);
  expect(await viewport(page, "bank").evaluate((el) => el.scrollTop)).toBe(0);
  expect((await asked(page)).filter((r) => r.startsWith("bank/"))).toEqual([]);
  // Stacked lists are linked the same way.
  await openLayout(page, "Stack");
  await viewport(page, "bank").evaluate((el) => el.scrollTo(40, 0));
  await expect.poll(() => left(page, "ledger")).toBe(40);
});

test("T-PX-29 R-PRO-29: one row is open for the page, whichever list it is in", async ({
  page,
}) => {
  await open(page);
  await openLayout(page, "Split");
  const id = async (pane: PaneKind) =>
    (await rows(page, pane).nth(2).getAttribute("data-bmesh-row-id"))!;
  const [bank, ledger] = [await id("bank"), await id("ledger")];
  await cell(page, bank, "transactionDate", "bank").click();
  await expect(panel(page)).toContainText("Bank Reference");
  await cell(page, ledger, "transactionDate", "ledger").click();
  await expect(panel(page)).toContainText("GL Code");
  await expect(page.locator('.bmesh-row[aria-current="true"]')).toHaveCount(1);
});
