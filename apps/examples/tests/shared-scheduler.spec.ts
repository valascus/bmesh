import { expect, test } from "@playwright/test";

// The shared-scheduler example (docs: request-scheduler, refresh-and-errors): two grids on one
// RequestScheduler; refresh() revalidate keeps rows; failed blocks show an inline "Try again"
// (INV-15) that api.retry() clears.
test("two grids share one scheduler; revalidate keeps rows; a failed refresh offers Try again", async ({
  page,
}) => {
  await page.goto("/?example=shared-scheduler");
  const panes = ["Bank statement", "Ledger"].map((label) =>
    page.getByRole("region", { name: label }),
  );
  for (const pane of panes) {
    await expect(pane.locator('[role="row"][data-bmesh-row-id]').first()).toBeVisible();
  }
  await expect(page.getByTestId("scheduler-metrics")).toContainText("max 4");

  // Requests fail, then refresh: the rows stay and each pane offers an inline retry.
  await page.getByRole("button", { name: /Requests fail/ }).click();
  await page.getByRole("button", { name: "Refresh (revalidate)" }).click();
  for (const pane of panes) {
    await expect(pane.getByRole("alert")).toBeVisible();
    await expect(pane.locator('[role="row"][data-bmesh-row-id]').first()).toBeVisible();
  }

  // Requests succeed again: Try again clears the inline error.
  await page.getByRole("button", { name: /Requests fail/ }).click();
  for (const pane of panes) await pane.getByRole("button", { name: "Try again" }).click();
  for (const pane of panes) await expect(pane.getByRole("alert")).toHaveCount(0);
});
