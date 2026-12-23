/** Header, pins, density, totals, groups, columns and lines (R-PRO-19 to R-PRO-23, -25 to -28) on the Items page. */
import { expect, test, type Page } from "@playwright/test";
import {
  asked,
  bulkBar,
  cell,
  choose,
  dialog,
  firstVisible,
  forget,
  header,
  headers,
  inDialog,
  items,
  open,
  paneOf,
  panel,
  row,
  rows,
  SELECTION,
  settle,
  sum,
  texts,
  toast,
  toolbar,
  viewport,
  type TestItem,
} from "./page";

const total = (page: Page) => paneOf(page).locator(".bmesh-totals");
const totalOf = (page: Page) => total(page).locator('[data-bmesh-total="amount"]');
const groups = (page: Page) => viewport(page).locator(".bmesh-group-row");
const group = (page: Page, value: string) =>
  groups(page).filter({ has: page.getByText(value, { exact: true }).or(page.getByText(value)) });
const groupBy = (page: Page, column: string) =>
  inDialog(page, /^Group/, (d) => d.getByRole("button", { name: `Group by ${column}` }).click());
/** "EUR 1,000.00" for each currency, by code. */
const sums = (of: readonly TestItem[]): string[] =>
  [...new Set(of.map((i) => i.currency))]
    .sort()
    .map((c) => `${c} ${sum(of.filter((i) => i.currency === c).map((i) => i.amount))}`);

test("T-PX-19 R-PRO-19: the header and the stale banner stay in place, both ways", async ({
  page,
}) => {
  await open(page);
  await page.getByRole("button", { name: "Somebody matches items" }).click();
  const banner = page.locator(".bmesh-banner-row");
  await expect(banner).toBeVisible();
  const places = async () => ({
    header: await paneOf(page).locator(".bmesh-header").boundingBox(),
    banner: await banner.boundingBox(),
  });
  const before = await places();
  expect(Math.abs(before.banner!.y - before.header!.y - before.header!.height)).toBeLessThanOrEqual(
    1,
  );
  await viewport(page).evaluate((el) => el.scrollTo(200, 9_000));
  await expect.poll(() => viewport(page).evaluate((el) => el.scrollLeft)).toBe(200);
  expect(await places()).toEqual(before);
});

test("T-PX-20 R-PRO-20: a pinned column stands after the checkboxes; the actions stay last", async ({
  page,
}) => {
  await open(page);
  expect((await headers(page))[0]).toBe(SELECTION);
  await forget(page);
  await choose(page, "Reference", "Pin start");
  await expect
    .poll(async () => (await headers(page)).slice(0, 2))
    .toEqual([SELECTION, "reference"]);
  const x = async () => (await header(page, "reference").boundingBox())!.x;
  const before = await x();
  await viewport(page).evaluate((el) => el.scrollTo(200, 0));
  await expect.poll(() => viewport(page).evaluate((el) => el.scrollLeft)).toBe(200);
  expect(await x()).toBe(before);
  const actions = (await header(page, "actions").boundingBox())!;
  const grid = (await paneOf(page).getByRole("treegrid").boundingBox())!;
  expect(actions.x + actions.width).toBeGreaterThan(grid.x + grid.width - 25);
  await choose(page, "Reference", "Unpin");
  await expect.poll(async () => (await headers(page))[1]).not.toBe("reference");
  await settle(page);
  expect(await asked(page)).toEqual([]);
});

test("T-PX-20 R-PRO-20: the pinned columns have an edge, also in the look without lines between columns", async ({
  page,
}) => {
  await open(page);
  const edges = () =>
    rows(page)
      .nth(2)
      .evaluate((element) => {
        const end = getComputedStyle(element.querySelector(".bmesh-pane-end")!).boxShadow;
        const last = element.querySelector(".bmesh-pane-start")!.lastElementChild!;
        return [end, getComputedStyle(last).borderInlineEndColor];
      });
  const [end, start] = await edges();
  expect(end).toMatch(/^rgb\(\d+, \d+, \d+\) -1px 0px 0px 0px$/);
  expect(start).not.toBe("rgba(0, 0, 0, 0)");
  await inDialog(page, "Customise", (d) => d.getByLabel("None").check());
  expect(await edges()).toEqual([end, start]);
});

test("T-PX-25 R-PRO-25: a title has the width of its column until its controls show", async ({
  page,
}) => {
  await open(page);
  const cut = () =>
    paneOf(page)
      .locator('[role="columnheader"] .bmesh-header-cell-label')
      .evaluateAll((labels) =>
        labels.filter((l) => l.scrollWidth > l.clientWidth).map((l) => l.textContent),
      );
  await page.mouse.move(0, 0);
  expect(await cut(), "every title is whole, at the widths of the prototype").toEqual([]);
  const height = (await header(page, "notes").boundingBox())!.height;
  await header(page, "notes").hover();
  const label = (await header(page, "notes").locator(".bmesh-header-cell-label").boundingBox())!;
  const menu = page.getByRole("button", { name: "Column menu: Notes", exact: true });
  expect((await menu.boundingBox())!.x, "beside the title").toBeGreaterThanOrEqual(
    label.x + label.width - 1,
  );
  expect((await header(page, "notes").boundingBox())!.height).toBe(height);
});

test("T-PX-21 R-PRO-21: at every row height the texts, the statuses and the checkboxes stand on one line", async ({
  page,
}) => {
  await open(page);
  /** How far the middles of a row's cells are from the middle of its checkbox, in px. */
  const off = () =>
    rows(page)
      .nth(2)
      .evaluate((element) => {
        const middle = ({ top, bottom }: DOMRect): number => (top + bottom) / 2;
        const box = middle(element.querySelector("input")!.getBoundingClientRect());
        return ["status", "transactionDate", "description", "amount"].map((id) => {
          const range = document.createRange();
          range.selectNodeContents(element.querySelector(`[data-bmesh-column-id="${id}"]`)!);
          return Math.abs(middle(range.getBoundingClientRect()) - box);
        });
      });
  for (const name of ["Compact", "Spacious", "Standard"]) {
    await inDialog(page, "Customise", (d) => d.getByLabel(name).check());
    await expect.poll(async () => Math.max(...(await off())), name).toBeLessThanOrEqual(1);
  }
});

test("T-PX-21 R-PRO-21: row heights, bands and lines hold for all lists, and ask for nothing", async ({
  page,
}) => {
  await open(page);
  await viewport(page).evaluate((el) => el.scrollTo(0, 100 * 36));
  await settle(page);
  const first = (await firstVisible(page))!;
  await forget(page);
  const height = async () => (await row(page, first).boundingBox())!.height;
  for (const [name, px, head] of [
    ["Compact", 28, 32],
    ["Spacious", 44, 36],
    ["Standard", 36, 36],
  ] as const) {
    await inDialog(page, "Customise", (d) => d.getByLabel(name).check());
    await expect.poll(height).toBe(px);
    expect(await firstVisible(page), "the first row stays").toBe(first);
    await expect(header(page, "amount")).toHaveCSS("height", `${head}px`);
  }
  const root = paneOf(page).locator(".bmesh-root");
  await inDialog(page, "Customise", async (d) => {
    await d.getByLabel("Banded rows").check();
    await d.getByLabel("All", { exact: true }).check();
  });
  const colors = () =>
    rows(page).evaluateAll(
      (all) => new Set(all.slice(0, 4).map((r) => getComputedStyle(r).backgroundColor)).size,
    );
  await expect.poll(colors).toBe(2);
  await expect(root).toHaveAttribute("data-look-lines", "all");
  await settle(page);
  expect(await asked(page)).toEqual([]);

  // The other lists have it too.
  await page.getByRole("radio", { name: "Split" }).check();
  for (const pane of ["bank", "ledger"] as const) {
    await expect(paneOf(page, pane).locator(".bmesh-root")).toHaveAttribute(
      "data-look-banded",
      "true",
    );
  }
});

test("T-PX-22 R-PRO-22: the total is of every matching item, for each currency", async ({
  page,
}) => {
  await open(page);
  const all = await items(page);
  await expect(total(page)).toContainText(`Total, ${all.length.toLocaleString("en-GB")} items`);
  for (const line of sums(all)) await expect(totalOf(page)).toContainText(line);

  // Not of the selection, and not of what is on the screen: of the filter.
  await cell(page, (await firstVisible(page))!, SELECTION).click();
  await expect(totalOf(page)).toContainText(sums(all)[0]!);
  await inDialog(page, /^Status/, (d) => d.getByLabel("Exempted").check());
  const exempted = all.filter((i) => i.status === "exempted");
  await expect(total(page)).toContainText(`Total, ${exempted.length} items`);
  for (const line of sums(exempted)) await expect(totalOf(page)).toContainText(line);

  // It moves with its column.
  await viewport(page).evaluate((el) => el.scrollTo(300, 0));
  await expect
    .poll(async () => {
      const [a, b] = [
        await totalOf(page).boundingBox(),
        await header(page, "amount").boundingBox(),
      ];
      return Math.abs(a!.x + a!.width - b!.x - b!.width);
    })
    .toBeLessThanOrEqual(1);

  // Without matches there is none.
  await toolbar(page).getByRole("searchbox").fill("no such item");
  await expect(paneOf(page)).toContainText("No items match");
  await expect(total(page)).toHaveCount(0);
});

test("T-PX-23 R-PRO-23: groups say what they hold, and sum it whether open or not", async ({
  page,
}) => {
  await open(page);
  const all = await items(page);
  await toolbar(page)
    .getByRole("button", { name: /^Group/ })
    .click();
  await expect(dialog(page).getByRole("button", { name: "Group by Status" })).toBeVisible();
  for (const never of ["Amount", "Notes"]) {
    await expect(dialog(page).getByRole("button", { name: `Group by ${never}` })).toHaveCount(0);
  }
  await dialog(page).getByRole("button", { name: "Group by Currency" }).click();
  await page.keyboard.press("Escape");
  await expect(groups(page)).toHaveCount(4);
  const euros = all.filter((i) => i.currency === "EUR");
  const eur = group(page, "Currency: EUR");
  await expect(eur).toContainText(`${euros.length} items`);
  await expect(eur).toContainText(sums(euros)[0]!);
  await expect(eur).toHaveAttribute("aria-expanded", "false");

  await forget(page);
  await eur.getByRole("button", { name: "Show Currency EUR" }).click();
  await expect(eur).toHaveAttribute("aria-expanded", "true");
  await expect(eur).toContainText(sums(euros)[0]!);
  await expect(rows(page).first()).toBeVisible();
  await settle(page);
  expect((await asked(page)).filter((r) => r.startsWith("standard/groups"))).not.toHaveLength(0);
  // Closing asks for nothing, nor does opening again.
  await forget(page);
  await eur.getByRole("button", { name: "Hide Currency EUR" }).click();
  await expect(eur).toHaveAttribute("aria-expanded", "false");
  await eur.getByRole("button", { name: "Show Currency EUR" }).click();
  await expect(eur).toHaveAttribute("aria-expanded", "true");
  await settle(page);
  expect(await asked(page)).toEqual([]);

  // Its checkbox takes every item of the group, also those that were never loaded.
  await eur.getByRole("checkbox").click({ force: true });
  await expect(bulkBar(page)).toContainText(`${euros.length} items selected`);

  // By key, whatever sorts the rows; empty values last.
  await inDialog(page, /^Group/, async (d) => {
    await d.getByRole("button", { name: "Stop grouping by Currency" }).click();
    await d.getByRole("button", { name: "Group by Case ID" }).click();
  });
  await expect(groups(page).first()).toContainText("Case ID: CASE-");
  await viewport(page).evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(groups(page).last()).toContainText("(empty)");
});

test("T-PX-23 R-PRO-23: Enter folds a group and Space selects it, in Firefox too", async ({
  page,
}) => {
  await open(page);
  await groupBy(page, "Currency");
  await expect(groups(page)).toHaveCount(4);
  await header(page, "status").focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(groups(page).first()).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Enter");
  await expect(groups(page).first()).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Space");
  await expect(groups(page).first().getByRole("checkbox")).toBeChecked();
});

test("T-PX-25 R-PRO-25: hide in the menu, show in the chooser and with the +, without a request", async ({
  page,
}) => {
  await open(page);
  await forget(page);
  await choose(page, "Side", "Hide column");
  await expect(header(page, "side")).toHaveCount(0);
  // The reference is always there, and both places say so.
  await paneOf(page).getByRole("button", { name: "Column menu: Reference" }).click();
  await expect(page.getByRole("menuitem", { name: "Hide column (always shown)" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await page.keyboard.press("Escape");
  await inDialog(page, "Columns", async (d) => {
    await expect(d.getByRole("checkbox", { name: "Reference", exact: true })).toBeDisabled();
    await d.getByRole("checkbox", { name: "Side" }).check();
  });
  await expect(header(page, "side")).toBeVisible();

  await paneOf(page).getByRole("button", { name: "Add a column after Status" }).click();
  await page.getByRole("menuitem", { name: "Value Date" }).click();
  await expect
    .poll(async () => (await headers(page)).slice(0, 4))
    .toEqual([SELECTION, "status", "valueDate", "notes"]);
  await settle(page);
  expect(await asked(page)).toEqual([]);
});

test("T-PX-26 R-PRO-26: a drag resizes on release; the menu does it in steps of 20 px", async ({
  page,
}) => {
  await open(page);
  await forget(page);
  const width = async () => (await header(page, "description").boundingBox())!.width;
  const box = (await header(page, "description").boundingBox())!;
  const x = box.x + box.width - 3;
  await page.mouse.move(x, box.y + 10);
  await page.mouse.down();
  await page.mouse.move(x + 60, box.y + 10, { steps: 4 });
  expect(await width(), "until the release only a line moves").toBe(box.width);
  await page.mouse.up();
  await expect.poll(width).toBe(box.width + 60);

  await paneOf(page).getByRole("button", { name: "Column menu: Description" }).click();
  await page.getByRole("menuitem", { name: "Narrower" }).click();
  await expect(page.locator("[data-bmesh-column-width]")).toHaveText(`${box.width + 40} px`);
  await page.getByRole("menuitem", { name: "Wider" }).click();
  await page.getByRole("menuitem", { name: "Wider" }).click();
  await page.keyboard.press("Escape");
  await expect.poll(width).toBe(box.width + 80);
  await settle(page);
  expect(await asked(page)).toEqual([]);
});

test("T-PX-27 R-PRO-27: a header is dragged, or moved from its menu", async ({ page }) => {
  await open(page);
  const place = async (id: string) => (await headers(page)).indexOf(id);
  const before = await place("notes");
  await choose(page, "Notes", "Move right");
  await expect.poll(() => place("notes")).toBe(before + 1);

  const from = (await header(page, "status").boundingBox())!;
  const to = (await header(page, "side").boundingBox())!;
  await page.mouse.move(from.x + 6, from.y + 8);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width * 0.8, to.y + 8, { steps: 10 });
  await expect(
    header(page, "side").or(header(page, "notes")).and(page.locator("[class*=drop-]")),
  ).toHaveCount(1);
  await page.mouse.up();
  await expect.poll(() => place("status")).toBeGreaterThan(1);

  await paneOf(page).getByRole("button", { name: "Column menu: Side" }).click();
  await expect(page.getByRole("menuitem", { name: "Move left" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
});

test("T-PX-28 R-PRO-28: a split item shows its lines, which add up to it", async ({ page }) => {
  await open(page);
  const all = await items(page);
  const parent = all.find((i) => i.childCount === 3 && i.side === "Bank")!;
  await expect(total(page)).toContainText(/\d/);
  const unsearched = (await total(page).textContent())!;
  await toolbar(page).getByRole("searchbox").fill(parent.reference);
  const chevron = row(page, parent.id).locator("[data-bmesh-tree-toggle]");
  await expect(chevron).toHaveAccessibleName(`Show the 3 lines of ${parent.reference}`);
  // The totals come after the rows.
  await expect(total(page)).not.toHaveText(unsearched);
  await expect(total(page)).not.toHaveAttribute("data-bmesh-stale");
  await settle(page);
  const count = await total(page).textContent();
  await forget(page);
  await chevron.click();
  const lines = viewport(page).locator('[data-bmesh-row-id^="child:"]');
  await expect(lines).toHaveCount(3);
  await expect(lines.first()).toHaveAttribute("aria-level", "2");
  const amounts = await lines.locator('[data-bmesh-column-id="amount"]').allTextContents();
  expect(sum(amounts.map((a) => a.replace(/,/g, "").replace("−", "-")))).toBe(sum([parent.amount]));
  expect(await total(page).textContent(), "lines are not counted or summed").toBe(count);

  await chevron.click();
  await expect(lines).toHaveCount(0);
  await chevron.click();
  await expect(lines).toHaveCount(3);
  expect(await asked(page), "read once").toEqual([`standard/lines/${parent.id}`]);

  // A line opens the panel too.
  await lines.nth(1).locator('[data-bmesh-column-id="description"]').click();
  await expect(panel(page)).toContainText(`${parent.reference}/2`);
});

test("T-PX-28 R-PRO-28: Split makes two lines of an item", async ({ page }) => {
  await open(page);
  const single = (await items(page)).find(
    (i) => i.status === "outstanding" && i.childCount === 0 && i.side === "Bank",
  )!;
  await toolbar(page).getByRole("searchbox").fill(single.reference);
  await cell(page, single.id, "reference").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Split" }).click();
  await expect(toast(page)).toHaveText(`${single.reference} split into 2 lines`);
  await row(page, single.id).locator("[data-bmesh-tree-toggle]").click();
  await expect(viewport(page).locator('[data-bmesh-row-id^="child:"]')).toHaveCount(2);
  expect(await texts(page, "description")).toContain("Line 2 of 2");
});
