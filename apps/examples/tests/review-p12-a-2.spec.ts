/** Second adversarial review of P12 cell mode, in a real browser. */
import { expect, test } from "@playwright/test";

test.use({
  launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] },
  permissions: ["clipboard-read", "clipboard-write"],
});

const at = (rowId: string, columnId: string): string =>
  `[data-bmesh-row-id="${rowId}"] [data-bmesh-column-id="${columnId}"]`;

test("R2-31 right to left: pressing the scrollbar does not commit the editor", async ({ page }) => {
  await page.goto("/?example=editing");
  await page.locator('select:has(option[value="rtl"])').selectOption("rtl");
  await page.waitForTimeout(200);
  const cell = page.locator(at("PAY-0002", "payee"));
  const editor = page.locator(".bmesh-edit-host .bmesh-edit-input");
  await cell.dblclick();
  await editor.fill("half typ");
  const bar = await page.locator(".bmesh-viewport").evaluate((node) => {
    const element = node as HTMLElement;
    const box = element.getBoundingClientRect();
    return {
      width: element.offsetWidth - element.clientWidth,
      left: element.clientLeft,
      x: box.left + 4,
      y: box.top + 200,
      dir: getComputedStyle(element).direction,
    };
  });
  expect(bar.width).toBeGreaterThan(0);
  await page.mouse.click(bar.x, bar.y);
  await page.waitForTimeout(2500); // the example's server answers after 1.5 s
  expect.soft(await page.locator(at("PAY-0002", "version")).textContent()).toContain("1");
  await expect(editor).toHaveValue("half typ", { timeout: 1000 });
});

test("R2-30 Ctrl+C held on a failed cell while the page is busy: the grid's text stays its own", async ({
  page,
}) => {
  await page.goto("/?example=editing");
  const cell = page.locator('[data-bmesh-row-id="PAY-0002"] [data-bmesh-column-id="amount"]');
  const formatted = () =>
    page.evaluate(() =>
      (
        window as never as { gridApi: { getFormattedCellValue(a: string, b: string): string } }
      ).gridApi.getFormattedCellValue("PAY-0002", "amount"),
    );
  const before = await formatted();
  await page.getByLabel(/Server answers after/).selectOption("0");
  await page.getByRole("button", { name: "Fail the next save" }).click();
  await cell.dblclick();
  const editor = page.locator(".bmesh-edit-host .bmesh-edit-input");
  await editor.fill("4321");
  await editor.press("Enter");
  await expect(cell).toHaveAttribute("aria-invalid", "true");
  await expect(cell).toBeFocused();
  await page.keyboard.down("Control");
  await page.evaluate(
    () =>
      void setTimeout(() => {
        const end = performance.now() + 700;
        while (performance.now() < end);
      }, 20),
  );
  await page.waitForTimeout(60);
  await Promise.all([page.keyboard.down("c"), page.keyboard.down("c"), page.keyboard.down("c")]);
  await page.keyboard.up("c");
  await page.keyboard.up("Control");
  await page.waitForTimeout(200);
  expect.soft(await formatted()).toBe(before);
  // Another cell of the row is saved: the grid writes the cells of the row again.
  await page.locator('[data-bmesh-row-id="PAY-0002"] [data-bmesh-column-id="payee"]').dblclick();
  await editor.fill("Other");
  await editor.press("Enter");
  await expect(page.locator(".bmesh-edit-mark")).toHaveCount(1);
  await cell.focus();
  await cell.press("Escape"); // drops the failed value
  await expect(page.locator(".bmesh-edit-mark")).toHaveCount(0);
  await expect(cell).toContainText(before, { timeout: 2000 });
});
