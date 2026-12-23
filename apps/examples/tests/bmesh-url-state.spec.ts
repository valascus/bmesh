import AxeBuilder from "@axe-core/playwright";
import { exemptBodyScroller } from "./axe-exemption";
import { expect, test, type Page } from "@playwright/test";

const waitForGrid = async (page: Page): Promise<void> => {
  await page.waitForFunction(() => "gridApi" in window, undefined, { timeout: 10_000 });
  await expect(page.locator("[data-bmesh-root]")).toBeVisible();
  await expect(page.locator('[data-bmesh-row-id="0"]')).toBeVisible();
};

const sortState = async (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as {
          gridApi: {
            getState: () => { sort?: readonly { field: string; direction: "asc" | "desc" }[] };
          };
        }
      ).gridApi.getState().sort,
  );

// Reuse the established sort affordance from bmesh-column-ui.spec.ts: clicking a
// column header label toggles the sort, which lands in the default URL projection.
const sortByAmount = (page: Page) =>
  page
    .locator('[role="columnheader"][data-bmesh-column-id="amount"] .bmesh-header-cell-label')
    .click();

test("persists a sort to the URL hash and restores it on reload", async ({ page }) => {
  await page.goto("/?example=url-state");
  await waitForGrid(page);

  await sortByAmount(page);
  await expect.poll(() => sortState(page)).toEqual([{ field: "amount", direction: "asc" }]);

  // The debounced write lands the namespaced param in the hash.
  await expect.poll(() => page.url()).toContain("demo=");
  const sortedUrl = page.url();

  // A fresh load of the same URL reproduces the sorted view from the hash.
  await page.goto(sortedUrl);
  await waitForGrid(page);
  await expect.poll(() => sortState(page)).toEqual([{ field: "amount", direction: "asc" }]);
  await expect.poll(() => page.url()).toContain("demo=");

  const results = await new AxeBuilder({ page }).analyze();
  expect(exemptBodyScroller(results.violations)).toEqual([]);
});

test("Back and Forward show what each entry says, and a router keeps its hash and its data", async ({
  page,
}) => {
  // A router that keeps the page in the hash, there before the grid, and data of its own in `history.state`.
  await page.goto("/?example=url-state&history=push#/items?tab=1");
  await waitForGrid(page);
  await page.evaluate(() => history.replaceState({ key: "router" }, ""));
  const shown = () =>
    page.evaluate(() => {
      const state = (
        window as unknown as {
          gridApi: { getState: () => { sort?: unknown[]; columnFilters?: object } };
        }
      ).gridApi.getState();
      return {
        sorted: (state.sort ?? []).length,
        filtered: Object.keys(state.columnFilters ?? {}).length,
        page: location.hash.split("&")[0],
        written: location.hash.includes("&demo="),
        router: (history.state as { key?: string } | null)?.key,
        entries: history.length,
      };
    });
  const router = { page: "#/items?tab=1", router: "router" };
  const start = (await shown()).entries;

  await sortByAmount(page);
  const sorted = { ...router, sorted: 1, filtered: 0, written: true };
  await expect.poll(shown).toEqual({ ...sorted, entries: start + 1 });
  await page.evaluate(() =>
    (
      window as unknown as { gridApi: { setColumnFilter: (id: string, model: object) => void } }
    ).gridApi.setColumnFilter("amount", { op: "gt", value: 5 }),
  );
  const both = { ...sorted, filtered: 1, entries: start + 2 };
  await expect.poll(shown).toEqual(both);

  await page.goBack();
  await expect.poll(shown).toEqual({ ...sorted, entries: start + 2 });
  await page.goBack();
  const first = { ...router, sorted: 0, filtered: 0, written: false, entries: start + 2 };
  await expect.poll(shown).toEqual(first);
  // Longer than the debounce: nothing is written by itself, so Forward is still there.
  await page.waitForTimeout(500);
  expect(await shown()).toEqual(first);
  await page.goForward();
  await expect.poll(shown).toEqual({ ...sorted, entries: start + 2 });
  await page.goForward();
  await expect.poll(shown).toEqual(both);

  // Another page of the router, beside the list: its URL says nothing about the grid (INV-1).
  await page.evaluate(() => {
    location.hash = "#/items/5";
  });
  await page.waitForTimeout(500);
  expect(await shown()).toMatchObject({
    page: "#/items/5",
    sorted: 1,
    filtered: 1,
    written: false,
  });
});

test("recovers from a malformed hash without crashing", async ({ page }) => {
  await page.goto("/?example=url-state#demo=not-valid-base64url!!!");
  await waitForGrid(page);

  // Grid still renders rows and the bad hash is dropped.
  await expect(page.locator('[data-bmesh-row-id="0"]')).toBeVisible();
  await expect.poll(() => page.url()).not.toContain("demo=not-valid");

  const results = await new AxeBuilder({ page }).analyze();
  expect(exemptBodyScroller(results.violations)).toEqual([]);
});
