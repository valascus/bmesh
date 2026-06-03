import { expect, test } from "@playwright/test";

const waitForGridApi = async (page: import("@playwright/test").Page): Promise<void> => {
  await page.waitForFunction(() => "gridApi" in window, undefined, { timeout: 10_000 });
};

test("renders bounded DOM count for 100k rows", async ({ page }) => {
  await page.goto("/?example=virtualization");
  await waitForGridApi(page);
  await expect(page.locator("[data-hbfs-grid-root]")).toBeVisible();
  await expect(page.locator('[role="row"]').first()).toBeVisible();

  const count = await page.locator('[role="row"]').count();
  expect(count).toBeLessThan(220);
});

test("scrollToRow places a loaded requested row in the viewport", async ({ page }) => {
  await page.goto("/?example=virtualization");
  await waitForGridApi(page);
  await expect(page.locator('[role="row"]').first()).toBeVisible();

  await page.evaluate(() => {
    const gridApi = (
      window as unknown as {
        gridApi: { setViewport: (v: Record<string, number>) => unknown };
      }
    ).gridApi;
    gridApi.setViewport({ scrollTop: 50_000 * 32, containerHeight: 640, containerWidth: 1200 });
  });

  await expect(page.locator('[role="row"][aria-rowindex="50002"]')).toBeVisible();

  await page.evaluate(() => {
    const result = (
      window as unknown as {
        gridApi: { scrollToRow: (id: string, opts?: { align: "start" }) => { ok: boolean } };
      }
    ).gridApi.scrollToRow("50000", { align: "start" });
    if (!result.ok) throw new Error("scrollToRow failed for loaded row 50000");
  });

  await expect(page.locator('[role="row"][aria-rowindex="50002"]')).toBeVisible();
});
