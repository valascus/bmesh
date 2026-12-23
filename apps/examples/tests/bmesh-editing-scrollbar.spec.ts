/** Its own file: a headless browser hides its scrollbars unless it is started without that flag. */
import { expect, test, type Page } from "@playwright/test";

test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });
test.skip(({ browserName }) => browserName === "firefox", "headless Firefox has no scrollbars");

test("T-ED-07 pressing the scrollbar does not leave the editor", async ({ page }) => {
  await page.goto("/?example=editing");
  const cell = page.locator('[data-bmesh-row-id="PAY-0002"] [data-bmesh-column-id="amount"]');
  const editor = page.locator(".bmesh-edit-host .bmesh-edit-input");
  await cell.dblclick();
  await editor.fill("15");
  const bar = await page.locator(".bmesh-viewport").evaluate((node) => {
    const element = node as HTMLElement;
    const box = element.getBoundingClientRect();
    return { width: element.offsetWidth - element.clientWidth, x: box.right - 4, y: box.top + 9 };
  });
  expect(bar.width).toBeGreaterThan(0);
  await page.mouse.click(bar.x, bar.y + 200);
  await page.mouse.click(bar.x, bar.y);
  await expect(editor).toHaveValue("15");
  await expect(editor).toBeFocused();
  await expect(page.locator(".bmesh-edit-mark")).toHaveCount(0);
});

test("T-ED-07 right to left the scrollbar is on the left: pressing it saves nothing", async ({
  page,
}) => {
  await page.goto("/?example=editing");
  await page.locator('select:has(option[value="rtl"])').selectOption("rtl");
  await expect(page.locator(".bmesh-viewport")).toHaveCSS("direction", "rtl");
  const cell = page.locator('[data-bmesh-row-id="PAY-0002"] [data-bmesh-column-id="payee"]');
  const editor = page.locator(".bmesh-edit-host .bmesh-edit-input");
  await cell.dblclick();
  await editor.fill("half typ");
  const bar = await page.locator(".bmesh-viewport").evaluate((node) => {
    const element = node as HTMLElement;
    const box = element.getBoundingClientRect();
    return { width: element.offsetWidth - element.clientWidth, x: box.left + 4, y: box.top + 200 };
  });
  expect(bar.width).toBeGreaterThan(0);
  await page.mouse.click(bar.x, bar.y);
  await expect(editor).toHaveValue("half typ");
  await expect(editor).toBeFocused();
  await expect(page.locator(".bmesh-edit-mark")).toHaveCount(0);
});

/**
 * A busy browser has no idle time, so the rows wait for the rest of their columns; the edited row was taken
 * out of the document then, as soon as it was just out of sight.
 */
const neverIdle = (page: Page): Promise<unknown> =>
  page.addInitScript(() => {
    window.requestIdleCallback = () => 0;
  });

for (const [order, meanwhile] of [
  ["is released at once", () => {}],
  ["is released late", (page) => page.waitForTimeout(700)],
  [
    "has an answer land before its release",
    async (page) => {
      await page.evaluate(() => {
        const buttons = [...document.querySelectorAll("button")];
        buttons.find(({ textContent }) => textContent === "Refresh")!.click(); // the focus stays
      });
      await page.waitForTimeout(100);
    },
  ],
  [
    "has the grid drawn again before its release",
    async (page) => {
      await page.setViewportSize({ width: 1000, height: 640 });
      await page.waitForTimeout(100);
    },
  ],
] as [string, (page: Page) => unknown][]) {
  test(`T-ED-07 on a busy computer a press of the scrollbar that ${order} does not leave the editor`, async ({
    page,
  }) => {
    await neverIdle(page);
    await page.goto("/?example=editing");
    const row = page.locator('[data-bmesh-row-id="PAY-0002"]');
    const editor = page.locator(".bmesh-edit-host .bmesh-edit-input");
    await row.locator('[data-bmesh-column-id="amount"]').dblclick();
    await editor.fill("15");
    const viewport = page.locator(".bmesh-viewport");
    const box = (await viewport.boundingBox())!;
    const scrollTop = (): Promise<number> => viewport.evaluate((element) => element.scrollTop);
    await page.mouse.move(box.x + box.width - 4, box.y + 209);
    await page.mouse.down();
    await meanwhile(page);
    await page.mouse.up();
    // Every place where the row is only just out of sight: the animation of a scroll skips some.
    for (let top = 0; top <= 480; top += 32) {
      await viewport.evaluate((element, to) => element.scrollTo({ top: to }), top);
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => done(0))));
      await expect(row, `at ${top}`).toBeAttached();
    }
    expect(await scrollTop()).toBeGreaterThan(400);
    await expect(editor).toHaveValue("15");
    await expect(editor).toBeFocused();
    await expect(page.locator(".bmesh-edit-mark")).toHaveCount(0);
  });
}
