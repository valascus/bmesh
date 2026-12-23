/** Loading, nothing, no match, errors, and updates that wait (R-PRO-32, R-PRO-42) on the Items page. */
import { expect, test, type Page } from "@playwright/test";
import {
  asked,
  bulkBar,
  cell,
  choose,
  firstVisible,
  forget,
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
  toast,
  toolbar,
  viewport,
} from "./page";

const server = (page: Page, says: string) =>
  page.getByLabel("Server").selectOption({ label: says });
const somebody = (page: Page) =>
  page.getByRole("button", { name: "Somebody matches items" }).click();
const banner = (page: Page) => page.locator(".iw-banner");
const grid = (page: Page) => paneOf(page).getByRole("treegrid");
const openWith = async (page: Page, mode: string): Promise<void> => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/?example=items-workbench&latency=30&server=${mode}`);
  await expect(grid(page)).toBeVisible();
};

test("T-PX-32 R-PRO-32: the first load shows a sketch of rows, and then the rows", async ({
  page,
}) => {
  await openWith(page, "loading");
  await expect(grid(page)).toHaveAttribute("aria-busy", "true");
  await expect(paneOf(page).locator(".bmesh-loading-skeleton-row").first()).toBeVisible();
  await expect(rows(page)).toHaveCount(0);
  await expect(paneOf(page).locator(".bmesh-totals")).toHaveCount(0);
  await expect(toolbar(page).getByRole("searchbox"), "the toolbar is there").toBeEnabled();
  await page.evaluate(() => {
    type Harness = { itemsWorkbench: { server: { setMode(mode: string): void } } };
    (window as unknown as Harness).itemsWorkbench.server.setMode("data");
  });
  await expect(rows(page).first()).toBeVisible();
  await expect(grid(page)).not.toHaveAttribute("aria-busy", "true");
  expect((await asked(page)).filter((r) => r.includes("/rows/initial"))).toHaveLength(1);
});

test("T-PX-32 R-PRO-32: an empty list, and a list where nothing matches, say different things", async ({
  page,
}) => {
  await openWith(page, "empty");
  await expect(grid(page)).toContainText("No items yet");
  await expect(grid(page)).toContainText("Items appear here when the first file is imported.");
  await server(page, "Has items");
  await expect(rows(page).first()).toBeVisible();

  await inDialog(page, /^Group/, (d) =>
    d.getByRole("button", { name: "Group by Account" }).click(),
  );
  await inDialog(page, /^Status/, (d) => d.getByLabel("Excluded").check());
  await toolbar(page).getByRole("searchbox").fill("nothing has this");
  await expect(grid(page)).toContainText("No item matches the search and filters.");
  await forget(page);
  await grid(page).getByRole("button", { name: "Clear filters" }).click();
  await expect(viewport(page).locator(".bmesh-group-row").first()).toBeVisible();
  await expect(toolbar(page).getByRole("searchbox")).toHaveValue("");
  await expect(page.locator(".iw-chips")).toHaveCount(0);
  await settle(page);
  // Filter and search in one request; the groups stay.
  expect((await asked(page)).filter((r) => r.includes("query-changed"))).toHaveLength(1);
});

test("T-PX-32 R-PRO-32: a failed first load offers another try, one request each", async ({
  page,
}) => {
  await openWith(page, "error");
  await expect(grid(page)).toContainText("Items could not be loaded");
  await expect(grid(page)).toContainText("The server did not answer. Nothing has been changed.");
  await settle(page);
  await forget(page);
  await grid(page).getByRole("button", { name: "Try again" }).click();
  await settle(page);
  expect((await asked(page)).filter((r) => r === "standard/rows/retry")).toHaveLength(1);
  await server(page, "Has items");
  await expect(rows(page).first()).toBeVisible();
});

test("T-PX-32 R-PRO-32: when a later request fails the rows stay, with the words above them", async ({
  page,
}) => {
  await open(page);
  const first = await firstVisible(page);
  await server(page, "Fails");
  await expect(grid(page).getByRole("alert").first()).toBeVisible();
  await expect(grid(page)).toContainText("Items could not be loaded");
  expect(await firstVisible(page)).toBe(first);
  await expect(grid(page).getByRole("button", { name: "Try again" }).first()).toBeVisible();
});

test("T-PX-42 R-PRO-42: the work of others waits behind a banner; Refresh shows it in place", async ({
  page,
}) => {
  await open(page);
  // The newest payments that are open on both sides are matched: in this order they are the first rows.
  await sortBy(page, "status");
  await inDialog(page, /^Status/, (d) => d.getByLabel("Outstanding", { exact: true }).check());
  await sortBy(page, "transactionDate");
  await sortBy(page, "transactionDate");
  await expect.poll(() => rows(page).count()).toBeGreaterThan(10);
  await settle(page);
  const first = (await firstVisible(page))!;
  await cell(page, first, "description").click();
  await cell(page, first, SELECTION).click();
  await expect(bulkBar(page)).toBeVisible();
  // The rows in view; the banner takes the place of one at the end.
  const shown = () => rows(page).evaluateAll((all) => all.slice(0, 10).map((r) => r.textContent));
  const before = await shown();
  await settle(page);
  await forget(page);

  await somebody(page);
  await expect(banner(page)).toHaveText(
    /Updates are available for this list\. Refresh to view the latest changes\./,
  );
  await settle(page);
  expect(await shown()).toEqual(before);
  // The ticked item may be another one on the server now: its sum is asked for. No rows are.
  expect((await asked(page)).filter((r) => r !== "standard/summary/")).toEqual([]);

  await banner(page).getByRole("button", { name: "Refresh" }).click();
  await expect(banner(page)).toHaveCount(0);
  await expect(toast(page)).toContainText("Updated.");
  // The filter and the sort are still there, and the matched items are gone from the list.
  const matched = new Set(
    (await items(page)).filter((i) => i.status !== "outstanding").map((i) => i.id),
  );
  await expect
    .poll(async () =>
      (
        await rows(page).evaluateAll((all) => all.map((r) => r.getAttribute("data-bmesh-row-id")!))
      ).filter((id) => matched.has(id)),
    )
    .toEqual([]);
  // The open item was one of them: it left the list, so its panel closes and the page says why (R-PRO-24).
  await expect(panel(page)).toHaveCount(0);
  await expect(toast(page)).toContainText("The open item is not in the list any more");
});

test("T-PX-42 R-PRO-42: changed rows are marked for eight seconds, and the place is kept", async ({
  page,
}) => {
  await page.clock.install();
  await open(page);
  await inDialog(page, /^Status/, (d) => d.getByLabel("Outstanding", { exact: true }).check());
  await inDialog(page, /^Status/, async (d) => {
    await d.getByLabel("Outstanding", { exact: true }).uncheck();
  });
  await somebody(page);
  await banner(page).getByRole("button", { name: "Refresh" }).click();
  const all = await items(page);
  const changed = all.filter(
    (i) => i.matchingRule === "Reference and amount" && i.status === "matched",
  );
  await expect(toast(page)).toHaveText(/Updated\. \d items? changed\./);
  const marked = viewport(page).locator(".bmesh-row-changed");
  await expect.poll(() => marked.count()).toBeGreaterThan(0);
  const ids = await marked.evaluateAll((r) => r.map((e) => e.getAttribute("data-bmesh-row-id")));
  expect(ids.every((id) => changed.some((i) => i.id === id))).toBe(true);
  await page.clock.fastForward(7_000);
  await expect.poll(() => marked.count()).toBeGreaterThan(0);
  await page.clock.fastForward(1_500);
  await expect(marked).toHaveCount(0);
});

test("T-PX-42 R-PRO-42: after ninety seconds every list says that it may be out of date", async ({
  page,
}) => {
  await page.clock.install();
  await open(page);
  await openLayout(page, "Split");
  await expect(banner(page)).toHaveCount(0);
  await page.clock.runFor(106_000);
  await expect(banner(page)).toHaveCount(2);
  await forget(page);
  await paneOf(page, "bank").getByRole("button", { name: "Refresh" }).click();
  await expect(toast(page)).toHaveText("Updated. Nothing changed.");
  await expect(banner(page)).toHaveCount(1);
  await page.clock.runFor(1_000);
  expect((await asked(page)).every((r) => r.startsWith("bank/"))).toBe(true);
});

test("T-PX-42 R-PRO-42: a view of the columns leaves the updates waiting", async ({ page }) => {
  await open(page);
  await somebody(page);
  await expect(banner(page)).toBeVisible();
  await choose(page, "Side", "Hide column");
  await expect(banner(page)).toBeVisible();
});
