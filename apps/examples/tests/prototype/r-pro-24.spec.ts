/**
 * T-PX-24: the open row (R-PRO-24, §8.17), on the Items page skeleton (`rowClick: "open"`), whose
 * panel is app code.
 */
import { expect, test, type Page } from "@playwright/test";

interface Harness {
  interactionHost: { getOpenRow(): string | undefined };
}

const row = (page: Page, id: string) => page.locator(`[data-bmesh-row-id="${id}"]`);
const cell = (page: Page, id: string, column = "account") =>
  row(page, id).locator(`[data-bmesh-column-id="${column}"]`);
const panel = (page: Page) => page.getByTestId("item-panel");
const openRow = (page: Page) =>
  page.evaluate(() => (window as unknown as Harness).interactionHost.getOpenRow() ?? null);

test.beforeEach(async ({ page }) => {
  await page.goto("/?example=items");
  await expect(cell(page, "0")).toBeVisible();
});

test("T-PX-24 R-PRO-24: a click or Enter opens the row, which carries aria-current", async ({
  page,
}) => {
  await cell(page, "1").click();
  await expect(panel(page)).toContainText("Open item: Account 000001");
  await expect(row(page, "1")).toHaveAttribute("aria-current", "true");
  await expect(row(page, "1")).toHaveClass(/bmesh-row-open/);

  await page.keyboard.press("ArrowDown");
  await expect(cell(page, "2")).toBeFocused();
  expect(await openRow(page), "moving the focus opens nothing").toBe("1");
  await page.keyboard.press("Enter");
  await expect(panel(page)).toContainText("Open item: Account 000002");
  await expect(page.locator('[aria-current="true"]')).toHaveCount(1);
  await expect(row(page, "1")).not.toHaveClass(/bmesh-row-open/);

  // Escape in the panel is the app's: it closes and gives the focus back to the row.
  await panel(page).getByRole("button", { name: "Close" }).focus();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveText("No item open");
  await expect(row(page, "2").locator(":focus")).toHaveCount(1);
  await expect(page.locator('[aria-current="true"]')).toHaveCount(0);
});

test("T-PX-24 R-PRO-24: Shift, double-click, controls and a cell range do not open", async ({
  page,
}) => {
  await cell(page, "1").click({ modifiers: ["Shift"] });
  expect(await openRow(page)).toBeNull();

  // The first click of a double-click opens; the second changes nothing.
  await cell(page, "3").dblclick();
  expect(await openRow(page)).toBe("3");
  await cell(page, "5").dispatchEvent("click", { detail: 2, bubbles: true });
  expect(await openRow(page)).toBe("3");

  // A control inside the row.
  await row(page, "4").getByRole("button", { name: "More actions: Account 000004" }).click();
  await expect(row(page, "4").getByRole("menu")).toBeVisible();
  expect(await openRow(page)).toBe("3");

  // A drag over several cells makes a range and opens nothing.
  const from = (await cell(page, "6").boundingBox())!;
  const to = (await cell(page, "8", "amount").boundingBox())!;
  await page.mouse.move(from.x + 8, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + 8, to.y + to.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(cell(page, "7")).toHaveAttribute("aria-selected", "true");
  expect(await openRow(page)).toBe("3");
});
