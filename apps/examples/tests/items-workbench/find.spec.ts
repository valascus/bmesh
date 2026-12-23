/** Sorting, search and filters (R-PRO-33 to R-PRO-36, R-PRO-39, R-PRO-40) on the Items page. */
import { expect, test, type Page } from "@playwright/test";
import {
  asked,
  dialog,
  forget,
  header,
  items,
  open,
  paneOf,
  rows,
  settle,
  sortBy,
  texts,
  toolbar,
  viewport,
} from "./page";

const chips = (page: Page) => page.locator(".iw-chips li");
const total = (page: Page) => paneOf(page).locator(".bmesh-totals");
const openFilters = (page: Page) =>
  toolbar(page)
    .getByRole("button", { name: /^Filters/ })
    .click();
const addFilter = async (page: Page, column: string): Promise<void> => {
  await openFilters(page);
  await dialog(page).getByLabel("Add filter").selectOption({ label: column });
};
const count = (n: number): RegExp => new RegExp(`Total, ${n.toLocaleString("en-GB")} items?`);

test("T-PX-33 R-PRO-33: a header goes up, down and off; empty values are last both ways", async ({
  page,
}) => {
  await open(page);
  // The page's own order: the newest first.
  await expect(header(page, "transactionDate")).toHaveAttribute("aria-sort", "descending");
  await forget(page);
  await sortBy(page, "reference");
  await expect(header(page, "reference")).toHaveAttribute("aria-sort", "ascending");
  await expect(header(page, "transactionDate")).toHaveAttribute("aria-sort", "none");
  await expect
    .poll(async () => (await texts(page, "reference")).slice(0, 2))
    .toEqual(["TX-100000", "TX-100000"]);
  await sortBy(page, "reference");
  await expect(header(page, "reference")).toHaveAttribute("aria-sort", "descending");
  await sortBy(page, "reference");
  await expect(header(page, "reference")).toHaveAttribute("aria-sort", "none");
  await settle(page);
  // One request for each order; the sums of the same items are not asked for again.
  expect(await asked(page)).toEqual(Array(3).fill("standard/rows/query-changed"));

  // Case ID: 200 of 4,500 items have one.
  await viewport(page).evaluate((el) => el.scrollTo(900, 0));
  await expect(header(page, "caseId")).toBeVisible();
  for (const order of ["ascending", "descending"]) {
    await sortBy(page, "caseId");
    await expect(header(page, "caseId")).toHaveAttribute("aria-sort", order);
    await expect.poll(async () => (await texts(page, "caseId"))[0]).toMatch(/^CASE-\d+$/);
  }
});

test("T-PX-34 R-PRO-34: Shift adds a column; numbers show only when there are several", async ({
  page,
}) => {
  await open(page);
  const numbers = paneOf(page).locator(".bmesh-header-sort-index");
  await sortBy(page, "currency");
  await expect(header(page, "currency")).toHaveAttribute("aria-sort", "ascending");
  await expect(numbers, "one column needs no number").toHaveCount(0);
  await sortBy(page, "reference", { shift: true });
  await expect(numbers).toHaveText(["2", "1"]);
  await expect(header(page, "currency").locator(".bmesh-header-sort-index")).toHaveText("1");

  const all = [...(await items(page))].sort(
    (a, b) =>
      a.currency.localeCompare(b.currency) ||
      a.reference.localeCompare(b.reference) ||
      a.id.localeCompare(b.id),
  );
  await expect
    .poll(async () => (await texts(page, "reference")).slice(0, 5))
    .toEqual(all.slice(0, 5).map((i) => i.reference));

  // The menu sorts by its column alone.
  await header(page, "account").getByRole("button", { name: "Column menu: Account" }).click();
  await page.getByRole("menuitem", { name: "Sort descending" }).click();
  await expect(header(page, "account")).toHaveAttribute("aria-sort", "descending");
  await expect(header(page, "currency")).toHaveAttribute("aria-sort", "none");
  await expect(numbers).toHaveCount(0);
});

test("T-PX-35 R-PRO-35: typing is one request, and hidden columns are searched too", async ({
  page,
}) => {
  await open(page);
  const all = await items(page);
  await forget(page);
  const search = toolbar(page).getByRole("searchbox");
  await search.pressSequentially("osPREY tool", { delay: 40 });
  const found = all.filter((i) =>
    [i.description, i.counterparty ?? ""].some((t) => t.toLowerCase().includes("osprey tool")),
  );
  await expect(total(page)).toContainText(count(found.length));
  await settle(page);
  expect(await asked(page)).toEqual(["standard/rows/query-changed", "standard/rows/aux:totals"]);

  // "Matching Rule" is hidden: searching it finds the items, and showing it asks for nothing.
  await search.fill("many to one");
  const byRule = all.filter((i) => i.matchingRule?.includes("Many to one"));
  await expect(total(page)).toContainText(count(byRule.length));
  await settle(page);
  await forget(page);
  await toolbar(page).getByRole("button", { name: "Columns" }).click();
  await dialog(page).getByRole("checkbox", { name: "Matching Rule" }).check();
  await page.keyboard.press("Escape");
  await settle(page);
  expect(await asked(page)).toEqual([]);

  // Clear filters ends the search as well.
  await toolbar(page).getByRole("button", { name: "Clear filters" }).click();
  await expect(search).toHaveValue("");
  await expect(total(page)).toContainText(count(all.length));
});

test("T-PX-36 R-PRO-36: a set, a range, days and a text, each with its chip", async ({ page }) => {
  await open(page);
  const all = await items(page);
  await toolbar(page)
    .getByRole("button", { name: /^Status/ })
    .click();
  await dialog(page).getByLabel("Outstanding", { exact: true }).check();
  await dialog(page).getByLabel("Outstanding, case").check();
  await page.keyboard.press("Escape");
  await expect(chips(page)).toHaveText([/^Status: Outstanding, Outstanding, case/]);
  // The header says it too, and shows it without a pointer.
  const menu = header(page, "status").getByRole("button", {
    name: "Column menu: Status, filtered",
  });
  await expect(menu).toBeVisible();
  await expect(menu.locator("..")).toHaveCSS("opacity", "1");
  let left = all.filter((i) => ["outstanding", "case"].includes(i.status));
  await expect(total(page)).toContainText(count(left.length));

  // Both ends belong to the range.
  await addFilter(page, "Amount");
  await dialog(page).getByLabel("Amount from").fill("1000");
  await dialog(page).getByLabel("Amount to").fill("5000.5");
  await page.keyboard.press("Escape");
  left = left.filter((i) => Number(i.amount) >= 1000 && Number(i.amount) <= 5000.5);
  await expect(chips(page).nth(1)).toHaveText(/^Amount: from 1000 to 5000\.5/);
  await expect(total(page)).toContainText(count(left.length));

  // One end is enough.
  await addFilter(page, "Transaction Date");
  await dialog(page).getByLabel("Transaction Date from").fill("2026-12-01");
  await page.keyboard.press("Escape");
  left = left.filter((i) => i.transactionDate >= "2026-12-01");
  await expect(chips(page).nth(2)).toHaveText(/^Transaction Date: from 01\/12\/2026/);
  await expect(total(page)).toContainText(count(left.length));

  // A column that is hidden filters too, and shows its chip.
  await addFilter(page, "Counterparty");
  await dialog(page).getByLabel("Counterparty contains").fill("OSPREY");
  await page.keyboard.press("Escape");
  left = left.filter((i) => i.counterparty?.includes("Osprey"));
  expect(left.length).toBeGreaterThan(0);
  await expect(chips(page).nth(3)).toHaveText(/^Counterparty contains “OSPREY”/);
  await expect(total(page)).toContainText(count(left.length));

  await page.getByRole("button", { name: "Clear filter on Amount" }).click();
  await expect(chips(page)).toHaveCount(3);
  await toolbar(page).getByRole("button", { name: "Clear filters" }).click();
  await expect(chips(page)).toHaveCount(0);
  await expect(total(page)).toContainText(count(all.length));
});

test("T-PX-36 R-PRO-36: a range the wrong way round is refused with words, and asks nothing", async ({
  page,
}) => {
  await open(page);
  await addFilter(page, "Transaction Date");
  await dialog(page).getByLabel("Transaction Date from").fill("2026-12-01");
  await settle(page);
  await forget(page);
  await dialog(page).getByLabel("Transaction Date to").fill("2026-11-01");
  await expect(dialog(page).getByRole("alert")).toHaveText("From must be before To");
  await settle(page);
  expect(await asked(page)).toEqual([]);
});

test("T-PX-39 R-PRO-39: there are no pages: the list counts everything and scrolls to its end", async ({
  page,
}) => {
  await open(page);
  const all = await items(page);
  await expect(total(page)).toContainText(count(all.length));
  await expect(paneOf(page).getByRole("treegrid")).toHaveAttribute(
    "aria-rowcount",
    // The header and the totals are rows too.
    String(all.length + 2),
  );
  await expect(page.getByRole("button", { name: /next|previous|page/i })).toHaveCount(0);
  await viewport(page).evaluate((el) => el.scrollTo(0, el.scrollHeight));
  const last = [...all].sort((a, b) =>
    a.transactionDate < b.transactionDate
      ? 1
      : a.transactionDate > b.transactionDate
        ? -1
        : a.id < b.id
          ? -1
          : 1,
  )[all.length - 1]!;
  await expect(viewport(page).locator(`[data-bmesh-row-id="${last.id}"]`)).toBeVisible();
});

test("T-PX-40 R-PRO-40: while the server answers the old rows stay, dimmed; the last query wins", async ({
  page,
}) => {
  await open(page, { latency: 500 });
  const grid = paneOf(page).getByRole("treegrid");
  await viewport(page).evaluate((el) => el.scrollTo(0, 360));
  const before = await rows(page).count();
  await forget(page);
  await sortBy(page, "reference");
  await expect(grid).toHaveAttribute("aria-busy", "true");
  expect(await rows(page).count()).toBeGreaterThanOrEqual(before - 1);
  await expect(header(page, "reference"), "the header is ahead").toHaveAttribute(
    "aria-sort",
    "ascending",
  );
  // Another query before the first was answered.
  await sortBy(page, "reference");
  await expect(grid).not.toHaveAttribute("aria-busy", "true");
  await expect.poll(async () => (await texts(page, "reference"))[0]).toMatch(/^TX-18/);
  expect((await asked(page)).filter((r) => r.includes("query-changed"))).toHaveLength(2);
});

/** The rows that a reader sees: the ones inside the edges of the list. */
const inView = (page: Page) =>
  viewport(page).evaluate((el) => {
    const box = el.getBoundingClientRect();
    return [...el.querySelectorAll<HTMLElement>("[data-bmesh-row-id]")]
      .map((r) => ({ id: r.dataset.bmeshRowId, top: r.getBoundingClientRect().top - box.top }))
      .filter((r) => r.top >= 0 && r.top < box.height - 36)
      .sort((x, y) => x.top - y.top);
  });
const scrollTop = (page: Page) => viewport(page).evaluate((el) => el.scrollTop);

test("T-PX-40 R-PRO-40: another query starts at its top with one request; the old rows stay in place until then", async ({
  page,
}) => {
  await open(page, { latency: 500 });
  await viewport(page).evaluate((el) => el.scrollTo(0, 3600));
  await settle(page);
  await expect(paneOf(page).getByRole("treegrid")).not.toHaveAttribute("aria-busy", "true");
  await settle(page);
  const before = await inView(page);
  await forget(page);
  await sortBy(page, "reference");
  await expect.poll(() => scrollTop(page)).toBe(0);
  expect(await inView(page), "nothing jumps while the server is asked").toEqual(before);
  await expect.poll(async () => (await texts(page, "reference"))[0]).toBe("TX-100000");
  await settle(page);
  expect(await scrollTop(page)).toBe(0);
  const rowsAsked = (await asked(page)).filter((r) => r.includes("/rows/"));
  expect(rowsAsked, "the place of before is not read").toEqual(["standard/rows/query-changed"]);

  // A filter does the same; a refresh of the list keeps the place.
  await viewport(page).evaluate((el) => el.scrollTo(0, 3600));
  await settle(page);
  await toolbar(page).getByRole("searchbox").fill("fee");
  await expect.poll(() => scrollTop(page)).toBe(0);
});

test("T-PX-40 R-PRO-40: a focused cell stays in the list when the query changes, in Firefox too", async ({
  page,
}) => {
  await open(page);
  await viewport(page).evaluate((el) => el.scrollTo(0, 3600));
  await settle(page);
  const [, , third] = await inView(page);
  await viewport(page)
    .locator(`[data-bmesh-row-id="${third!.id}"] [data-bmesh-column-id="reference"]`)
    .click();
  await page.keyboard.press("Escape");
  const focused = () =>
    page.evaluate(() => {
      const cell = document.activeElement?.closest('[role="gridcell"]');
      const list = cell?.closest(".bmesh-viewport")?.getBoundingClientRect();
      const box = cell?.getBoundingClientRect();
      return {
        column: cell?.getAttribute("data-bmesh-column-id"),
        isInView: !!box && !!list && box.top >= list.top - 1 && box.bottom <= list.bottom + 1,
      };
    });
  await page.evaluate(() => {
    const { apis } = (
      window as unknown as {
        itemsWorkbench: { apis: { standard: { setSort(sort: unknown): void } } };
      }
    ).itemsWorkbench;
    apis.standard.setSort([{ field: "reference", direction: "asc" }]);
  });
  await expect.poll(async () => (await texts(page, "reference"))[0]).toBe("TX-100000");
  await expect.poll(focused).toEqual({ column: "reference", isInView: true });
  expect(await scrollTop(page)).toBe(0);
  await page.keyboard.press("ArrowDown");
  expect(await focused()).toEqual({ column: "reference", isInView: true });
});
