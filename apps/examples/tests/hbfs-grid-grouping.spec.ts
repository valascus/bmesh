import { expect, test } from "@playwright/test";

test("groups, expands, and renders pinned summary rows", async ({ page }) => {
  await page.goto("/?example=grouping");
  await page.waitForFunction(() => "gridApi" in window, undefined, { timeout: 10_000 });
  await expect(page.locator("[data-hbfs-grid-root]")).toBeVisible();

  await expect(page.locator('[data-hbfs-grid-pinned-position="top"]')).toBeVisible();
  await expect(page.locator('[data-hbfs-grid-pinned-position="bottom"]')).toBeVisible();

  await page.getByRole("button", { name: "Column menu: Status" }).click();
  await page.getByRole("menuitem", { name: "Group by Status" }).click();

  const groupRow = page.locator('[data-hbfs-grid-row-id^="group:"]').first();
  await expect(groupRow).toBeVisible();
  await expect(groupRow).toHaveAttribute("aria-expanded", "false");

  await groupRow.getByRole("button").click();
  await expect(groupRow).toHaveAttribute("aria-expanded", "true");

  await page.getByRole("button", { name: "Column menu: Status" }).click();
  await expect(page.getByRole("menuitem", { name: "Ungroup Status" })).toBeVisible();
});
