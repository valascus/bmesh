/**
 * T-PX-20: pinned columns (R-PRO-20), on the Items page skeleton: `id` pinned at start, `status`
 * and the actions column at end. The selection column the requirement fixes first belongs to P5.
 */
import { expect, test, type Page } from "@playwright/test";

interface Harness {
  gridApi: { getState(): { columns: { pinned: Record<string, "start" | "end"> } } };
}

const header = (page: Page, id: string) =>
  page.locator(`[role="columnheader"][data-bmesh-column-id="${id}"]`);
/** Column ids of one pane, in the header or in row 0. */
const pane = (page: Page, row: "header" | "0", side: "start" | "end") =>
  page
    .locator(
      `${row === "header" ? ".bmesh-header" : '[data-bmesh-row-id="0"]'} .bmesh-pane-${side} [data-bmesh-column-id]:not([data-bmesh-column-id] *)`,
    )
    .evaluateAll((cells) => cells.map((cell) => cell.getAttribute("data-bmesh-column-id")));
const zones = async (page: Page) => ({
  start: await pane(page, "header", "start"),
  bodyStart: await pane(page, "0", "start"),
  end: await pane(page, "header", "end"),
  bodyEnd: await pane(page, "0", "end"),
});
const zonesAre = (page: Page, start: string[], end: string[]) =>
  expect.poll(() => zones(page)).toEqual({ start, bodyStart: start, end, bodyEnd: end });

const choose = async (page: Page, column: string, item: string): Promise<void> => {
  await page.getByRole("button", { name: `Column menu: ${column}` }).click();
  await page.getByRole("menuitem", { name: item }).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
};

test.beforeEach(async ({ page }) => {
  await page.goto("/?example=items");
  await expect(page.locator('[data-bmesh-row-id="0"]')).toBeVisible();
});

test("T-PX-20 R-PRO-20: pin and unpin from the column menu; the actions stay last", async ({
  page,
}) => {
  await zonesAre(page, ["id"], ["status", "actions"]);
  await choose(page, "Amount", "Pin start");
  await zonesAre(page, ["id", "amount"], ["status", "actions"]);
  await choose(page, "Account", "Pin end");
  await zonesAre(page, ["id", "amount"], ["account", "status", "actions"]);

  // They stay put while the Body scrolls sideways.
  const left = async () => ({
    start: (await header(page, "amount").boundingBox())!.x,
    end: (await header(page, "account").boundingBox())!.x,
  });
  const before = await left();
  await page.locator(".bmesh-viewport").evaluate((el) => el.scrollTo(400, 0));
  await expect
    .poll(() => page.locator(".bmesh-viewport").evaluate((el) => el.scrollLeft))
    .toBe(400);
  expect(await left()).toEqual(before);

  await choose(page, "Amount", "Unpin");
  await zonesAre(page, ["id"], ["account", "status", "actions"]);
});

test("T-PX-20 R-PRO-20: a drag into another zone changes nothing", async ({ page }) => {
  const source = (await header(page, "account").locator(".bmesh-header-cell-label").boundingBox())!;
  const target = (await header(page, "id").boundingBox())!;
  await page.mouse.move(source.x + 5, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + 10, target.y + target.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect(page.locator(".bmesh-status")).toContainText(
    "Use the column menu to change pinning",
  );
  await zonesAre(page, ["id"], ["status", "actions"]);
  expect(
    await page.evaluate(
      () => (window as unknown as Harness).gridApi.getState().columns.pinned.account,
    ),
  ).toBeUndefined();
});

test.fixme("T-PX-20 R-PRO-20: the last pinned column carries an edge class", async ({ page }) => {
  await expect(header(page, "id")).toHaveClass(/bmesh-pinned-edge/);
  await expect(page.locator('[data-bmesh-row-id="0"] [data-bmesh-column-id="id"]')).toHaveClass(
    /bmesh-pinned-edge/,
  );
});
