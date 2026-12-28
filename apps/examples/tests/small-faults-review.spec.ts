/** What the review of the small faults found, in a browser. */
import { expect, test, type Page } from "@playwright/test";

/** The cell or header with the focus, as "row.column". */
const focused = (page: Page) =>
  page.evaluate(() => {
    const element = document.activeElement;
    const row = element?.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id");
    return `${row ?? element?.getAttribute("role")}.${element?.getAttribute("data-bmesh-column-id")}`;
  });

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true });

  test("one tap on a cell puts the focus on it, not on the first header", async ({ page }) => {
    await page.goto("/?example=interactions");
    const cell = page.locator(
      '[role="row"][data-bmesh-row-id="2"] [role="gridcell"][data-bmesh-column-id="amount"]',
    );
    await expect(cell).toBeVisible();
    await cell.tap();
    await expect(page.locator('[role="row"][data-bmesh-row-id="2"]')).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page.waitForTimeout(200); // the grid looks after the focus in the next frame
    expect(await focused(page)).toBe("2.amount");
    // With the focus on the header, Enter of a keyboard sorted the list.
    await page.keyboard.press("Enter");
    await expect(page.locator('[role="columnheader"][aria-sort="ascending"]')).toHaveCount(0);
  });
});

test("Tab goes through the controls of a detail row, and out of it", async ({ page }) => {
  await page.goto("/?example=detail");
  const cell = page.locator(
    '[role="row"][data-bmesh-row-id="0"] [role="gridcell"][data-bmesh-column-id="id"]',
  );
  await cell.click();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".bmesh-detail-content")).toBeVisible();
  await page.evaluate(() => {
    const form = document.createElement("div");
    form.innerHTML = '<input id="one"><button id="two">two</button>';
    document.querySelector(".bmesh-detail-content")!.append(form);
  });
  await page.waitForTimeout(100);
  await cell.focus();
  await page.keyboard.press("Tab");
  await expect(page.locator("#one")).toBeFocused({ timeout: 1000 });
  await page.keyboard.press("Tab");
  await expect(page.locator("#two")).toBeFocused({ timeout: 1000 });
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  expect(await focused(page)).toBe("0.id");
});

test("an amount pasted into a filter keeps its minus, as a total shows it", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/?example=filtering");
  await page.getByRole("button", { name: "Filter: Amount" }).click();
  await page.evaluate(() => navigator.clipboard.writeText("\u2212£5.00"));
  const field = page.getByRole("spinbutton", { name: "Amount" });
  await field.focus();
  await page.keyboard.press("ControlOrMeta+v");
  await expect(field).toHaveValue(/^-5(\.00)?$/, { timeout: 1000 });
});
