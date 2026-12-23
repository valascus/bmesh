import { expect, test } from "@playwright/test";

test("T-TR-01 T-TR-04 child rows expand, collapse and retry", async ({ page }) => {
  await page.goto("/?example=child-rows");
  const row = (id: string) => page.locator(`[data-bmesh-row-id="${id}"]`);
  const chevron = (id: string) => row(id).locator("[data-bmesh-tree-toggle]");

  await chevron("0").click();
  await expect(row("child:0/0/1")).toBeVisible();
  await expect(row("child:0/0/1")).toHaveAttribute("aria-level", "2");
  await expect(row("0")).toHaveAttribute("aria-expanded", "true");

  // The lines sit between the parent and the next row.
  const next = (await row("1").boundingBox())!;
  const last = (await row("child:0/0/3").boundingBox())!;
  const parent = (await row("0").boundingBox())!;
  expect(last.y).toBeGreaterThan(parent.y);
  expect(next.y).toBeGreaterThan(last.y);

  await chevron("0").click();
  await expect(row("child:0/0/1")).toHaveCount(0);

  await chevron("2").click();
  await expect(row("children:2")).toContainText("Lines could not be loaded");
  await row("children:2").getByRole("button", { name: "Try again" }).click();
  await expect(row("child:2/2/3")).toBeVisible();

  // Keyboard: Left collapses and Right expands on the chevron cell.
  await row("2").locator('[role="gridcell"]').first().click();
  await page.keyboard.press("ArrowLeft");
  await expect(row("child:2/2/1")).toHaveCount(0);
  await page.keyboard.press("ArrowRight");
  await expect(row("child:2/2/1")).toBeVisible();
});

test("T-TR-31 the cells keep room for a chevron while a row of the window has one", async ({
  page,
}) => {
  const spacers = (): Promise<string[]> =>
    page
      .locator(".bmesh-tree-spacer")
      .evaluateAll((all) => [...new Set(all.map((spacer) => getComputedStyle(spacer).display))]);
  await page.goto("/?example=child-rows");
  await expect(page.locator("[data-bmesh-tree-toggle]").first()).toBeVisible();
  expect(await spacers()).toEqual(["block"]);

  await page.goto("/?example=items-workbench");
  await expect(page.locator(".bmesh-tree-spacer").first()).toBeAttached();
  await expect(page.locator("[data-bmesh-tree-toggle]")).toHaveCount(0);
  expect(await spacers()).toEqual(["none"]);
});
