import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { exemptBodyScroller } from "./axe-exemption";

const footer = (page: Page) => page.locator(".bmesh-footer");
const total = (page: Page, column: string) => page.locator(`[data-bmesh-total="${column}"]`);
const lines = (page: Page, column: string) => total(page, column).locator("> div");
const status = (page: Page) => page.getByLabel("Status", { exact: true });

const account = (page: Page) => page.getByRole("combobox", { name: /^Account/ });

const open = async (page: Page): Promise<void> => {
  await page.goto("/?example=totals");
  await expect(status(page)).toHaveText("ready, 1 requests for totals");
};

/** How far the sum is from the cells of its column, in px, at both edges. */
const offBy = (page: Page, column: string): Promise<number> =>
  page.evaluate((id) => {
    const cell = document.querySelector(`[data-bmesh-row-id="1"] [data-bmesh-column-id="${id}"]`)!;
    const sum = document.querySelector(`[data-bmesh-total="${id}"]`)!;
    const [a, b] = [cell.getBoundingClientRect(), sum.getBoundingClientRect()];
    return Math.max(Math.abs(a.left - b.left), Math.abs(a.right - b.right));
  }, column);

test("T-AG-01 one line per currency, exact, at the bottom and under its column", async ({
  page,
}) => {
  await open(page);
  await expect(page.locator(".bmesh-totals-label")).toHaveText("Total, 300 items");
  await expect(lines(page, "amount")).toHaveText([
    /^EUR 1\d\d,\d{3}\.\d\d$/,
    /^GBP /,
    /^JPY [\d,]+$/,
  ]);
  await expect(lines(page, "fee")).toHaveText(["EUR 0.10", "GBP 0.10", "JPY 10"]);
  expect(await offBy(page, "amount")).toBeLessThan(1);
  expect(await offBy(page, "fee")).toBeLessThan(1);

  // All three lines are inside the grid, below the rows.
  const [grid, row, body] = await Promise.all([
    page.locator(".bmesh").boundingBox(),
    footer(page).boundingBox(),
    page.locator(".bmesh-viewport").boundingBox(),
  ]);
  expect(row!.y + row!.height).toBeLessThanOrEqual(grid!.y + grid!.height + 1);
  expect(row!.y).toBeGreaterThanOrEqual(body!.y + body!.height - 1);
  expect(row!.height).toBeGreaterThan(40);

  // It follows a sideways scroll, and the label stays, over what goes under it.
  await page.locator(".bmesh-viewport").evaluate((element) => (element.scrollLeft = 260));
  await expect.poll(() => offBy(page, "amount")).toBeLessThan(1);
  const label = await page.locator(".bmesh-totals-label").boundingBox();
  expect(Math.abs(label!.x - grid!.x)).toBeLessThan(3);

  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(exemptBodyScroller(violations)).toEqual([]);
  // T-ST-04 dimmed rows and sums can still be read (WCAG 1.4.3), in both themes.
  for (const theme of ["Light", "Dark"]) {
    await page.getByLabel("Theme").selectOption({ label: theme });
    await page.evaluate(() => {
      for (const part of document.querySelectorAll(".bmesh, .bmesh-totals")) {
        part.setAttribute("data-bmesh-stale", "");
      }
    });
    await page.waitForTimeout(300);
    const dimmed = await new AxeBuilder({ page })
      .include(".bmesh")
      .withRules(["color-contrast"])
      .analyze();
    expect(dimmed.violations).toEqual([]);
    expect(dimmed.passes.flatMap(({ nodes }) => nodes).length).toBeGreaterThan(20);
  }
  await expect(page.locator(".bmesh")).toHaveAttribute("aria-rowcount", "302");
  await expect(footer(page)).toHaveAttribute("aria-rowindex", "302");
});

test("T-AG-01 under its column from right to left too", async ({ page }) => {
  await open(page);
  await page.evaluate(() => document.querySelector(".examples-shell")!.setAttribute("dir", "rtl"));
  await expect.poll(() => offBy(page, "amount")).toBeLessThan(1);
  await page.locator(".bmesh-viewport").evaluate((element) => (element.scrollLeft = -200));
  await expect.poll(() => offBy(page, "amount")).toBeLessThan(1);
});

test("T-CP-42 the compositor moves the totals; without its animation the script does", async ({
  page,
}) => {
  const scroll = (left: number) =>
    page.locator(".bmesh-viewport").evaluate((element, to) => (element.scrollLeft = to), left);
  const written = (): Promise<string> =>
    page
      .locator(".bmesh-totals")
      .evaluate((element) => element.style.getPropertyValue("--bmesh-scroll-x"));
  await open(page);
  await scroll(200);
  await expect.poll(() => offBy(page, "amount")).toBeLessThan(1);
  expect(await written(), "no script write in a scroll frame").toBe("0px");

  await open(page);
  await page.addStyleTag({
    content: ".bmesh .bmesh-totals .bmesh-row-strip { animation: none !important }",
  });
  await scroll(200);
  await expect.poll(written).toBe("-200px");
  expect(await offBy(page, "amount")).toBeLessThan(1);
});

test("T-AG-04 T-AG-09 T-AG-10 one request for another question, none for another look", async ({
  page,
}) => {
  await open(page);
  // Sort, scroll, hide, show, group: the same rows.
  await page.getByRole("columnheader", { name: /Reference/ }).click();
  await page.locator(".bmesh-viewport").evaluate((element) => (element.scrollTop = 4_000));
  await page.getByRole("checkbox", { name: "Fee" }).click();
  await expect(total(page, "fee")).toHaveCount(0);
  await page.getByRole("checkbox", { name: "Fee" }).click();
  await expect(lines(page, "fee")).toHaveCount(3);
  await page.getByRole("checkbox", { name: "Group by account" }).click();
  await expect(page.locator(".bmesh-group-aggregation").first()).toContainText(
    /EUR .*, GBP .*, JPY/,
  );
  // They do not fit: one line, and all of them in the tooltip.
  const subtotal = page.locator(".bmesh-group-aggregation").first();
  await expect(subtotal).toHaveCSS("text-overflow", "ellipsis");
  await expect(subtotal).toHaveCSS("white-space", "nowrap");
  await subtotal.hover();
  await expect(page.locator(".bmesh-truncation-tooltip")).toHaveText(
    /^EUR .*, GBP .*, JPY [\d,]+$/,
  );
  await page.waitForTimeout(300);
  await expect(status(page)).toHaveText("ready, 1 requests for totals");
  await page.getByRole("checkbox", { name: "Group by account" }).click();
  // The flat list is there, at its top, before anybody watches the row of the totals.
  await expect(page.locator(".bmesh-group-row")).toHaveCount(0);
  await expect(page.locator(".bmesh")).toHaveAttribute("aria-rowcount", "302");
  await expect(page.locator(".bmesh-row").first()).toBeVisible();
  await page.waitForTimeout(300);

  // Another filter: the old sums are dimmed until the new ones are here.
  await page.evaluate(() => {
    const row = document.querySelector(".bmesh-footer")!;
    const seen: string[] = ((window as unknown as { seen: string[] }).seen = []);
    new MutationObserver(() => {
      const label = document.querySelector(".bmesh-totals-label")?.textContent;
      seen.push(`${label} ${row.hasAttribute("data-bmesh-stale") ? "old" : "right"}`);
    }).observe(row, { attributes: true, childList: true, characterData: true, subtree: true });
  });
  await account(page).selectOption("Acme");
  await expect(page.locator(".bmesh-totals-label")).toHaveText("Total, 102 items");
  await expect(status(page)).toHaveText("ready, 2 requests for totals");
  const seen = await page.evaluate(() => (window as unknown as { seen: string[] }).seen);
  expect(seen[0]).toBe("Total, 300 items old");
  expect(seen.at(-1)).toBe("Total, 102 items right");
  expect(new Set(seen).size).toBe(2);

  // Nothing found: no totals, and Clear filters brings them back.
  await account(page).selectOption("Nobody");
  await expect(page.locator('[data-bmesh-state="no-results"]')).toBeVisible();
  await expect(footer(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(page.locator(".bmesh-totals-label")).toHaveText("Total, 300 items");
});

test("T-AG-09 a failure is said, and tried again with the keyboard; the rows stay", async ({
  page,
}) => {
  await open(page);
  await page.getByRole("checkbox", { name: "Totals fail" }).check();
  await account(page).selectOption("Bolt");
  await expect(footer(page).getByRole("alert")).toHaveText("The totals could not be loaded.");
  await expect(page.locator("[data-bmesh-row-id]").first()).toBeVisible();
  await expect(page.locator('[data-bmesh-state="error"]')).toHaveCount(0);
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(exemptBodyScroller(violations)).toEqual([]);

  await page.getByRole("checkbox", { name: "Totals fail" }).uncheck();
  // From the header the arrow goes to it, as to every error row of the grid.
  await page.getByRole("columnheader", { name: /Account/ }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(footer(page).getByRole("gridcell")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(lines(page, "amount")).toHaveCount(3);
  await expect(status(page)).toHaveText("ready, 3 requests for totals");
});

test("T-AG-09 held updates are in the sums when they are in the list", async ({ page }) => {
  await open(page);
  await page.getByRole("checkbox", { name: "Hold updates" }).check();
  const before = await lines(page, "amount").allTextContents();
  // A change within a second after a read could be one that its answer has already.
  await page.waitForTimeout(1_100);
  await page.getByRole("button", { name: "Change an amount" }).click();
  await expect(page.getByRole("button", { name: "Show 1 updates" })).toBeEnabled();
  await page.waitForTimeout(700);
  expect(await lines(page, "amount").allTextContents()).toEqual(before);
  await expect(status(page)).toHaveText("ready, 1 requests for totals");
  await page.getByRole("button", { name: "Show 1 updates" }).click();
  await expect(lines(page, "amount").first()).toHaveText(/^EUR 1,\d{3},\d{3}\.\d\d$/);
  await expect(status(page)).toHaveText("ready, 2 requests for totals");
});
