/** Review of P12 stream (a): what needs a real `<input>`. */
import { expect, test } from "@playwright/test";

test("a text with a line break keeps it when something is added to it", async ({ page }) => {
  await page.route(/examples\/editing\.tsx/, async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    await route.fulfill({ response, body: body.replaceAll("Supplier ", "Line one\\nLine two ") });
  });
  await page.goto("/?example=editing");
  const cell = page.locator('[data-bmesh-row-id="PAY-0001"] [data-bmesh-column-id="payee"]');
  await expect(cell).toContainText("Line two");
  await cell.dblclick();
  const input = page.locator(".bmesh-edit-host .bmesh-edit-input");
  await input.press("End");
  await page.keyboard.type("!");
  await input.press("Enter");
  // The mark holds the value that is sent.
  await expect(cell.locator(".bmesh-edit-mark")).toHaveText(/Line one\nLine two 0!/, {
    useInnerText: false,
  });
});
