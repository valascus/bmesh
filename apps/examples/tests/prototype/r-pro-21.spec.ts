/**
 * T-PX-21: runtime density and look (R-PRO-21), on the Items page skeleton, whose controls drive
 * the `density` and `look` options.
 */
import { expect, test, type Page } from "@playwright/test";

interface Harness {
  queryLog: unknown[];
}

const root = (page: Page) => page.locator('[data-bmesh-part="root"]');
const body = (page: Page) => page.locator(".bmesh-viewport");
const row = (page: Page, id: string) => page.locator(`[data-bmesh-row-id="${id}"]`);
const height = async (page: Page, selector: string) =>
  (await page.locator(selector).first().boundingBox())!.height;
/** A header cell, without the header row's own border. */
const HEADER_CELL = '.bmesh-header-cell[data-bmesh-column-id="amount"]';
/** The first row fully or partly below the top of the Body. */
const firstVisible = (page: Page) =>
  body(page).evaluate((el) => {
    const top = el.getBoundingClientRect().top;
    const rows = [...el.querySelectorAll<HTMLElement>("[data-bmesh-row-id]")]
      .map((r) => ({ id: r.dataset.bmeshRowId!, box: r.getBoundingClientRect() }))
      .filter((r) => r.box.bottom > top + 1)
      .sort((a, b) => a.box.top - b.box.top);
    return rows[0]?.id;
  });

test.beforeEach(async ({ page }) => {
  await page.goto("/?example=items");
  await expect(row(page, "0")).toBeVisible();
});

test("T-PX-21 R-PRO-21: a density change keeps the first visible row and asks for nothing", async ({
  page,
}) => {
  await page.getByLabel("Row height").selectOption("36");
  await expect.poll(() => height(page, '[data-bmesh-row-id="0"]')).toBe(36);
  await expect.poll(() => height(page, HEADER_CELL)).toBe(36);
  await body(page).evaluate((el) => el.scrollTo(0, 100 * 36));
  await expect(row(page, "100")).toBeVisible();
  await page.evaluate(() => void ((window as unknown as Harness).queryLog.length = 0));

  for (const [rows, rowHeight, headerHeight] of [
    ["28", 28, 32],
    ["44", 44, 36],
    ["36", 36, 36],
  ] as const) {
    await page.getByLabel("Row height").selectOption(rows);
    await expect.poll(() => height(page, '[data-bmesh-row-id="100"]')).toBe(rowHeight);
    await expect.poll(() => height(page, HEADER_CELL)).toBe(headerHeight);
    await expect.poll(() => firstVisible(page)).toBe("100");
  }
  expect(await page.evaluate(() => (window as unknown as Harness).queryLog.length)).toBe(0);
});

test("T-PX-21 R-PRO-21: banded rows and line styles", async ({ page }) => {
  const background = (id: string) =>
    row(page, id).evaluate((el) => getComputedStyle(el).backgroundColor);
  const lines = () =>
    row(page, "1")
      .locator('[data-bmesh-column-id="amount"]')
      .evaluate((el) => {
        const style = getComputedStyle(el);
        // The borders keep their width; a line that is off is transparent.
        const row = getComputedStyle(el.closest("[data-bmesh-row-id]")!);
        return {
          under: row.borderBottomColor !== "rgba(0, 0, 0, 0)",
          between: style.borderRightColor !== "rgba(0, 0, 0, 0)",
        };
      });
  // The checkbox says what one sees from the first frame on (T-CP-38).
  await expect(page.getByLabel("Banded rows")).toBeChecked();
  await expect(root(page)).toHaveAttribute("data-look-banded", "true");
  await expect.poll(async () => (await background("1")) !== (await background("2"))).toBe(true);
  await page.getByLabel("Banded rows").uncheck();
  await expect.poll(async () => (await background("1")) === (await background("2"))).toBe(true);
  // A pinned pane takes the row's background: it must hide the cells that scroll under it.
  await expect(row(page, "1").locator(".bmesh-pane-start")).not.toHaveCSS(
    "background-color",
    "rgba(0, 0, 0, 0)",
  );

  await page.getByLabel("Lines").selectOption("all");
  await expect.poll(lines).toEqual({ under: true, between: true });
  await page.getByLabel("Lines").selectOption("none");
  await expect.poll(lines).toEqual({ under: false, between: false });
  await page.getByLabel("Lines").selectOption("horizontal");
  await expect.poll(lines).toEqual({ under: true, between: false });
});
