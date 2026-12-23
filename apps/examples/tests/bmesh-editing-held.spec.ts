/** T-ED-37: what the user sees around a saved row that stays until rows load (DV-12-23). */
import { expect, test, type Page } from "@playwright/test";

const open = async (page: Page, delay = 0): Promise<void> => {
  // Pages of 100 rows, as from a server; the example reads all 500 at once.
  await page.route(/examples\/editing\.tsx/, async (route) => {
    const response = await route.fetch();
    const body = (await response.text())
      .replace(
        /locale: "en-GB",\s*interaction/,
        'locale: "en-GB", maxRowsPerRequest: 100, interaction',
      )
      .replace(
        "return Promise.resolve(ok({",
        `return new Promise((done) => setTimeout(done, ${delay})).then(() => ok({`,
      );
    expect(body).toContain("maxRowsPerRequest: 100");
    expect(body).toContain(`setTimeout(done, ${delay})`);
    await route.fulfill({ response, body });
  });
  await page.goto("/?example=editing");
  await page.getByLabel("Server answers after").selectOption({ label: "0 s" });
  await page.getByRole("columnheader", { name: /Amount/ }).click();
  await expect(page.locator('[data-bmesh-row-id="PAY-0001"]')).toBeVisible();
  // PAY-0001 is first in both orders; PAY-0002 is second only before the sort.
  await expect.poll(async () => (await shown(page))[1] ?? "PAY-0002").not.toBe("PAY-0002");
};
/** The rows that are in the viewport, from the top. */
const shown = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const box = document.querySelector(".bmesh-viewport")!.getBoundingClientRect();
    const head = document.querySelector("[role=columnheader]")!.getBoundingClientRect().bottom;
    return [...document.querySelectorAll<HTMLElement>("[data-bmesh-row-id^=PAY]")]
      .map((row) => ({ id: row.dataset.bmeshRowId!, at: row.getBoundingClientRect() }))
      .filter(({ at }) => at.top >= head - 1 && at.bottom <= box.bottom + 1)
      .sort((a, b) => a.at.top - b.at.top)
      .map(({ id }) => id)
      .filter((id, i, all) => all.indexOf(id) === i);
  });
const amount = (page: Page, id: string) =>
  page.locator(`[data-bmesh-row-id="${id}"] [data-bmesh-column-id="amount"]`);
const save = async (page: Page, id: string, value: string): Promise<void> => {
  await amount(page, id).dblclick();
  await page.locator(".bmesh-edit-host .bmesh-edit-input").fill(value);
  await page.keyboard.press("Enter");
  await expect(amount(page, id)).not.toHaveAttribute("aria-busy", /.*/);
  await expect(page.locator(".bmesh-edit-host .bmesh-edit-input")).toHaveCount(0);
};
const scrollTo = async (page: Page, top: number): Promise<void> => {
  await page.locator(".bmesh-viewport").evaluate((element, y) => (element.scrollTop = y), top);
  await page.waitForTimeout(400);
};

test("T-ED-37 a small scroll, with everything on screen loaded, leaves the saved row where it is", async ({
  page,
}) => {
  await open(page);
  const before = await shown(page);
  const id = before[6]!;
  await save(page, id, "99999");
  expect(await shown(page)).toEqual(before);
  await scrollTo(page, 40);
  expect(await shown(page)).toContain(id);
});

test("T-ED-37 the end of the list is there while a saved row is being edited", async ({ page }) => {
  await open(page);
  const before = await shown(page);
  // Their real places are near the row that the user jumps to.
  await save(page, before[2]!, "4000.5");
  await save(page, before[3]!, "3900.5");
  await amount(page, before[2]!).dblclick();
  const height = (): Promise<number> =>
    page.locator(".bmesh-viewport").evaluate((element) => element.scrollHeight);
  const whole = await height();
  await scrollTo(page, whole * 0.76);
  expect(await height()).toBeGreaterThan(whole - 100);
});

test("T-ED-37 in no frame is a row there twice, and the scroll position and a focus elsewhere stay", async ({
  page,
}) => {
  await open(page, 120);
  const before = await shown(page);
  await save(page, before[4]!, "1.5");
  // The cell with the focus of the grid goes to a place that is not loaded.
  await save(page, before[2]!, "4000.5");
  const button = page.getByRole("button", { name: "Refresh" });
  await button.focus();
  await page.evaluate(() => {
    const frames: string[][] = [];
    Object.assign(window, { frames });
    const look = (): void => {
      const box = document.querySelector(".bmesh-viewport")!.getBoundingClientRect();
      // One pane has each row once.
      const rows = [...document.querySelectorAll<HTMLElement>('[data-bmesh-column-id="amount"]')]
        .map((cell) => cell.closest<HTMLElement>("[data-bmesh-row-id^=PAY]"))
        .filter((row): row is HTMLElement => row !== null)
        .filter((row) => {
          const at = row.getBoundingClientRect();
          return at.bottom > box.top && at.top < box.bottom;
        });
      frames.push(rows.map((row) => row.dataset.bmeshRowId!));
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  for (const top of [900, 2_600, 3_400, 9_000, 3_000, 0]) {
    await scrollTo(page, top);
    // It takes in what left from above: two rows at most.
    const now = await page.locator(".bmesh-viewport").evaluate((element) => element.scrollTop);
    expect(Math.abs(now - top)).toBeLessThanOrEqual(64);
    await expect(button).toBeFocused();
  }
  const frames = await page.evaluate(() => (window as unknown as { frames: string[][] }).frames);
  expect(frames.length).toBeGreaterThan(30);
  expect(frames.filter((ids) => new Set(ids).size < ids.length)).toEqual([]);
  expect(await shown(page)).not.toContain(before[2]);
});
