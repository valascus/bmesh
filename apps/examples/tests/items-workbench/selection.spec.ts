/** Checkboxes, the bulk bar over all lists, and the acts on items (R-PRO-10 to R-PRO-14) on the Items page. */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import {
  asked,
  bulkBar,
  cell,
  dialog,
  forget,
  header,
  inDialog,
  items,
  open,
  openLayout,
  panel,
  row,
  rows,
  SELECTION,
  settle,
  sum,
  toast,
  toolbar,
  viewport,
  type TestItem,
} from "./page";

const drawnIds = (page: Page, count: number): Promise<string[]> =>
  rows(page).evaluateAll(
    (all, n) => all.slice(0, n).map((r) => r.getAttribute("data-bmesh-row-id")!),
    count,
  );
const box = (page: Page, id: string) => cell(page, id, SELECTION).getByRole("checkbox");
const count = (page: Page) => page.getByTestId("selected-count");
const variance = (page: Page) => page.getByTestId("variance");
/** Finds the items by their reference, in the list of a pane. */
const search = (page: Page, text: string, pane?: "bank" | "ledger") =>
  toolbar(page, pane).getByRole("searchbox").fill(text);
const setStatus = async (page: Page, label: string): Promise<void> => {
  await toolbar(page)
    .getByRole("button", { name: /^Status/ })
    .click();
  await dialog(page).getByLabel(label, { exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
};

test("T-PX-10 R-PRO-10: a click on the cell, Space and Shift tick rows, in Firefox too", async ({
  page,
}) => {
  await open(page);
  const ids = await drawnIds(page, 6);
  const name = (await items(page)).find((i) => i.id === ids[1])!.reference;
  await expect(box(page, ids[1]!)).toHaveAccessibleName(`Select ${name}`);
  await cell(page, ids[1]!, SELECTION).click();
  await expect(box(page, ids[1]!)).toBeChecked();
  await expect(row(page, ids[1]!)).toHaveAttribute("aria-selected", "true");
  await expect(panel(page), "ticking opens nothing").toHaveCount(0);

  // The range takes the opposite of the state of its end, and moves the anchor there.
  await cell(page, ids[4]!, SELECTION).click({ modifiers: ["Shift"] });
  await expect(count(page)).toHaveText("4 items selected");
  await cell(page, ids[3]!, SELECTION).click({ modifiers: ["Shift"] });
  await expect(count(page)).toHaveText("2 items selected");

  await cell(page, ids[5]!, "description").click();
  await page.keyboard.press("Space");
  await expect(box(page, ids[5]!)).toBeChecked();
  await expect(count(page)).toHaveText("3 items selected");
});

test("T-PX-10 R-PRO-10: a matched item is locked, and can be ticked", async ({ page }) => {
  await open(page);
  const all = await items(page);
  const locked = (await drawnIds(page, 15)).find(
    (id) => all.find((i) => i.id === id)!.status === "matched",
  )!;
  await cell(page, locked, SELECTION).click();
  await expect(box(page, locked)).toBeChecked();
});

test("T-PX-11 R-PRO-11: the header takes every item, and the selection follows the filter", async ({
  page,
}) => {
  await open(page);
  const all = await items(page);
  const [, second] = await drawnIds(page, 2);
  await forget(page);
  await header(page, SELECTION).click();
  await expect(count(page)).toHaveText(`${all.length.toLocaleString("en-GB")} items selected`);
  await settle(page);
  // One question for the figures of the bar; no rows.
  expect(await asked(page)).toEqual(["standard/summary/"]);

  await cell(page, second!, SELECTION).click();
  await expect(count(page)).toHaveText(
    `${(all.length - 1).toLocaleString("en-GB")} items selected`,
  );
  await expect(header(page, SELECTION).getByRole("checkbox")).toHaveJSProperty(
    "indeterminate",
    true,
  );
  // A row that was never on the screen is ticked too. The last one of the list: the last one in the document
  // is the focused row from the top, which stays there and is not ticked.
  await viewport(page).evaluate((el) => el.scrollTo(0, el.scrollHeight));
  const last = viewport(page).locator(`[role="row"][aria-rowindex="${all.length + 1}"]`);
  await expect(last.getByRole("checkbox")).toBeChecked();

  const open_ = all.filter((i) => i.status === "outstanding" && i.id !== second);
  await forget(page);
  await setStatus(page, "Outstanding");
  await expect(count(page)).toHaveText(`${open_.length.toLocaleString("en-GB")} items selected`);
  await settle(page);
  const lists = (await asked(page)).filter((r) => r === "standard/rows/query-changed");
  expect(lists).toHaveLength(1);
  expect((await asked(page)).filter((r) => r.startsWith("standard/summary"))).toHaveLength(1);
});

test("T-PX-11 R-PRO-11: ticked items that the filter hides are counted and named", async ({
  page,
}) => {
  await open(page);
  const all = await items(page);
  const ids = await drawnIds(page, 15);
  const status = (id: string) => all.find((i) => i.id === id)!.status;
  const outstanding = ids.find((id) => status(id) === "outstanding")!;
  const matched = ids.filter((id) => status(id) === "matched").slice(0, 2);
  for (const id of [outstanding, ...matched]) await cell(page, id, SELECTION).click();
  await setStatus(page, "Outstanding");
  await expect(count(page)).toHaveText("3 items selected, 2 not in the current filter");
});

test("T-PX-12 R-PRO-12: the variance is bank minus ledger for each currency, to the penny", async ({
  page,
}) => {
  await open(page);
  const all = await items(page);
  const pairs = (test: (bank: TestItem, ledger: TestItem) => boolean) =>
    all
      .filter((i) => i.side === "Bank")
      .map((b) => [
        b,
        all.find((l) => l.side === "Ledger" && l.id === b.id.replace("bank", "ledger")),
      ])
      .filter((p): p is [TestItem, TestItem] => p[1] !== undefined && test(p[0]!, p[1]));
  const [bank, ledger] = pairs(
    (b, l) => b.currency === "GBP" && b.amount !== l.amount && b.status === "outstanding",
  )[0]!;
  await search(page, bank.reference);
  await expect(rows(page)).toHaveCount(2);
  await forget(page);
  await cell(page, bank.id, SELECTION).click();
  await expect(variance(page)).toHaveText(`Variance: ${sum([bank.amount])}`);
  await cell(page, ledger.id, SELECTION).click();
  await expect(variance(page)).toHaveText("[Bank<>Ledger] Variance: −12.50");
  await settle(page);
  expect(await asked(page), "loaded rows are added up in the browser").toEqual([]);

  // A second currency gets a figure of its own.
  const [yen] = pairs((b, l) => b.currency === "JPY" && b.amount === l.amount)[0]!;
  await search(page, yen.reference);
  await cell(page, yen.id, SELECTION).click();
  await expect(variance(page)).toHaveText(
    `[Bank<>Ledger] Variance: GBP −12.50   JPY ${sum([yen.amount])}`,
  );
});

test("T-PX-12 R-PRO-12: the figures of before stay, dimmed, until the new ones are there", async ({
  page,
}) => {
  await open(page, { latency: 600 });
  const [first] = await drawnIds(page, 1);
  await cell(page, first!, SELECTION).click();
  const before = (await variance(page).textContent())!;
  expect(before).not.toContain("–");
  await header(page, SELECTION).click();
  await expect(bulkBar(page).locator("[aria-busy]")).toHaveCount(1);
  await expect(variance(page)).toHaveText(before);
  await expect(bulkBar(page).locator("[aria-busy]")).toHaveCount(0);
  await expect(variance(page)).toContainText("USD");
});

test("T-PX-13 R-PRO-13: an act says why it cannot run, and runs on what is selected", async ({
  page,
}) => {
  await open(page);
  const all = await items(page);
  const pair = all.filter(
    (i) =>
      i.reference ===
      all.find(
        (b) =>
          b.side === "Bank" &&
          b.status === "outstanding" &&
          all.some((l) => l.id === b.id.replace("bank", "ledger")),
      )!.reference,
  );
  expect(pair).toHaveLength(2);
  await search(page, pair[0]!.reference);
  const match = bulkBar(page).getByRole("button", { name: "Match", exact: true });
  const undo = bulkBar(page).getByRole("button", { name: "Unmatch" });
  await cell(page, pair[0]!.id, SELECTION).click();
  await expect(match).toHaveAttribute("aria-disabled", "true");
  await expect(match).toHaveAccessibleDescription("Select at least two items to match");
  await expect(undo).toHaveAccessibleDescription("Only matched items can be unmatched");
  await forget(page);
  // It keeps the focus and does nothing.
  await match.click({ force: true });
  expect(await asked(page)).toEqual([]);

  await cell(page, pair[1]!.id, SELECTION).click();
  await expect(match).not.toHaveAttribute("aria-disabled");
  // It is busy for a quarter of a second: noted when it happens.
  const wasBusy = await match.evaluateHandle((button) => {
    const seen = { busy: false };
    new MutationObserver(() => {
      seen.busy ||= button.getAttribute("aria-busy") === "true";
    }).observe(button, { attributes: true });
    return seen;
  });
  await match.click();
  await expect(toast(page)).toHaveText("2 items matched");
  expect(await wasBusy.jsonValue()).toEqual({ busy: true });
  await expect(bulkBar(page)).toHaveCount(0);
  for (const { id } of pair) await expect(cell(page, id, "status")).toHaveText("Matched");
  // The change came with the answer, and no list was read again for it.
  expect((await asked(page)).filter((r) => r.startsWith("page/"))).toEqual(["page/match/ids"]);
  await expect(page.locator(".iw-banner")).toHaveCount(0);

  await cell(page, pair[0]!.id, SELECTION).click();
  await undo.click();
  await expect(toast(page)).toHaveText("1 item unmatched");
  await expect(cell(page, pair[0]!.id, "status")).toHaveText("Outstanding");
});

test("T-PX-13 R-PRO-13: all items of a filter are named to the server by the filter", async ({
  page,
}) => {
  await open(page);
  const cases = (await items(page)).filter((i) => i.status === "case").length;
  await setStatus(page, "Outstanding, case");
  await header(page, SELECTION).click();
  await expect(count(page)).toHaveText(`${cases} items selected`);
  await forget(page);
  await bulkBar(page).getByRole("button", { name: "Match", exact: true }).click();
  await expect(toast(page)).toHaveText(`${cases} items matched`);
  expect(await asked(page)).toContain("page/match/filter");
  expect((await items(page)).filter((i) => i.status === "case")).toHaveLength(0);
  await expect(viewport(page).locator("..")).toContainText("No items match");
});

test("T-PX-13 R-PRO-13: a failed act changes nothing and keeps the selection", async ({ page }) => {
  await open(page);
  const all = await items(page);
  const ids = (await drawnIds(page, 15))
    .filter((id) => all.find((i) => i.id === id)!.status === "outstanding")
    .slice(0, 2);
  for (const id of ids) await cell(page, id, SELECTION).click();
  await page.evaluate(() => {
    type Harness = { itemsWorkbench: { server: { setMode(mode: string): void } } };
    (window as unknown as Harness).itemsWorkbench.server.setMode("error");
  });
  await bulkBar(page).getByRole("button", { name: "Match", exact: true }).click();
  await expect(toast(page)).toHaveText("The server did not answer. Nothing has been changed.");
  await expect(count(page)).toHaveText("2 items selected");
});

test("T-PX-14 R-PRO-14: the actions of a row by pointer and keyboard; a line has none", async ({
  page,
}) => {
  await open(page);
  const all = await items(page);
  const single = (await drawnIds(page, 15))
    .map((id) => all.find((i) => i.id === id)!)
    .find((i) => i.status === "outstanding" && i.childCount === 0)!;
  // In the page before the pointer is there; the pointer and the focus bring it out.
  const more = row(page, single.id).locator(`[aria-label="More actions: ${single.reference}"]`);
  await expect(more).toBeAttached();
  await row(page, single.id).hover();
  await expect(more).toBeVisible();
  await cell(page, single.id, "reference").click({ button: "right" });
  const menu = page.locator("[data-bmesh-context-menu]");
  await expect(menu.getByRole("menuitem")).toHaveText(["View details", "Split"]);
  await menu.getByRole("menuitem", { name: "View details" }).click();
  await expect(panel(page)).toContainText(single.reference);
  await panel(page).getByRole("button", { name: "Close" }).click();

  // An act that the row refuses is not offered by the keyboard either.
  const matched = (await drawnIds(page, 15)).find(
    (id) => all.find((i) => i.id === id)!.status === "matched",
  )!;
  await cell(page, matched, "reference").click();
  await page.keyboard.press("Shift+F10");
  const refused = menu.getByRole("menuitem", { name: "Split" });
  await expect(refused).toHaveAttribute("aria-disabled", "true");
  await expect(refused).toHaveAccessibleDescription("A matched item cannot be split");
  // The arrow keys reach it, so it is read out; Enter does nothing there.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(refused).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(refused).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  const parent = all.find((i) => i.childCount > 0 && i.side === "Bank")!;
  await search(page, parent.reference);
  await row(page, parent.id).locator("[data-bmesh-tree-toggle]").click();
  const line = viewport(page).locator('[data-bmesh-row-id^="child:"]').first();
  await expect(line).toBeVisible();
  await expect(line.getByRole("button")).toHaveCount(0);
  await expect(line.getByRole("checkbox")).toHaveCount(0);
  await line.locator('[data-bmesh-column-id="reference"]').click({ button: "right" });
  await expect(menu.getByRole("menuitem")).toHaveCount(0);
});

test("T-PX-10 R-PRO-10: the row menu of a matched item says why it cannot be split, by keyboard", async ({
  page,
}) => {
  await open(page);
  const all = await items(page);
  const matched = (await drawnIds(page, 15)).find(
    (id) => all.find((i) => i.id === id)!.status === "matched",
  )!;
  const actions = cell(page, matched, "actions");
  await cell(page, matched, "reference").click();
  await page.keyboard.press("End");
  await expect(actions).toBeFocused();
  await page.keyboard.press("Enter");
  const more = actions.getByRole("button", { name: /^More actions/ });
  await expect(more).toBeFocused();
  await page.keyboard.press("Enter");
  const split = actions.getByRole("menuitem", { name: "Split" });
  await expect(split).toHaveAttribute("aria-disabled", "true");
  await expect(split).toHaveAccessibleDescription("A matched item cannot be split");
  const before = (await items(page)).length;
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(split).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(split).toBeVisible();
  expect((await items(page)).length).toBe(before);
  await page.keyboard.press("Escape");
  await expect(split).toHaveCount(0);
  await expect(actions).toBeFocused();
  // To read it is allowed.
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(panel(page)).toBeVisible();
});

test("T-PX-10 R-PRO-10: the open row menu of a matched item: right to left, one tab stop, in Firefox too", async ({
  page,
}) => {
  await open(page);
  const all = await items(page);
  const matched = (await drawnIds(page, 15)).find(
    (id) => all.find((i) => i.id === id)!.status === "matched",
  )!;
  await page.evaluate(() => (document.documentElement.dir = "rtl"));
  const actions = cell(page, matched, "actions");
  await cell(page, matched, "reference").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowLeft");
  await expect(actions.getByRole("menuitem", { name: "View details" })).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  const split = actions.getByRole("menuitem", { name: "Split" });
  await expect(split).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(actions.getByRole("menuitem", { name: "View details" })).toBeFocused();
  await expect(viewport(page).locator('[tabindex="0"]')).toHaveCount(1);
  // A right click and the ContextMenu key say the same.
  await page.keyboard.press("Escape");
  const refused = page
    .locator("[data-bmesh-context-menu]")
    .getByRole("menuitem", { name: "Split" });
  for (const ask of [
    () => cell(page, matched, "reference").click({ button: "right" }),
    () => cell(page, matched, "reference").press("ContextMenu"),
  ]) {
    await ask();
    await expect(refused).toHaveAccessibleDescription("A matched item cannot be split");
    await page.keyboard.press("Escape");
    await expect(refused).toHaveCount(0);
  }
});

test("T-PX-10 R-PRO-10: a lock that comes behind the open menu: the reason stands there and is said, in Firefox too", async ({
  page,
}) => {
  await open(page);
  const all = await items(page);
  const free = (await drawnIds(page, 15)).find((id) => {
    const item = all.find((i) => i.id === id)!;
    return item.status === "outstanding" && item.childCount === 0;
  })!;
  const reason = page.locator(".bmesh-refusal");
  await cell(page, free, "reference").click();
  await page.keyboard.press("Shift+F10");
  const split = page.locator("[data-bmesh-context-menu]").getByRole("menuitem", { name: "Split" });
  await expect(split).not.toHaveAttribute("aria-disabled", "true");
  await page.evaluate((id) => {
    // What the live region says goes away after a second.
    const said: string[] = [];
    Object.assign(window, { said });
    for (const region of document.querySelectorAll(".bmesh-status")) {
      new MutationObserver(() => said.push(region.textContent!)).observe(region, {
        childList: true,
      });
    }
    // Somebody else matched it: the grid has the new row, and the menu was drawn before.
    const { standard } = (
      window as unknown as {
        itemsWorkbench: { apis: { standard: { getRow(id: string): object | undefined } } };
      }
    ).itemsWorkbench.apis;
    const { getRow } = standard;
    standard.getRow = (other) =>
      other === id ? { ...getRow(other), locked: true } : getRow(other);
  }, free);
  await split.press("Enter");
  await expect(reason).toHaveText("A matched item cannot be split");
  await expect(reason).toBeInViewport({ ratio: 1 });
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { said: string[] }).said))
    .toContain("A matched item cannot be split");
  expect(await items(page)).toHaveLength(all.length);
  const { violations } = await new AxeBuilder({ page }).include(".bmesh-refusal").analyze();
  expect(violations.map(({ id }) => id)).toEqual([]);
  await cell(page, free, "reference").click();
  await expect(reason).toHaveCount(0);
});

for (const theme of ["light", "dark"]) {
  test(`T-PX-10 R-PRO-10: the open row menu can be read, theme ${theme}`, async ({ page }) => {
    await open(page);
    const [first] = await drawnIds(page, 1);
    await page
      .locator(".iw-page")
      .evaluate((element, name) => element.setAttribute("data-bmesh-theme", name), theme);
    const actions = cell(page, first!, "actions");
    await actions.getByRole("button", { name: /^More actions/ }).click();
    await expect(actions.getByRole("menuitem", { name: "View details" })).toBeVisible();
    const { violations } = await new AxeBuilder({ page }).include(".bmesh-actions-cell").analyze();
    expect(violations.map(({ id }) => id)).toEqual([]);
    // Axe leaves out a text of one sign, the button of the menu.
    const [sign, face] = await actions.locator(".bmesh-actions-kebab").evaluate((element) => {
      const { color, backgroundColor } = getComputedStyle(element);
      return [color, backgroundColor].map((value) => Number(/\d+/.exec(value)![0]));
    });
    expect(Math.abs(sign! - face!)).toBeGreaterThan(150);
  });
}

test("T-PX-29 R-PRO-29: the bulk bar joins the selections of the lists on the screen", async ({
  page,
}) => {
  await open(page);
  await openLayout(page, "Split");
  const all = await items(page);
  const bank = all.find(
    (i) =>
      i.side === "Bank" &&
      i.status === "outstanding" &&
      i.currency === "EUR" &&
      all.some((l) => l.id === i.id.replace("bank", "ledger")),
  )!;
  const ledger = all.find((i) => i.id === bank.id.replace("bank", "ledger"))!;
  await search(page, bank.reference, "bank");
  await search(page, bank.reference, "ledger");
  await cell(page, bank.id, SELECTION, "bank").click();
  await cell(page, ledger.id, SELECTION, "ledger").click();
  await expect(count(page)).toHaveText("2 items selected");
  await expect(variance(page)).toHaveText(
    `[Bank<>Ledger] Variance: ${sum([
      bank.amount,
      ledger.amount.startsWith("-") ? ledger.amount.slice(1) : `-${ledger.amount}`,
    ])}`,
  );
  await forget(page);
  await bulkBar(page).getByRole("button", { name: "Match", exact: true }).click();
  await expect(toast(page)).toHaveText("2 items matched");
  expect((await asked(page)).filter((r) => r.startsWith("page/"))).toEqual(["page/match/ids"]);
  await expect(cell(page, bank.id, "status", "bank")).toHaveText("Matched");
  await expect(cell(page, ledger.id, "status", "ledger")).toHaveText("Matched");
});

test("T-PX-29 R-PRO-29: all of one side and one of the other are one act, by their ids", async ({
  page,
}) => {
  await open(page);
  await openLayout(page, "Split");
  const cases = (await items(page)).filter((i) => i.status === "case");
  const bank = cases.filter((i) => i.side === "Bank");
  const [ledger, ...left] = cases.filter((i) => i.side === "Ledger");
  await inDialog(page, /^Status/, (d) => d.getByLabel("Outstanding, case").check(), "bank");
  await search(page, ledger!.reference, "ledger");
  await expect(rows(page, "ledger")).toHaveCount(1);
  await header(page, SELECTION, "bank").click();
  await cell(page, ledger!.id, SELECTION, "ledger").click();
  await expect(count(page)).toHaveText(`${bank.length + 1} items selected`);
  await forget(page);
  await bulkBar(page).getByRole("button", { name: "Match", exact: true }).click();
  await expect(toast(page)).toHaveText(`${bank.length + 1} items matched`);
  expect(await asked(page)).toContain("page/match/ids");
  // Nobody else's items.
  const still = (await items(page)).filter((i) => i.status === "case").map((i) => i.id);
  expect(still.sort()).toEqual(left.map((i) => i.id).sort());
});
