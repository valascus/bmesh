/** Its own file: a headless browser hides its scrollbars unless it is started without that flag. */
import { expect, test } from "@playwright/test";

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
