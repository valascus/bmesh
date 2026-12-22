/**
 * T-PX-02: the truncation tooltip (R-PRO-02, WCAG 1.4.13), on the actions example whose account
 * column is `truncate`. The page clock drives the 500 ms rest, so nothing here waits for time.
 */
import { expect, test, type Page } from "@playwright/test";

interface Harness {
  gridApi: {
    setColumnWidth(columnId: string, width: number): unknown;
    focusCell(rowId: string, columnId: string): unknown;
    setSelection(selection: unknown): unknown;
    getSnapshot(): { selection: { kind: string; rowIds?: Set<string> } };
  };
}

const cell = (page: Page, rowId: string, columnId: string) =>
  page.locator(`[data-bmesh-row-id="${rowId}"] [data-bmesh-column-id="${columnId}"]`);
const tooltip = (page: Page) => page.locator(".bmesh-truncation-tooltip");
const overflows = (page: Page, rowId: string, columnId: string) =>
  cell(page, rowId, columnId).evaluate((el) => el.scrollWidth > el.clientWidth);

test.beforeEach(async ({ page }) => {
  await page.clock.install();
  await page.goto("/?example=actions");
  await expect(cell(page, "0", "account")).toHaveText("Account 000000");
});

/** A narrow account column; from here the clock only moves when the test says so. */
const truncate = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    (window as unknown as Harness).gridApi.setColumnWidth("account", 60);
  });
  await expect.poll(() => overflows(page, "0", "account")).toBe(true);
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000));
};

test("T-PX-02 R-PRO-02: the tooltip opens only when truncated, after 500 ms of rest", async ({
  page,
}) => {
  await cell(page, "0", "account").hover();
  await page.clock.runFor(1_000);
  await expect(tooltip(page), "the text fits").toHaveCount(0);

  await page.mouse.move(0, 0);
  await truncate(page);
  await cell(page, "0", "account").hover();
  await page.clock.runFor(450);
  await expect(tooltip(page)).toHaveCount(0);
  await page.clock.runFor(100);
  await expect(tooltip(page)).toHaveText("Account 000000");
  await expect(tooltip(page)).toHaveAttribute("aria-hidden", "true");
});

test("T-PX-02 R-PRO-02: the pointer can travel onto the tooltip and stay there", async ({
  page,
}) => {
  await truncate(page);
  const box = (await cell(page, "0", "account").boundingBox())!;
  const x = box.x + 10;
  await page.mouse.move(x, box.y + box.height / 2);
  await page.clock.runFor(600);
  await expect(tooltip(page)).toBeVisible();

  // Pixel by pixel, as a hand does: a gap under the cell would be a stop on the next row.
  const target = (await tooltip(page).boundingBox())!;
  const end = target.y + target.height / 2;
  await page.mouse.move(x, end, { steps: Math.ceil(end - box.y) });
  await page.clock.runFor(1_000);
  await expect(tooltip(page)).toHaveText("Account 000000");
});

test("T-PX-02 R-PRO-02: Escape closes it, keeping the focus and the selection", async ({
  page,
}) => {
  await truncate(page);
  await page.evaluate(() => {
    const { gridApi } = window as unknown as Harness;
    gridApi.setSelection({ kind: "explicit", rowIds: new Set(["1"]) });
    gridApi.focusCell("0", "account");
  });
  await page.clock.runFor(100);
  await expect(cell(page, "0", "account")).toBeFocused();
  await page.clock.runFor(600);
  await expect(tooltip(page)).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(tooltip(page)).toHaveCount(0);
  await expect(cell(page, "0", "account")).toBeFocused();
  await expect(page.locator('[data-bmesh-row-id="1"]')).toHaveAttribute("aria-selected", "true");
});

test("T-PX-02 R-PRO-02: an amount is never truncated, however narrow the column is set", async ({
  page,
}) => {
  await page.evaluate(() => {
    (window as unknown as Harness).gridApi.setColumnWidth("amount", 20);
  });
  await expect
    .poll(async () => (await cell(page, "0", "amount").boundingBox())!.width)
    .toBeLessThan(140);
  expect(await overflows(page, "0", "amount")).toBe(false);
});
