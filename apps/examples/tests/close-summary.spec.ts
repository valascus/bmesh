/**
 * The Close summary reference page (master plan P9, R-PRO-44..48, §8.18). "Today" is fixed by the
 * browser's clock; the page reads it in the business time zone, Europe/London.
 */
import { readFile } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { exemptBodyScroller } from "./axe-exemption";

/** Wide and tall enough for every column and every row to be on screen. */
const ALL = { width: 1900, height: 2400 };
const TODAY = "2026-12-21T10:00:00Z";

interface Harness {
  closeLog: {
    queries: { filter?: unknown; sort?: unknown; groupBy?: unknown; search?: unknown }[];
    closed: string[][];
  };
}

const row = (page: Page, id: string) => page.locator(`[data-bmesh-row-id="${id}"]`);
const cell = (page: Page, id: string, column: string) =>
  row(page, id).locator(`[role="gridcell"][data-bmesh-column-id="${column}"]`);
const header = (page: Page, column: string) =>
  page.locator(`[role="columnheader"][data-bmesh-column-id="${column}"]`);
const rows = (page: Page) =>
  page.getByRole("grid", { name: "Accounts" }).locator("[data-bmesh-row-id]");
const bulk = (page: Page) => page.locator(".close-bulk");
const closeButton = (page: Page) => bulk(page).getByRole("button", { name: "Close", exact: true });
const chip = (page: Page) => page.getByRole("button", { name: /^Status(: .+)?$/ });
const summary = (page: Page) => page.getByRole("region", { name: "Active filters" });
const log = (page: Page) => page.evaluate(() => (window as unknown as Harness).closeLog);
const lastQuery = async (page: Page) => (await log(page)).queries.at(-1)!;

/** The ids of the rows on screen, top to bottom. */
const order = (page: Page) =>
  rows(page).evaluateAll((elements) =>
    elements
      .map((element) => ({
        id: element.getAttribute("data-bmesh-row-id")!,
        top: element.getBoundingClientRect().top,
      }))
      .sort((a, b) => a.top - b.top)
      .map(({ id }) => id),
  );

const open = async (page: Page, now: string = TODAY, size = ALL): Promise<void> => {
  await page.setViewportSize(size);
  await page.clock.setFixedTime(now);
  await page.goto("/?example=close-summary");
  await expect(row(page, "rec-0")).toBeVisible();
};

const COLUMNS = ["name", "gl", "match", "balance", "unexplained", "status", "signOff", "due"];
/** The words of a row, column by column, as a reader sees them. */
const words = async (page: Page, id: string): Promise<string[]> =>
  (await Promise.all(COLUMNS.slice(2).map((column) => cell(page, id, column).innerText()))).map(
    (text) => text.trim(),
  );

test("T-SUM-01: nine columns, Currency hidden, the name pinned and always shown", async ({
  page,
}) => {
  await open(page);
  const shown = await page
    .getByRole("columnheader")
    .evaluateAll((headers) =>
      headers.map((element) => element.getAttribute("data-bmesh-column-id")),
    );
  expect(shown).toEqual(["bmesh:selection", ...COLUMNS]);
  await expect(header(page, "match")).toContainText("Items in December 2026");
  await expect(header(page, "name")).toHaveAttribute("data-bmesh-reorder-zone", "visibleStart");
  await expect(header(page, "gl")).toHaveAttribute("data-bmesh-reorder-zone", "visibleMain");

  await page.getByRole("button", { name: "Columns", exact: true }).click();
  const chooser = page.getByRole("dialog");
  await expect(chooser.getByRole("checkbox")).toHaveCount(9);
  await expect(chooser.getByRole("checkbox", { name: "Currency" })).not.toBeChecked();
  await expect(chooser.getByRole("checkbox", { name: "Account" })).toBeDisabled();
  await expect(chooser.getByRole("checkbox", { name: "GL codes" })).toBeEnabled();
  // Hidden by its definition, so that is what "Reset columns" goes back to.
  await chooser.getByRole("checkbox", { name: "Currency" }).check();
  await expect(header(page, "currency")).toBeVisible();
  await chooser.getByRole("button", { name: "Reset columns" }).click();
  await expect(header(page, "currency")).toHaveCount(0);
  await page.keyboard.press("Escape");

  await header(page, "name").getByRole("button").last().click();
  await expect(page.getByRole("menuitem", { name: /Hide column/ })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
});

test("T-SUM-01: the name stays where it is when the columns scroll", async ({ page }) => {
  await open(page, TODAY, { width: 900, height: 900 });
  const x = async (column: string) => (await cell(page, "rec-0", column).boundingBox())!.x;
  const before = [await x("name"), await x("gl")];
  await cell(page, "rec-0", "gl").hover();
  await page.mouse.wheel(300, 0);
  await expect.poll(() => x("gl")).toBeLessThan(before[1]! - 100);
  expect(await x("name")).toBe(before[0]);
  expect(await page.evaluate(() => window.scrollX)).toBe(0);
});

test("T-PX-44 R-PRO-44: the Status chip writes the column filter", async ({ page }) => {
  await open(page);
  await expect(summary(page)).toHaveCount(0);
  const everything = await rows(page).count();
  await chip(page).click();
  const dialog = page.getByRole("dialog", { name: "Status" });
  await dialog.getByRole("checkbox", { name: "Approved" }).check();
  await dialog.getByRole("checkbox", { name: "Closed" }).check();
  await expect(chip(page)).toHaveText("Status: 2");

  await expect
    .poll(async () => JSON.stringify((await lastQuery(page)).filter))
    .toContain('"value":["approved","closed"]');
  await expect(cell(page, "case-approved", "status")).toHaveText("Approved");
  await expect(row(page, "case-returned")).toHaveCount(0);
  const statuses = await page
    .locator('[role="gridcell"][data-bmesh-column-id="status"]')
    .allInnerTexts();
  expect(new Set(statuses)).toEqual(new Set(["Approved", "Closed"]));
  await expect(page.locator(".bmesh-footer")).toContainText(String(statuses.length));
  await expect(summary(page)).toContainText("Status");
  await expect(summary(page)).toContainText("Approved, Closed");
  await page.keyboard.press("Escape");

  // The summary takes the filter away, and the chip follows.
  await summary(page)
    .getByRole("button", { name: /^Remove filter: Status/ })
    .click();
  await expect(chip(page)).toHaveText("Status");
  await expect(rows(page)).toHaveCount(everything);
});

test("T-PX-44 R-PRO-44: search is in the summary, and Clear filters takes all away", async ({
  page,
}) => {
  await open(page);
  const clear = page.getByRole("button", { name: "Clear filters" });
  await expect(clear).toHaveCount(0);
  await page.getByRole("searchbox").fill("safeguarding");
  await expect(rows(page)).toHaveCount(2);
  await expect(summary(page)).toContainText("Search “safeguarding”");
  await chip(page).click();
  await page.getByRole("checkbox", { name: "Open" }).check();
  await page.keyboard.press("Escape");
  await clear.click();
  await expect(summary(page)).toHaveCount(0);
  await expect(page.getByRole("searchbox")).toHaveValue("");
  await expect(chip(page)).toHaveText("Status");
  await expect(row(page, "rec-0")).toBeVisible();
  const query = await lastQuery(page);
  expect([query.filter, query.search]).toEqual([undefined, undefined]);
});

test("T-PX-44 R-PRO-44: rows group by status and currency only, with no + anywhere", async ({
  page,
}) => {
  await open(page);
  await expect(page.locator("[data-bmesh-column-insert-trigger]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Insert/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^(No filters|\d+ filters?)$/ })).toHaveCount(0);

  await page.getByRole("button", { name: "Group", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Group" });
  await expect(dialog.getByRole("listitem")).toHaveText(["Group by Status", "Group by Currency"], {
    ignoreCase: true,
  });
  await dialog.getByRole("button", { name: "Group by Currency" }).click();
  await expect.poll(async () => (await lastQuery(page)).groupBy).toEqual([{ field: "currency" }]);
  await expect(page.locator("[data-bmesh-group-toggle]").first()).toBeVisible();
  // One level, as in the prototype.
  await expect(dialog.getByRole("button", { name: /^Group by/ })).toHaveCount(0);
});

test("T-PX-44 R-PRO-44: density, bands and lines", async ({ page }) => {
  await open(page);
  const height = async () => (await row(page, "rec-0").boundingBox())!.height;
  await page.getByRole("button", { name: "Customise" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Compact" }).check();
  await expect.poll(height).toBe(28);
  await dialog.getByRole("radio", { name: "Spacious" }).check();
  await expect.poll(height).toBe(44);
  const style = () =>
    row(page, "rec-1")
      .locator('[data-bmesh-column-id="gl"]')
      .evaluate((element) => {
        const { borderInlineEndColor } = getComputedStyle(element);
        const { backgroundColor } = getComputedStyle(element.closest("[data-bmesh-row-id]")!);
        return { borderInlineEndColor, backgroundColor };
      });
  const before = await style();
  // As the prototype starts: no bands, a line between the rows and none between the columns.
  await expect(dialog.getByRole("checkbox", { name: /Banded/ })).not.toBeChecked();
  expect(before.borderInlineEndColor).toBe("rgba(0, 0, 0, 0)");
  await dialog.getByRole("radio", { name: "All" }).check();
  await expect
    .poll(async () => (await style()).borderInlineEndColor)
    .not.toBe(before.borderInlineEndColor);
  await dialog.getByRole("checkbox", { name: /Banded/ }).check();
  await expect.poll(async () => (await style()).backgroundColor).not.toBe(before.backgroundColor);
});

test("T-PX-49 R-PRO-49: the look goes along to the Items page and back", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Customise" }).click();
  await page.getByRole("dialog").getByRole("radio", { name: "Compact" }).check();
  await page.keyboard.press("Escape");
  const pages = page.getByRole("navigation", { name: "Reference pages" });
  await expect(pages.getByRole("link", { name: "Close summary" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await pages.getByRole("link", { name: "Items" }).click();
  const first = page.locator('.bmesh-viewport [data-bmesh-row-id]:has([role="gridcell"])').first();
  await expect(first).toBeVisible();
  expect((await first.boundingBox())!.height).toBe(28);
  await pages.getByRole("link", { name: "Close summary" }).click();
  await expect(row(page, "rec-0")).toBeVisible();
  expect((await row(page, "rec-0").boundingBox())!.height).toBe(28);
});

test("T-PX-44 in Firefox too: the Status chip with the keyboard gives the focus back", async ({
  page,
}) => {
  await open(page);
  await chip(page).focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Status" });
  await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("checkbox", { name: "Open" })).toBeFocused();
  await page.keyboard.press("Space");
  await expect(chip(page)).toHaveText("Status: Open");
  await expect(row(page, "case-approved")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(chip(page)).toBeFocused();
});

test("T-PX-44: Close takes approved accounts only", async ({ page }) => {
  await open(page);
  const tick = (id: string) => cell(page, id, "bmesh:selection").click();
  await expect(bulk(page)).toHaveCount(0);
  await tick("case-full");
  await expect(bulk(page)).toContainText("Ready to close for December 2026");
  await tick("case-returned");
  await expect(bulk(page)).toContainText("Only approved accounts can be closed");
  await expect(closeButton(page)).toBeDisabled();
  await expect(closeButton(page)).toHaveAccessibleDescription(
    "Only approved accounts can be closed",
  );
  await tick("case-returned");
  await tick("case-approved");
  await expect(closeButton(page)).toBeEnabled();
  await closeButton(page).click();

  await expect(page.getByRole("status").filter({ hasText: "closed" })).toHaveText(
    "2 accounts closed for December 2026",
  );
  expect((await log(page)).closed.map((ids) => [...ids].sort())).toEqual([
    ["case-approved", "case-full"],
  ]);
  await expect(cell(page, "case-full", "status")).toHaveText("Closed");
  await expect(cell(page, "case-returned", "status")).toHaveText("Open");
  await expect(bulk(page)).toHaveCount(0);
});

test("T-PX-44: Close after select all takes the filtered rows", async ({ page }) => {
  await open(page);
  await chip(page).click();
  await page.getByRole("dialog").getByRole("checkbox", { name: "Approved" }).check();
  await page.keyboard.press("Escape");
  await expect(row(page, "case-returned")).toHaveCount(0);
  const approved = await order(page);
  await page.locator('[role="columnheader"][data-bmesh-column-type="selection"]').click();
  await expect(closeButton(page)).toBeEnabled();
  await closeButton(page).click();
  await expect(page.getByRole("status").filter({ hasText: "closed" })).toContainText(
    `${approved.length} accounts closed`,
  );
  expect([...(await log(page)).closed[0]!].sort()).toEqual([...approved].sort());
  await expect(rows(page)).toHaveCount(0);
  // Every closed row left the filtered view: the focus stays in the grid.
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.closest('[role="grid"]') !== null))
    .toBe(true);
});

test("T-PX-44 in Firefox too: tick, Close and sort with the keyboard", async ({ page }) => {
  await open(page);
  await cell(page, "case-full", "name").click();
  await expect(bulk(page)).toHaveCount(0);
  await page.keyboard.press("Space");
  await expect(row(page, "case-full")).toHaveAttribute("aria-selected", "true");
  await closeButton(page).focus();
  await page.keyboard.press("Enter");
  await expect(cell(page, "case-full", "status")).toHaveText("Closed");
  await expect(bulk(page)).toHaveCount(0);
  // The button is gone with the bar: the focus is in the grid again, not on the page.
  await expect(cell(page, "case-full", "name")).toBeFocused();

  await header(page, "signOff").focus();
  await page.keyboard.press("Enter");
  await expect(header(page, "signOff")).toHaveAttribute("aria-sort", "ascending");
});

test("T-PX-45 R-PRO-45: the match bar draws the figures that the words say", async ({ page }) => {
  await open(page);
  const bar = cell(page, "case-full", "match").locator('[data-bmesh-finance-bar="segments"]');
  await expect(bar).toHaveAttribute("aria-hidden", "true");
  expect((await bar.boundingBox())!.width).toBe(80);
  expect((await bar.boundingBox())!.height).toBe(4);
  const grow = (id: string) =>
    cell(page, id, "match")
      .locator("[data-bmesh-finance-part]")
      .evaluateAll((parts) =>
        parts.map((part) => [
          part.getAttribute("data-bmesh-finance-part"),
          (part as HTMLElement).style.flexGrow,
        ]),
      );
  expect(await grow("case-overdue")).toEqual([
    ["auto", "180"],
    ["manual", "10"],
    ["tagged", "4"],
    ["untagged", "6"],
  ]);
  // 18 of 4000 is a third of a pixel: it is still seen.
  const manual = cell(page, "rec-4", "match").locator('[data-bmesh-finance-part="manual"]');
  expect((await manual.boundingBox())!.width).toBeGreaterThanOrEqual(2);
  // The words are the whole name of the cell: the bar adds nothing to it.
  await expect(cell(page, "case-overdue", "match")).toHaveAccessibleName(
    "95% matched · 6 untagged · 4 tagged",
  );
});

test("T-PX-45 R-PRO-45: the match column sorts by the exact share, and nothing comes last", async ({
  page,
}) => {
  await open(page);
  await expect(cell(page, "rec-4", "match")).toHaveText(">99% matched · 2 untagged");
  await expect(cell(page, "case-almost", "match")).toHaveText(">99% matched · 1 untagged");
  const noFigure = [
    "rec-7",
    "rec-9",
    "rec-15",
    "rec-22",
    "case-empty",
    "case-preparing",
    "case-failed",
    "case-no-checkpoint",
    "case-missing",
  ];
  const sort = header(page, "match").getByText("Items in December 2026", { exact: true });
  await sort.click();
  await expect(header(page, "match")).toHaveAttribute("aria-sort", "ascending");
  const up = await order(page);
  // 99.5%, then 99.95%, then 100%: the floored words cannot tell the first two apart.
  expect(up.indexOf("case-almost")).toBeLessThan(up.indexOf("rec-4"));
  expect(up.indexOf("rec-4")).toBeLessThan(up.indexOf("case-full"));
  expect(up.slice(-noFigure.length).sort()).toEqual([...noFigure].sort());
  await sort.click();
  await expect(header(page, "match")).toHaveAttribute("aria-sort", "descending");
  const down = await order(page);
  expect(down.indexOf("rec-4")).toBeLessThan(down.indexOf("case-almost"));
  expect(down.slice(-noFigure.length).sort()).toEqual([...noFigure].sort());
});

test("T-PX-46 R-PRO-46: Sign-off sorts by the steps signed, no workflow last", async ({ page }) => {
  await open(page);
  const sort = header(page, "signOff").getByText("Sign-off", { exact: true });
  await sort.click();
  await expect(header(page, "signOff")).toHaveAttribute("aria-sort", "ascending");
  const up = await order(page);
  expect(up.indexOf("case-returned")).toBeLessThan(up.indexOf("case-empty"));
  expect(up.indexOf("case-empty")).toBeLessThan(up.indexOf("case-full"));
  const none = ["case-no-workflow", "rec-11"];
  expect(up.slice(-2).sort()).toEqual(none);
  await sort.click();
  await expect(header(page, "signOff")).toHaveAttribute("aria-sort", "descending");
  expect((await order(page)).slice(-2).sort()).toEqual(none);
});

test("T-PX-45 R-PRO-45: an export has the words of the match and sign-off cells", async ({
  page,
}) => {
  await open(page);
  await page.getByRole("button", { name: "Export" }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: /CSV/ }).click();
  const csv = await readFile(await (await download).path(), "utf8");
  const lines = csv.split("\r\n");
  expect(lines[0]).toContain("Items in December 2026");
  const line = (name: string) => lines.find((text) => text.startsWith(`${name},`));
  expect(line("Case: Overdue")).toBe(
    "Case: Overdue,9999 Test cases,95% matched · 6 untagged · 4 tagged,0.00,0.00,GBP,Open,Overdue,2026-12-15",
  );
  expect(line("Case: Preparing")).toBe(
    "Case: Preparing,9999 Test cases,Preparing…,,,GBP,Open,Not started,2027-01-08",
  );
});

test("T-PX-46 R-PRO-46: the step bar and the sign-off words", async ({ page }) => {
  await open(page);
  const steps = (id: string) =>
    cell(page, id, "signOff")
      .locator("[data-bmesh-finance-step]")
      .evaluateAll((elements) =>
        elements.map((element) => element.getAttribute("data-bmesh-finance-step")),
      );
  await expect(cell(page, "case-empty", "signOff")).toHaveText("Step 2 of 2 · Approver");
  expect(await steps("case-empty")).toEqual(["done", "current"]);
  await expect(cell(page, "case-full", "signOff")).toHaveText("Step 2 of 2");
  expect(await steps("case-full")).toEqual(["done", "done"]);
  await expect(cell(page, "case-returned", "signOff")).toHaveText("Returned to preparer");
  expect(await steps("case-returned")).toEqual(["pending", "pending", "pending"]);
  await expect(cell(page, "case-no-workflow", "signOff")).toHaveText("No sign-off workflow");
  expect(await steps("case-no-workflow")).toEqual([]);
  await expect(
    cell(page, "case-empty", "signOff").locator('[data-bmesh-finance-bar="steps"]'),
  ).toHaveAttribute("aria-hidden", "true");
});

test.describe("a browser far from the business time zone", () => {
  test.use({ timezoneId: "Pacific/Auckland" });

  test("T-PX-46 R-PRO-46: Due counts the day in London, not the browser's", async ({ page }) => {
    // 22:00 on 15 December in London; already the 16th in Auckland.
    await open(page, "2026-12-15T22:00:00Z");
    await expect(cell(page, "case-overdue", "due")).toHaveText("15/12/2026");
    await expect(cell(page, "case-overdue", "signOff")).toHaveText("Not started");
  });
});

test("T-PX-46 R-PRO-46: at midnight the day's rows turn overdue, with no request", async ({
  page,
}) => {
  await page.setViewportSize(ALL);
  await page.clock.install({ time: "2026-12-15T23:58:00Z" });
  await page.goto("/?example=close-summary");
  const due = cell(page, "case-overdue", "due");
  await expect(due).toHaveText("15/12/2026");
  await expect(cell(page, "case-overdue", "signOff")).toHaveText("Not started");
  await expect(due.locator('[data-bmesh-cell-tone="warning"]')).toHaveCount(0);
  const asked = (await log(page)).queries.length;

  await page.clock.fastForward("03:00");
  await expect(due).toHaveText("Overdue · 15/12/2026");
  await expect(cell(page, "case-overdue", "signOff")).toHaveText("Overdue");
  await expect(due.locator('[data-bmesh-cell-tone="warning"]')).toHaveCount(1);
  await expect(cell(page, "case-no-workflow", "due")).toHaveText("–");
  expect((await log(page)).queries.length).toBe(asked);
});

test("T-SUM-09 T-PX-47 R-PRO-47: every edge case, in its words and figures", async ({ page }) => {
  await open(page);
  const cases = [
    "empty",
    "full",
    "almost",
    "preparing",
    "failed",
    "no-checkpoint",
    "missing",
    "no-workflow",
    "returned",
    "overdue",
    "closed",
    "approved",
  ];
  const seen: Record<string, string> = {};
  for (const name of cases) seen[name] = (await words(page, `case-${name}`)).join(" | ");
  const usual = "95% matched · 6 untagged · 4 tagged";
  const amounts = "£1,250.50 | \u2212£12.40";
  const running = "Step 2 of 2 · Approver | 08/01/2027";
  const waiting = "– | – | Open | Not started | 08/01/2027";
  expect(seen).toEqual({
    empty: `No items in the period | ${amounts} | Under review | ${running}`,
    full: `100% matched | ${amounts} | Approved | Step 2 of 2 | –`,
    almost: `>99% matched · 1 untagged | ${amounts} | Under review | ${running}`,
    preparing: `Preparing… | ${waiting}`,
    failed: `Couldn’t be prepared | ${waiting}`,
    "no-checkpoint": `No period-end checkpoint | ${waiting}`,
    missing: `Not prepared | ${waiting}`,
    "no-workflow": `${usual} | ${amounts} | Open | No sign-off workflow | –`,
    returned: `${usual} | ${amounts} | Open | Returned to preparer | 08/01/2027`,
    overdue: `${usual} | £0.00 | £0.00 | Open | Overdue | Overdue · 15/12/2026`,
    closed: `${usual} | ${amounts} | Closed | Step 2 of 2 | –`,
    approved: `${usual} | JP¥1,500,000 | JP¥0 | Approved | Step 2 of 2 | –`,
  });
  // Without figures there is no bar.
  for (const name of ["empty", "preparing", "failed", "no-checkpoint", "missing"]) {
    await expect(
      cell(page, `case-${name}`, "match").locator("[data-bmesh-finance-bar]"),
    ).toHaveCount(0);
  }
});

test("T-SUM-09 T-PX-47: the generated rows that the prototype's table names", async ({ page }) => {
  await open(page);
  await expect(cell(page, "rec-2", "match")).toHaveText("100% matched");
  await expect(cell(page, "rec-2", "status")).toHaveText("Approved");
  await expect(cell(page, "rec-4", "status")).toHaveText("Closed");
  await expect(cell(page, "rec-7", "match")).toHaveText("Preparing…");
  await expect(cell(page, "rec-9", "match")).toHaveText("No items in the period");
  await expect(cell(page, "rec-11", "signOff")).toHaveText("No sign-off workflow");
  await expect(cell(page, "rec-13", "signOff")).toHaveText("Returned to preparer");
  await expect(cell(page, "rec-15", "match")).toHaveText("Couldn’t be prepared");
  await expect(cell(page, "rec-22", "match")).toHaveText("No period-end checkpoint");
  for (const id of ["rec-16", "rec-21", "rec-26"]) {
    await expect(cell(page, id, "due")).toHaveText("Overdue · 15/12/2026");
  }
  await expect(cell(page, "rec-7", "due")).toHaveText("10/01/2027");
  await expect(cell(page, "rec-7", "balance")).toHaveText("–");
});

test("T-PX-48 T-A11Y-06 R-PRO-48: the two legends have their own names", async ({ page }) => {
  await open(page);
  await expect(
    page.getByRole("list", { name: "Key to the match bar" }).getByRole("listitem"),
  ).toHaveText(["Auto-matched", "Manually matched", "Tagged", "Untagged"]);
  await expect(
    page.getByRole("list", { name: "Key to the sign-off steps" }).getByRole("listitem"),
  ).toHaveText(["Signed", "Awaiting", "Not reached"]);
});

for (const theme of ["light", "dark"]) {
  test(`T-A11Y-06: axe finds nothing, ${theme}`, async ({ page }) => {
    await open(page, TODAY, { width: 1280, height: 800 });
    await page.getByLabel("Theme").selectOption(theme);
    const check = async () => {
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(exemptBodyScroller(violations)).toEqual([]);
    };
    await check();
    // With a filter, a selection and the chip open.
    await cell(page, "rec-0", "bmesh:selection").click();
    await page.getByRole("searchbox").fill("a");
    await expect(summary(page)).toBeVisible();
    await expect(bulk(page)).toBeVisible();
    await check();
    await chip(page).click();
    await expect(page.getByRole("dialog", { name: "Status" })).toBeVisible();
    await check();
  });
}
