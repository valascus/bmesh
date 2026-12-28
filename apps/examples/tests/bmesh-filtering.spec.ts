import AxeBuilder from "@axe-core/playwright";
import { exemptBodyScroller } from "./axe-exemption";
import { expect, test, type Page } from "@playwright/test";

const waitForGrid = async (page: Page): Promise<void> => {
  await page.goto("/?example=filtering");
  await page.waitForFunction(() => "gridApi" in window, undefined, { timeout: 10_000 });
  await expect(page.locator("[data-bmesh-root]")).toBeVisible();
  await expect(page.locator('[data-bmesh-row-id="0"]')).toBeVisible();
};

const gridState = async (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as {
        gridApi: {
          getState: () => {
            filter?: unknown;
            columnFilters?: Record<string, unknown>;
          };
        };
      }
    ).gridApi.getState(),
  );

const filterButton = (page: Page, label: string) =>
  page.getByRole("button", { name: `Filter: ${label}` });

test("text contains filter on Account updates columnFilters", async ({ page }) => {
  await waitForGrid(page);

  await filterButton(page, "Account").click();
  await page.getByLabel("Operator").selectOption("contains");
  await page.getByRole("textbox", { name: "Account" }).fill("Account 000001");

  await expect
    .poll(async () => (await gridState(page)).columnFilters)
    .toEqual({ account: { op: "contains", value: "Account 000001" } });
});

test("numeric between filter sends an AND-merged adapter query", async ({ page }) => {
  await waitForGrid(page);
  await page.evaluate(() => {
    const win = window as unknown as {
      gridApi: {
        setFilter: (filter: unknown) => unknown;
      };
      queryLog: unknown[];
    };
    win.queryLog = [];
    win.gridApi.setFilter({
      kind: "predicate",
      predicate: { field: "status", op: "eq", value: "ok" },
    });
  });

  await filterButton(page, "Amount").click();
  await page.getByLabel("Operator").selectOption("between");
  await page.getByLabel("Amount start").fill("10");
  await page.getByLabel("Amount end").fill("20");

  await expect
    .poll(async () =>
      page.evaluate(() => {
        const log = (window as unknown as { queryLog: { filter?: unknown }[] }).queryLog;
        return log.at(-1)?.filter;
      }),
    )
    .toEqual({
      kind: "and",
      children: [
        { kind: "predicate", predicate: { field: "status", op: "eq", value: "ok" } },
        { kind: "predicate", predicate: { field: "amount", op: "between", value: [10, 20] } },
      ],
    });
});

test("T-QS-12 T-QS-13 a range is refused in words when it is the wrong way round, and open with one bound", async ({
  page,
}) => {
  await waitForGrid(page);
  const amountFilter = async () => (await gridState(page)).columnFilters;
  await filterButton(page, "Amount").click();
  await page.getByLabel("Operator").selectOption("between");
  const [from, to] = [page.getByLabel("Amount start"), page.getByLabel("Amount end")];
  const words = page.getByRole("alert");

  await from.fill("20");
  await expect.poll(amountFilter).toEqual({ amount: { op: "gte", value: 20 } });
  await to.fill("10");
  await expect(words).toHaveText("Not applied: the start is after the end.");
  await expect(to).toHaveAccessibleDescription("Not applied: the start is after the end.");
  // The fields keep what was typed, and the grid the last range that made sense.
  await expect(from).toHaveValue("20");
  expect(await amountFilter()).toEqual({ amount: { op: "gte", value: 20 } });
  const results = await new AxeBuilder({ page })
    .include("[data-bmesh-column-filter-popover]")
    .analyze();
  expect(results.violations).toEqual([]);

  // Half a number is no empty field.
  await to.press("End");
  await to.press("e");
  await page.waitForTimeout(400);
  expect(await amountFilter()).toEqual({ amount: { op: "gte", value: 20 } });

  await to.fill("30.5");
  await expect.poll(amountFilter).toEqual({ amount: { op: "between", value: [20, 30.5] } });
  await expect(words).toHaveCount(0);
  await from.fill("");
  await expect.poll(amountFilter).toEqual({ amount: { op: "lte", value: 30.5 } });
  await expect(page.getByLabel("Operator")).toHaveValue("between");
});

test("T-QS-13 a bound that is typed wrong and then emptied opens the range", async ({ page }) => {
  await waitForGrid(page);
  const amountFilter = async () => (await gridState(page)).columnFilters;
  await filterButton(page, "Amount").click();
  await page.getByLabel("Operator").selectOption("between");
  const [from, to] = [page.getByLabel("Amount start"), page.getByLabel("Amount end")];
  await from.fill("20");
  await to.fill("30");
  await expect.poll(amountFilter).toEqual({ amount: { op: "between", value: [20, 30] } });
  await to.press("End");
  await to.press("e");
  await to.press("ControlOrMeta+a");
  await to.press("Backspace");
  await expect(to).toHaveValue("");
  await expect.poll(amountFilter).toEqual({ amount: { op: "gte", value: 20 } });
});

test("T-QS-13 a date that is cleared part by part opens the range, also in Firefox", async ({
  page,
}) => {
  await waitForGrid(page);
  const filters = async () => (await gridState(page)).columnFilters;
  await filterButton(page, "Updated").click();
  await page.getByLabel("Operator").selectOption("between");
  const [from, to] = [page.getByLabel("Updated start"), page.getByLabel("Updated end")];
  await from.fill("2026-05-01");
  await to.fill("2026-05-20");
  const both = { updatedAt: { op: "between", value: ["2026-05-01", "2026-05-20"] } };
  await expect.poll(filters).toEqual(both);

  // The first part of the end is empty: half a date, and the last range stays.
  await to.focus();
  await page.keyboard.press("Backspace");
  await expect
    .poll(() => to.evaluate((input: HTMLInputElement) => input.validity.badInput))
    .toBe(true);
  await page.waitForTimeout(400);
  expect(await filters()).toEqual(both);
  // The other two: the field is empty, and nothing but the start filters.
  for (let part = 0; part < 2; part += 1) {
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Backspace");
  }
  await expect
    .poll(() => to.evaluate((input: HTMLInputElement) => input.validity.badInput))
    .toBe(false);
  await expect.poll(filters).toEqual({ updatedAt: { op: "gte", value: "2026-05-01" } });

  await to.fill("2026-04-30");
  await expect(page.getByRole("alert")).toHaveText("Not applied: the start is after the end.");
});

test("the clear button empties a field that holds half a number", async ({ page }) => {
  await waitForGrid(page);
  await filterButton(page, "Amount").click();
  await page.getByLabel("Operator").selectOption("between");
  const to = page.getByLabel("Amount end");
  await to.fill("30");
  await to.press("End");
  await to.press("e");
  const isHalf = () => to.evaluate((input: HTMLInputElement) => input.validity.badInput);
  expect(await isHalf()).toBe(true);
  await page.getByRole("button", { name: "Clear all filters" }).click();
  await expect.poll(isHalf).toBe(false);
});

test("enum Status filter applies immediately", async ({ page }) => {
  await waitForGrid(page);

  await filterButton(page, "Status").click();
  await page.getByLabel("Operator").selectOption("in");
  await page.getByLabel("ok").check();

  await expect
    .poll(async () => (await gridState(page)).columnFilters)
    .toEqual({ status: { op: "in", values: ["ok"] } });
});

test("clear-all removes chips and keeps programmatic filter", async ({ page }) => {
  await waitForGrid(page);
  await page.evaluate(() => {
    (
      window as unknown as {
        gridApi: {
          setFilter: (filter: unknown) => unknown;
          setColumnFilter: (columnId: string, filter: unknown) => unknown;
        };
      }
    ).gridApi.setFilter({
      kind: "predicate",
      predicate: { field: "status", op: "eq", value: "ok" },
    });
    (
      window as unknown as {
        gridApi: {
          setColumnFilter: (columnId: string, filter: unknown) => unknown;
        };
      }
    ).gridApi.setColumnFilter("account", { op: "contains", value: "Account" });
  });

  await expect(page.getByText("account Contains Account")).toBeVisible();
  await page.getByRole("button", { name: "Clear all filters" }).click();

  await expect.poll(async () => (await gridState(page)).columnFilters).toBeUndefined();
  expect((await gridState(page)).filter).toEqual({
    kind: "predicate",
    predicate: { field: "status", op: "eq", value: "ok" },
  });
});

test("filter popover is non-modal and passes axe", async ({ page }) => {
  await waitForGrid(page);

  await filterButton(page, "Account").click();
  const popover = page.locator("[data-bmesh-column-filter-popover]");

  await expect(popover).toBeVisible();
  await expect(popover).not.toHaveAttribute("role", "dialog");
  await expect(popover).not.toHaveAttribute("aria-modal", /.*/);
  await expect(page.locator("[data-bmesh-root]")).not.toHaveAttribute("aria-hidden", "true");

  const focusTrace: { inPopover: boolean; isFocusGuard: boolean }[] = [];
  for (let i = 0; i < 6; i += 1) {
    await page.keyboard.press("Tab");
    // A guard hands the focus on in the same turn; on a busy machine this can look in between.
    await page
      .waitForFunction(
        () => !document.activeElement?.hasAttribute("data-base-ui-focus-guard"),
        undefined,
        { timeout: 1_000 },
      )
      .catch(() => {});
    focusTrace.push(
      await page.evaluate(() => {
        const active = document.activeElement as HTMLElement | null;
        return {
          inPopover: active?.closest("[data-bmesh-column-filter-popover]") !== null,
          isFocusGuard: active?.hasAttribute("data-base-ui-focus-guard") ?? false,
        };
      }),
    );
  }
  expect(focusTrace.some((entry) => !entry.inPopover)).toBe(true);
  expect(focusTrace.every((entry) => !entry.isFocusGuard)).toBe(true);

  const results = await new AxeBuilder({ page }).analyze();
  expect(exemptBodyScroller(results.violations)).toEqual([]);
});

/** Puts a text on the clipboard as a user does, which every browser allows. */
const copyText = async (page: Page, text: string): Promise<void> => {
  await page.evaluate((value) => {
    const area = document.body.appendChild(document.createElement("textarea"));
    area.id = "copy-source";
    area.value = value;
    area.select();
  }, text);
  await page.keyboard.press("ControlOrMeta+c");
  await page.locator("#copy-source").evaluate((element) => element.remove());
};

for (const [pasted, kept] of [
  ["\u2212£5.00", /^-5(\.00)?$/],
  ["\u22121234.5", /^-1234\.5$/],
  ["-7", /^-7$/],
] as const) {
  test(`a pasted ${pasted} keeps its minus in a number filter, in Firefox too`, async ({
    page,
  }) => {
    await waitForGrid(page);
    await copyText(page, pasted);
    await filterButton(page, "Amount").click();
    const field = page.getByRole("spinbutton", { name: "Amount" });
    await field.focus();
    await page.keyboard.press("ControlOrMeta+v");
    await expect(field).toHaveValue(kept);
  });
}
