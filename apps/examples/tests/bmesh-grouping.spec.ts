import { expect, test, type Page } from "@playwright/test";

test("groups, expands, and renders pinned summary rows", async ({ page }) => {
  await page.goto("/?example=grouping");
  await page.waitForFunction(() => "gridApi" in window, undefined, { timeout: 10_000 });
  await expect(page.locator("[data-bmesh-root]")).toBeVisible();

  await expect(page.locator('[data-bmesh-pinned-position="top"]')).toBeVisible();
  await expect(page.locator('[data-bmesh-pinned-position="bottom"]')).toBeVisible();

  await page.getByRole("button", { name: "Column menu: Status" }).click();
  await page.getByRole("menuitem", { name: "Group by Status" }).click();

  const groupRow = page.locator('[data-bmesh-row-id^="group:"]').first();
  await expect(groupRow).toBeVisible();
  await expect(groupRow).toHaveAttribute("aria-expanded", "false");

  await groupRow.getByRole("button").click();
  await expect(groupRow).toHaveAttribute("aria-expanded", "true");

  await page.getByRole("button", { name: "Column menu: Status" }).click();
  await expect(page.getByRole("menuitem", { name: "Ungroup Status" })).toBeVisible();
});

const columnBox = async (page: Page, scope: string, columnId: string) =>
  (await page.locator(`${scope} [data-bmesh-column-id="${columnId}"]`).first().boundingBox())!;

test("group rows span the columns, line up aggregates and keep the label in view", async ({
  page,
}) => {
  await page.setViewportSize({ width: 480, height: 700 });
  await page.goto("/?example=grouping");
  await page.waitForFunction(() => "gridApi" in window);
  await page.evaluate(() => {
    const { gridApi } = window as unknown as {
      gridApi: { setGroupBy(clauses: { field: string }[]): void };
    };
    gridApi.setGroupBy([{ field: "status" }]);
  });
  const row = page.locator('[data-bmesh-row-id^="group:"]').first();
  await expect(row).toBeVisible();
  const cells = row.locator('[role="gridcell"]');
  await expect(cells).toHaveCount(2); // the label and the sum of `amount`
  const label = cells.first();
  await expect(label).toContainText(/Status: .+ items?/);

  const header = await columnBox(page, ".bmesh-header", "amount");
  const amount = (await cells.nth(1).boundingBox())!;
  expect(Math.abs(header.x - amount.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(header.width - amount.width)).toBeLessThanOrEqual(1);

  const viewport = page.locator(".bmesh-viewport");
  const before = (await label.boundingBox())!;
  await viewport.evaluate((element) => (element.scrollLeft = 10_000));
  expect(await viewport.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
  await expect.poll(async () => (await label.boundingBox())!.x).toBeCloseTo(before.x, 0);
  // The header follows with the scroll event, one frame later.
  await expect
    .poll(async () => {
      const scrolledHeader = await columnBox(page, ".bmesh-header", "amount");
      return Math.abs(scrolledHeader.x - (await cells.nth(1).boundingBox())!.x);
    })
    .toBeLessThanOrEqual(1);
});

test("group rows by keyboard: any column, toggle, one tab stop", async ({ page }) => {
  await page.goto("/?example=grouping");
  await page.waitForFunction(() => "gridApi" in window);
  await page.evaluate(() => {
    const { gridApi } = window as unknown as {
      gridApi: { setGroupBy(clauses: { field: string }[]): void };
    };
    gridApi.setGroupBy([{ field: "status" }]);
  });
  const groups = page.locator('[data-bmesh-row-id^="group:"]');
  await groups.first().getByRole("button").click();
  await expect(groups.first()).toHaveAttribute("aria-expanded", "true");
  const active = () =>
    page.evaluate(() => {
      const cell = document.activeElement?.closest("[data-bmesh-column-id]");
      return [
        cell?.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id") ?? "",
        cell?.getAttribute("data-bmesh-column-id") ?? "",
      ];
    });
  // The chevron keeps the focus after the click, and the arrows work from it.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("End");
  const start = await active();
  expect(start[0]).not.toContain("group:");
  await page.keyboard.press("ArrowUp");
  expect((await active())[0]).toContain("group:");
  await page.keyboard.press("ArrowDown");
  expect(await active()).toEqual(start);
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(groups.first()).toHaveAttribute("aria-expanded", "false");
  expect((await active())[0]).toContain("group:");
  await page.keyboard.press("ArrowRight");
  await expect(groups.first()).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("ArrowLeft");
  await expect(groups.first()).toHaveAttribute("aria-expanded", "false");
  expect(await page.locator('[data-bmesh-root] [tabindex="0"]').count()).toBe(1);
});

test("T-KB-10g a focused row of an open group keeps DOM focus across a far wheel scroll", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 420 });
  await page.goto("/?example=grouping");
  await page.waitForFunction(() => "gridApi" in window);
  await page.evaluate(() => {
    const { gridApi } = window as unknown as {
      gridApi: { setGroupBy(clauses: { field: string }[]): void; expandAllGroups(): void };
    };
    gridApi.setGroupBy([{ field: "status" }]);
    gridApi.expandAllGroups();
  });
  const rows = page.locator(".bmesh-viewport [data-bmesh-row-id]");
  const data = page.locator(
    '.bmesh-viewport [data-bmesh-row-id]:not([data-bmesh-row-id^="group:"])',
  );
  await expect(data.nth(3)).toBeVisible();
  const focused = () =>
    page.evaluate(() =>
      document.activeElement?.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id"),
    );
  for (const row of [data.nth(1), rows.first()]) {
    const id = await row.getAttribute("data-bmesh-row-id");
    await row
      .locator("[data-bmesh-column-id]")
      .first()
      .click({ position: { x: 3, y: 3 } });
    expect(await focused()).toBe(id);
    const viewport = page.locator(".bmesh-viewport");
    await viewport.evaluate((element) => (element.scrollTop = element.scrollHeight));
    await page.waitForTimeout(400);
    expect(await viewport.evaluate((element) => element.scrollTop)).toBeGreaterThan(400);
    expect(await focused()).toBe(id);
    await viewport.evaluate((element) => (element.scrollTop = 0));
    await page.waitForTimeout(400);
    expect(await focused()).toBe(id);
  }
});
