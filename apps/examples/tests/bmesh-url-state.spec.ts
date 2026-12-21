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

// NOTE: same-document popstate/hashchange re-apply is covered deterministically by unit tests
// (packages/react/src/hooks/use-url-state.test.tsx — both listeners + loop-suppression). A browser
// e2e for it proved environmentally brittle (debounce + history/bfcache semantics in headless),
// so it is intentionally unit-only; the end-to-end value (write-to-hash + restore-on-reload, and
// malformed-hash recovery) is covered by the two browser tests here.

test("recovers from a malformed hash without crashing", async ({ page }) => {
  await page.goto("/?example=url-state#demo=not-valid-base64url!!!");
  await waitForGrid(page);

  // Grid still renders rows and the bad hash is dropped.
  await expect(page.locator('[data-bmesh-row-id="0"]')).toBeVisible();
  await expect.poll(() => page.url()).not.toContain("demo=not-valid");

  const results = await new AxeBuilder({ page }).analyze();
  expect(exemptBodyScroller(results.violations)).toEqual([]);
});
