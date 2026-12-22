/**
 * T-PX-28: tree rows as in the prototype (R-PRO-28, §8.7), on the child-rows example. Row "0" and
 * every second row after it is split into three lines; the first request for row "2" fails.
 */
import { expect, test, type Page } from "@playwright/test";

interface Line {
  id: string;
  amount: number;
}
interface Harness {
  gridApi: {
    getRow(id: string): Line | undefined;
    getSnapshot(): { totalCount?: number };
    setFilter(filter: unknown): unknown;
    toggleChildren(id: string): unknown;
    invalidateRow(id: string): unknown;
  };
  interactionHost: { getOpenRow(): string | undefined };
  adapter: { getChildren(id: string, ctx: unknown): Promise<unknown> };
  queryLog: unknown[];
  asked: string[];
  /** Answers wait for this one. */
  hold?: Promise<void>;
}

const row = (page: Page, id: string) => page.locator(`[data-bmesh-row-id="${id}"]`);
const chevron = (page: Page, id: string) => row(page, id).locator("[data-bmesh-tree-toggle]");
const asked = (page: Page) => page.evaluate(() => (window as unknown as Harness).asked);

test.beforeEach(async ({ page }) => {
  await page.goto("/?example=child-rows");
  await expect(row(page, "0")).toBeVisible();
  await page.evaluate(() => {
    const w = window as unknown as Harness;
    const send = w.adapter.getChildren.bind(w.adapter);
    w.asked = [];
    w.adapter.getChildren = async (id, ctx) => {
      w.asked.push(id);
      await w.hold;
      return send(id, ctx);
    };
  });
});

test("T-PX-28 R-PRO-28: the chevron shows and hides the lines, loaded once", async ({ page }) => {
  // In the first visible column, on parents only.
  const first = row(page, "0").getByRole("gridcell").first();
  await expect(first.locator("[data-bmesh-tree-toggle]")).toHaveAccessibleName(
    /^Show the 3 lines of /,
  );
  await expect(chevron(page, "1")).toHaveCount(0);
  await expect(row(page, "0")).toHaveAttribute("aria-expanded", "false");

  // The answer waits until the loading row was seen.
  await page.evaluate(() => {
    const w = window as unknown as Harness & { release: () => void };
    w.hold = new Promise((resolve) => (w.release = resolve));
  });
  await chevron(page, "0").click();
  await expect(row(page, "children:0")).toHaveText("Loading lines");
  await expect(row(page, "children:0")).toHaveAttribute("aria-busy", "true");
  await page.evaluate(() => (window as unknown as { release: () => void }).release());
  await expect(row(page, "child:0/0/3")).toBeVisible();
  await expect(row(page, "0")).toHaveAttribute("aria-expanded", "true");
  await expect(chevron(page, "0")).toHaveAccessibleName(/^Hide the 3 lines of /);
  for (const id of ["child:0/0/1", "child:0/0/2", "child:0/0/3"]) {
    await expect(row(page, id)).toHaveAttribute("aria-level", "2");
  }

  await chevron(page, "0").click();
  await expect(row(page, "child:0/0/1")).toHaveCount(0);
  await chevron(page, "0").click();
  await expect(row(page, "child:0/0/1")).toBeVisible();
  expect(await asked(page)).toEqual(["0"]);
});

test("T-PX-28 R-PRO-28: a failure offers Retry; one request per retry", async ({ page }) => {
  await chevron(page, "2").click();
  await expect(row(page, "children:2")).toContainText("Lines could not be loaded");
  await row(page, "children:2").getByRole("button", { name: "Try again" }).click();
  await expect(row(page, "child:2/2/3")).toBeVisible();
  expect(await asked(page)).toEqual(["2", "2"]);
});

test("T-PX-28 R-PRO-28: lines are not counted, selected, sorted or filtered", async ({ page }) => {
  const total = () =>
    page.evaluate(() => (window as unknown as Harness).gridApi.getSnapshot().totalCount);
  const before = await total();
  await chevron(page, "0").click();
  await expect(row(page, "child:0/0/3")).toBeVisible();
  await row(page, "child:0/0/1").getByRole("gridcell").first().click();
  await page.keyboard.press("Space");
  expect(await total()).toBe(before);
  await expect(page.locator("[data-bmesh-row-id].bmesh-row-selected")).toHaveCount(0);
  await expect(row(page, "child:0/0/1")).not.toHaveAttribute("aria-selected", "true");

  // The lines add up to the parent (R-PRO-51) and stay under it, in their own order.
  const cents = await page.evaluate(() => {
    const { gridApi } = window as unknown as Harness;
    return ["0", "child:0/0/1", "child:0/0/2", "child:0/0/3"].map((id) =>
      Math.round(gridApi.getRow(id)!.amount * 100),
    );
  });
  expect(cents[1]! + cents[2]! + cents[3]!).toBe(cents[0]);
  await page.evaluate(() =>
    (window as unknown as Harness).gridApi.setFilter({
      kind: "predicate",
      predicate: { field: "amount", op: "eq", value: 100 },
    }),
  );
  await expect(row(page, "1")).toHaveCount(0);
  await expect(row(page, "child:0/0/3")).toBeVisible();
  expect(await asked(page)).toEqual(["0"]);
});

test("T-PX-28 R-PRO-28: lines are reached and opened with the keyboard", async ({ page }) => {
  await row(page, "0").getByRole("gridcell").first().click();
  await page.keyboard.press("ArrowRight");
  await expect(row(page, "child:0/0/1")).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await expect(row(page, "child:0/0/1").getByRole("gridcell").first()).toBeFocused();
  await page.keyboard.press("Enter");
  expect(
    await page.evaluate(() => (window as unknown as Harness).interactionHost.getOpenRow()),
  ).toBe("child:0/0/1");
  await page.keyboard.press("ArrowLeft");
  await expect(row(page, "0").getByRole("gridcell").first()).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(row(page, "child:0/0/1")).toHaveCount(0);
});

test("T-PX-28 R-PRO-28: lines that appear above the view move nothing (E-162)", async ({
  page,
}) => {
  await chevron(page, "0").click();
  await expect(row(page, "child:0/0/3")).toBeVisible();
  await chevron(page, "0").click();
  await page.locator(".bmesh-viewport").evaluate((element) => element.scrollTo(0, 40 * 32));
  await expect(row(page, "45")).toBeVisible();
  const top = async () => (await row(page, "45").boundingBox())!.y;
  const before = await top();
  await page.evaluate(() => {
    const w = window as unknown as Harness;
    w.queryLog.length = 0;
    w.gridApi.toggleChildren("0");
  });
  await page.waitForTimeout(300);
  expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(1);
  expect(await page.evaluate(() => (window as unknown as Harness).queryLog.length)).toBe(0);
});

test("T-PX-28 R-PRO-28: a Split action reads the lines again", async ({ page }) => {
  await chevron(page, "0").click();
  await expect(row(page, "child:0/0/3")).toBeVisible();
  // The answer waits until the loading row was seen.
  await page.evaluate(() => {
    const w = window as unknown as Harness & { release: () => void };
    w.hold = new Promise((resolve) => (w.release = resolve));
    w.gridApi.invalidateRow("0");
  });
  await expect(row(page, "children:0")).toHaveText("Loading lines");
  await page.evaluate(() => (window as unknown as { release: () => void }).release());
  await expect(row(page, "child:0/0/3")).toBeVisible();
  expect(await asked(page)).toEqual(["0", "0"]);
});
