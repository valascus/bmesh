import { expect, test } from "@playwright/test";

test("a patched cell receives a direction-aware flash attribute that clears", async ({ page }) => {
  await page.goto("/?example=live");
  await page.waitForFunction(() => "patchRow" in window, undefined, { timeout: 10_000 });
  await expect(page.locator("[data-hbfs-grid-root]")).toBeVisible();

  // Target the patched data row directly by id — aria-rowindex is offset by the pinned summary rows.
  const cell = page.locator('[data-hbfs-grid-row-id="0"] [data-hbfs-grid-column-id="amount"]');
  await expect(cell).toBeVisible();
  const before = Number((await cell.textContent())?.replace(/[^0-9.-]/g, "") ?? "0");

  await page.evaluate((next) => {
    (window as unknown as { patchRow: (id: string, u: Record<string, unknown>) => void }).patchRow(
      "0",
      { amount: next },
    );
  }, before + 100);

  await expect(cell).toHaveAttribute("data-hbfs-grid-cell-flash", "up");
  // The flash clears after the themed duration (600ms) + a margin.
  await expect(cell).not.toHaveAttribute("data-hbfs-grid-cell-flash", /.*/, { timeout: 2_000 });
});

test("a downward patch flashes the cell down", async ({ page }) => {
  await page.goto("/?example=live");
  await page.waitForFunction(() => "patchRow" in window, undefined, { timeout: 10_000 });
  await expect(page.locator("[data-hbfs-grid-root]")).toBeVisible();

  // Target the patched data row directly by id — aria-rowindex is offset by the pinned summary rows.
  const cell = page.locator('[data-hbfs-grid-row-id="0"] [data-hbfs-grid-column-id="amount"]');
  await expect(cell).toBeVisible();
  const before = Number((await cell.textContent())?.replace(/[^0-9.-]/g, "") ?? "0");

  await page.evaluate((next) => {
    (window as unknown as { patchRow: (id: string, u: Record<string, unknown>) => void }).patchRow(
      "0",
      { amount: next },
    );
  }, before - 50);

  await expect(cell).toHaveAttribute("data-hbfs-grid-cell-flash", "down");
  await expect(cell).not.toHaveAttribute("data-hbfs-grid-cell-flash", /.*/, { timeout: 2_000 });
});

test("the ticker drives repeated flashes without crashing the grid", async ({ page }) => {
  await page.goto("/?example=live");
  await page.waitForFunction(() => "patchRow" in window, undefined, { timeout: 10_000 });
  await expect(page.locator("[data-hbfs-grid-root]")).toBeVisible();

  await page.getByRole("button", { name: "Start ticker" }).click();
  await expect(page.locator("[data-hbfs-grid-cell-flash]").first()).toBeVisible({ timeout: 3_000 });
  await page.getByRole("button", { name: "Stop ticker" }).click();
  await expect(page.locator("[data-hbfs-grid-root]")).toBeVisible();
});
