import { expect, test, type Page } from "@playwright/test";

const waitForGrid = async (page: Page): Promise<void> => {
  await page.goto("/?example=column-ui");
  await page.waitForFunction(() => "gridApi" in window, undefined, { timeout: 10_000 });
  await expect(page.locator("[data-hbfs-grid-root]")).toBeVisible();
  await expect(page.locator('[data-hbfs-grid-row-id="0"]')).toBeVisible();
};

const gridState = async (page: Page) =>
  page.evaluate(() => {
    const api = (
      window as unknown as {
        gridApi: {
          getState: () => {
            sort?: readonly { field: string; direction: "asc" | "desc" }[];
            columns: {
              order: readonly string[];
              widths: Record<string, number>;
              hidden: readonly string[];
              pinned: Record<string, "start" | "end">;
            };
          };
        };
      }
    ).gridApi;
    return api.getState();
  });

const header = (page: Page, columnId: string) =>
  page.locator(`[role="columnheader"][data-hbfs-grid-column-id="${columnId}"]`);

const menuButton = (page: Page, label: string) =>
  page.getByRole("button", { name: `Column menu: ${label}` });

test("column headers sort, multi-sort, resize, autosize, and reorder", async ({ page }) => {
  await waitForGrid(page);

  await header(page, "amount").locator(".hbfs-grid-header-cell-label").click();
  await expect
    .poll(async () => (await gridState(page)).sort)
    .toEqual([{ field: "amount", direction: "asc" }]);
  await header(page, "amount").locator(".hbfs-grid-header-cell-label").click();
  await expect
    .poll(async () => (await gridState(page)).sort)
    .toEqual([{ field: "amount", direction: "desc" }]);
  await header(page, "amount").locator(".hbfs-grid-header-cell-label").click();
  await expect.poll(async () => (await gridState(page)).sort).toBeUndefined();

  await header(page, "account").locator(".hbfs-grid-header-cell-label").click();
  await header(page, "amount")
    .locator(".hbfs-grid-header-cell-label")
    .click({ modifiers: ["Shift"] });
  await expect
    .poll(async () => (await gridState(page)).sort)
    .toEqual([
      { field: "account", direction: "asc" },
      { field: "amount", direction: "asc" },
    ]);
  await expect(page.getByLabel("Sort priority 1")).toHaveCount(1);
  await expect(page.getByLabel("Sort priority 2")).toHaveCount(1);

  const resizeHandle = header(page, "amount").getByRole("separator", { name: "Resize Amount" });
  const resizeBox = await resizeHandle.boundingBox();
  if (!resizeBox) throw new Error("resize handle bounds not available");
  await page.mouse.move(resizeBox.x + resizeBox.width / 2, resizeBox.y + resizeBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(resizeBox.x + 80, resizeBox.y + resizeBox.height / 2);
  await page.mouse.up();
  await expect.poll(async () => (await gridState(page)).columns.widths.amount).toBeGreaterThan(140);

  await page.evaluate(() => {
    (
      window as unknown as {
        gridApi?: { setColumnWidth: (columnId: string, width: number) => unknown };
      }
    ).gridApi?.setColumnWidth("account", 40);
  });
  await header(page, "account").getByRole("separator", { name: "Resize Account" }).dblclick();
  await expect.poll(async () => (await gridState(page)).columns.widths.account).toBeGreaterThan(40);

  await waitForGrid(page);
  const accountBox = await header(page, "account")
    .locator(".hbfs-grid-header-cell-label")
    .boundingBox();
  const amountBox = await header(page, "amount").boundingBox();
  if (!accountBox || !amountBox) throw new Error("header bounds not available");
  await page.evaluate(
    ({ startX, startY, endX, endY }) => {
      const source = document.querySelector(
        '[role="columnheader"][data-hbfs-grid-column-id="account"]',
      );
      if (!(source instanceof HTMLElement)) throw new Error("account header not found");
      source.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          pointerId: 1,
          clientX: startX,
          clientY: startY,
        }),
      );
      window.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerId: 1,
          clientX: endX,
          clientY: endY,
        }),
      );
      window.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          pointerId: 1,
          clientX: endX,
          clientY: endY,
        }),
      );
      source.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          clientX: startX,
          clientY: startY,
        }),
      );
    },
    {
      startX: accountBox.x + accountBox.width / 2,
      startY: accountBox.y + accountBox.height / 2,
      endX: amountBox.x + amountBox.width - 2,
      endY: amountBox.y + amountBox.height / 2,
    },
  );
  await expect
    .poll(async () => (await gridState(page)).columns.order)
    .toEqual(expect.arrayContaining(["account", "amount"]));
  const order = (await gridState(page)).columns.order;
  expect(order.indexOf("account")).toBeGreaterThan(order.indexOf("amount"));
  expect((await gridState(page)).sort).toBeUndefined();
});

test("cross-zone column reorder announces why the drop was ignored", async ({ page }) => {
  await waitForGrid(page);
  const accountBox = await header(page, "account")
    .locator(".hbfs-grid-header-cell-label")
    .boundingBox();
  const idBox = await header(page, "id").boundingBox();
  if (!accountBox || !idBox) throw new Error("header bounds not available");

  await page.evaluate(
    ({ startX, startY, endX, endY }) => {
      const source = document.querySelector(
        '[role="columnheader"][data-hbfs-grid-column-id="account"]',
      );
      if (!(source instanceof HTMLElement)) throw new Error("account header not found");
      source.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          pointerId: 1,
          clientX: startX,
          clientY: startY,
        }),
      );
      window.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerId: 1,
          clientX: endX,
          clientY: endY,
        }),
      );
      window.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          pointerId: 1,
          clientX: endX,
          clientY: endY,
        }),
      );
    },
    {
      startX: accountBox.x + accountBox.width / 2,
      startY: accountBox.y + accountBox.height / 2,
      endX: idBox.x + idBox.width / 2,
      endY: idBox.y + idBox.height / 2,
    },
  );

  await expect(page.getByRole("status")).toContainText(
    "Cannot drop here. Use the column menu to change pinning.",
  );
});

test("BaseUI column menu pins, unpins, hides, and blocks hiding the last visible column", async ({
  page,
}) => {
  await waitForGrid(page);

  await menuButton(page, "Amount").click();
  await page.getByRole("menuitem", { name: "Pin start" }).click();
  await expect.poll(async () => (await gridState(page)).columns.pinned.amount).toBe("start");

  await menuButton(page, "Amount").click();
  await page.getByRole("menuitem", { name: "Unpin" }).click();
  await expect.poll(async () => (await gridState(page)).columns.pinned.amount).toBeUndefined();

  await menuButton(page, "Amount").click();
  await page.getByRole("menuitem", { name: "Hide column" }).click();
  await expect.poll(async () => (await gridState(page)).columns.hidden).toContain("amount");

  await page.evaluate(() => {
    const api = (
      window as unknown as {
        gridApi?: {
          getState: () => { columns: { order: readonly string[] } };
          setColumnVisibility: (columnId: string, visible: boolean) => unknown;
        };
      }
    ).gridApi;
    if (!api) throw new Error("gridApi missing");
    const state = api.getState();
    const allColumns = state.columns.order;
    for (const columnId of allColumns) {
      api.setColumnVisibility(columnId, columnId === "id");
    }
  });

  await menuButton(page, "ID").click();
  await expect(page.getByRole("menuitem", { name: "Hide column" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
});
