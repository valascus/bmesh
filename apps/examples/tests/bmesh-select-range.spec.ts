import { expect, test } from "@playwright/test";

// The 100k-row example: only a window of it is ever loaded.
test("T-RR-02 Shift+click selects across rows that are not loaded, and unticking says how many", async ({
  page,
}) => {
  await page.goto("/?example=select-all");
  const row = (id: string) => page.locator(`[data-bmesh-row-id="${id}"]`);
  const ids = page.locator("[data-bmesh-row-id]");
  await ids.first().waitFor();
  const first = (await ids.nth(2).getAttribute("data-bmesh-row-id"))!;
  await row(first).locator("[data-bmesh-column-id]").first().click();
  await expect(row(first)).toHaveAttribute("aria-selected", "true");

  // Far down, as with the scrollbar: what is in between was never on screen.
  const viewport = page.locator(".bmesh-viewport");
  const rowHeight = (await row(first).boundingBox())!.height;
  await viewport.evaluate((el, top) => el.scrollTo({ top }), 700 * rowHeight);
  const target = page.locator('[data-bmesh-row-id][aria-rowindex="706"]');
  await target.waitFor();
  const last = (await target.getAttribute("data-bmesh-row-id"))!;
  await row(last)
    .locator("[data-bmesh-column-id]")
    .first()
    .click({ modifiers: ["Shift"] });

  // aria-rowindex counts the header: rows 3 to 705 of the list.
  const banner = page.locator(".bmesh-select-all-banner");
  await expect(banner).toContainText("703 selected");
  await expect(row(last)).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("[data-bmesh-ranging]")).toHaveCount(0);
  await viewport.evaluate((el, top) => el.scrollTo({ top }), 350 * rowHeight);
  const middle = page.locator('[data-bmesh-row-id][aria-rowindex="355"]');
  await expect(middle).toHaveAttribute("aria-selected", "true");
  await viewport.evaluate((el) => el.scrollTo({ top: 0 }));
  const above = page.locator('[data-bmesh-row-id][aria-rowindex="3"]');
  await expect(above).toBeVisible();
  await expect(above).not.toHaveAttribute("aria-selected", "true");

  // Select-all, then one row less: not "all" any more.
  await viewport.focus();
  await page.keyboard.press("ControlOrMeta+a");
  await expect(banner).toContainText("All matching rows selected");
  await row(first)
    .locator("[data-bmesh-column-id]")
    .first()
    .click({ modifiers: ["ControlOrMeta"] });
  await expect(banner).toContainText(/99,?999 selected/);
});
