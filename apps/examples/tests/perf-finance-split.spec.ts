import { expect, test } from "@playwright/test";

// Smoke render of the master plan 10.1 reference fixture: two grids, rows visible in both after the
// seeded 120 ms +- 40 ms latency. Perf budgets are measured by the perf harness, not here.
test("perf-finance-split renders rows in both grids", async ({ page }) => {
  await page.goto("/?example=perf-finance-split");

  const grids = page.locator("[data-perf-grid]");
  await expect(grids).toHaveCount(2);

  for (const label of ["Left grid", "Right grid"]) {
    const grid = page.locator(`[data-perf-grid="${label}"]`);
    await expect(grid.locator("[data-bmesh-root]")).toBeVisible();
    await expect(grid.locator('[role="row"][data-bmesh-row-id]').first()).toBeVisible({
      timeout: 15_000,
    });
    // Windowed: far fewer DOM rows than the 200,000 server rows.
    expect(await grid.locator('[role="row"][data-bmesh-row-id]').count()).toBeLessThan(200);
  }

  await expect(page.getByText("REF-0000000").first()).toBeVisible();
  const handle = await page.evaluate(() => {
    const split = window.__bmeshPerfSplit;
    return split ? { left: split.left.adapter.calls, right: split.right.adapter.calls } : null;
  });
  expect(handle).not.toBeNull();
  expect(handle!.left).toBeGreaterThan(0);
  expect(handle!.right).toBeGreaterThan(0);
});
