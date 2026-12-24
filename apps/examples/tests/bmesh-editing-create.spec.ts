/** P12 create items in a real browser: `?example=create-items`, a server that can be slow or silent. */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { exemptBodyScroller } from "./axe-exemption";

const drafts = (page: Page): Locator => page.locator("[data-bmesh-draft-id]");
const field = (page: Page, row: number, column: string): Locator =>
  drafts(page).nth(row).locator(`[data-bmesh-draft-field="${column}"]`);
const rows = (page: Page): Locator => page.locator("[data-bmesh-row-id]");
const button = (page: Page, name: string): Locator =>
  page.getByRole("button", { name, exact: true });
const said = (page: Page): Locator => page.locator(".bmesh-edit-status");
const requests = (page: Page): Promise<number> =>
  page.evaluate(() => (window as unknown as { gridRequests: string[] }).gridRequests.length);
const paste = (page: Page, text: string): Promise<void> =>
  page.evaluate((value) => {
    const data = new DataTransfer();
    data.setData("text/plain", value);
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
    // Firefox leaves the data of an event that a script made empty.
    Object.defineProperty(event, "clipboardData", { value: data });
    document.activeElement!.dispatchEvent(event);
  }, text);
const firstIds = (page: Page, count: number): Promise<string[]> =>
  page.evaluate(
    (n) =>
      [...document.querySelectorAll("[data-bmesh-row-id]")]
        .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
        .slice(0, n)
        .map((row) => row.getAttribute("data-bmesh-row-id")!),
    count,
  );

test.beforeEach(async ({ page }) => {
  await page.goto("/?example=create-items");
  await expect(rows(page).first()).toBeVisible();
});

test("T-PX-15 by keyboard: add, type, Tab, Enter, and create with Ctrl+Enter", async ({ page }) => {
  await button(page, "New item").click();
  await expect(field(page, 0, "payee")).toBeFocused();
  await expect(field(page, 0, "payee")).toHaveAccessibleName("Payee, new item 1");
  await page.keyboard.type("Acme");
  await page.keyboard.press("Tab");
  await page.keyboard.type("1,250.5");
  await page.keyboard.press("Tab");
  await page.keyboard.type("03/04/2027");
  await page.keyboard.press("Tab");
  await expect(field(page, 0, "status")).toBeFocused();
  await page.keyboard.press("a"); // a native list: "approved"
  await expect(field(page, 0, "status")).toHaveValue("1");
  await button(page, "New item").click();
  await expect(field(page, 1, "payee")).toBeFocused();
  await page.keyboard.type("Bolt");
  await page.keyboard.press("Shift+Tab"); // to the last field of the item before
  await expect(field(page, 0, "region")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(field(page, 1, "region")).toBeFocused();
  const before = await requests(page);
  await page.keyboard.press("Control+Enter");
  await expect(said(page)).toHaveText("Creating 2 items");
  await expect(said(page)).toHaveText("2 items created");
  await expect(drafts(page)).toHaveCount(0);
  expect(await firstIds(page, 3)).toEqual(["INV-1001", "INV-1002", "INV-0001"]);
  await expect(page.locator('[data-bmesh-row-id="INV-1001"]')).toContainText("£1,250.50");
  await expect(page.locator('[data-bmesh-row-id="INV-1001"]')).toContainText("2027-04-03");
  expect(await requests(page)).toBe(before);
  // The keyboard goes on from the created item.
  await expect(page.locator('[data-bmesh-row-id="INV-1001"] [tabindex="0"]')).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator('[data-bmesh-row-id="INV-1002"] [tabindex="0"]')).toBeFocused();
});

test("T-PX-15 Tab leaves the last item for the grid, and Shift+Tab comes back", async ({
  page,
}) => {
  await rows(page).nth(1).getByText("Supplier").click();
  await button(page, "New item").click();
  await field(page, 0, "region").focus();
  await page.keyboard.press("Tab");
  await expect(page.locator(".bmesh-viewport [tabindex='0']")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(field(page, 0, "region")).toBeFocused();
  await field(page, 0, "payee").focus();
  await page.keyboard.press("Escape"); // nothing to undo: to the grid
  await expect(page.locator(".bmesh [tabindex='0']")).toBeFocused();
  await expect(drafts(page)).toHaveCount(1);
});

test("T-PX-16 paste from a sheet: rows and values, what is wrong, and 600 rows", async ({
  page,
}) => {
  await button(page, "New item").click();
  await paste(page, "Acme\t(12.50)\t03/04/2027\tPAID\r\nBolt\tmany\t2027-01-31\tgone\r\n");
  await expect(drafts(page)).toHaveCount(2);
  await expect(field(page, 0, "amount")).toHaveValue("-12.50");
  await expect(field(page, 0, "status")).toHaveValue("2");
  await expect(field(page, 1, "amount")).toHaveValue("many");
  await expect(field(page, 1, "amount")).toHaveAttribute("aria-invalid", "true");
  await expect(said(page)).toHaveText("2 rows pasted. 2 cells need fixing");
  await field(page, 1, "amount").focus();
  await expect(page.locator(".bmesh-edit-message[data-visible]")).toHaveText(
    '"many" is not a valid number',
  );
  await field(page, 0, "payee").focus();
  const spent = await page.evaluate(async () => {
    const text = Array.from({ length: 600 }, (_, i) => `Payee ${i}\t${i}.5\t2027-01-31`).join("\n");
    const data = new DataTransfer();
    data.setData("text/plain", text);
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: data });
    const start = performance.now();
    document.activeElement!.dispatchEvent(event);
    const handled = performance.now() - start;
    while (document.querySelectorAll("[data-bmesh-draft-id]").length < 500) await Promise.resolve();
    const drawn = performance.now() - start;
    void document.body.offsetHeight;
    return [handled, drawn, performance.now() - start];
  });
  test.info().annotations.push({
    type: "600 rows: handled, drawn, laid out (ms)",
    description: String(spent),
  });
  await expect(drafts(page)).toHaveCount(500);
  await expect(said(page)).toContainText("Only the first 500 rows were pasted");
  // The list still has its room, and the last item can be reached.
  await expect(rows(page).first()).toBeInViewport();
  await drafts(page).nth(499).scrollIntoViewIfNeeded();
  await field(page, 499, "payee").focus();
  await expect(field(page, 499, "payee")).toBeInViewport();
  await expect(field(page, 499, "payee")).toHaveValue("Payee 499");
  // The first error is far away: it is drawn, and has the focus.
  await field(page, 499, "amount").fill("many");
  await field(page, 0, "payee").focus();
  await field(page, 1, "status").selectOption("");
  await page.keyboard.press("Control+Enter");
  await expect(field(page, 499, "amount")).toBeFocused();
});

test("T-PX-17 what the server refuses stays, with its error", async ({ page }) => {
  await page.getByLabel("Refuse every second item").check();
  await button(page, "New item").click();
  await paste(page, "Acme\t1\nBolt\t2\nCrane\t3");
  await button(page, "Create").click();
  await expect(page.locator("output")).toHaveText("Created 2, 1 refused");
  await expect(drafts(page)).toHaveCount(1);
  await expect(field(page, 0, "payee")).toHaveValue("Bolt");
  await expect(field(page, 0, "amount")).toHaveAccessibleDescription(
    "Over the limit of this payee",
  );
  await page.getByLabel("Refuse every second item").uncheck();
  await button(page, "Create").click();
  await expect(page.locator("output")).toHaveText("Created 1");
  expect(await firstIds(page, 4)).toEqual(["INV-1003", "INV-1001", "INV-1002", "INV-0001"]);
});

test("T-PX-17 nothing is sent while one item is wrong", async ({ page }) => {
  await button(page, "New item").click();
  await paste(page, "Acme\t1\n\t2.345");
  await button(page, "Create").click();
  await expect(page.locator("output")).toHaveText("1 to fix");
  await expect(field(page, 1, "payee")).toBeFocused();
  await expect(field(page, 1, "payee")).toHaveAccessibleDescription("Enter a value");
  await page.keyboard.type("Bolt");
  await expect(field(page, 1, "payee")).not.toHaveAttribute("aria-invalid");
});

test("T-PX-17 a server that never answers: the items stay, and a second try creates them once", async ({
  page,
}) => {
  await page.getByLabel("Never answer").check();
  await button(page, "New item").click();
  await page.keyboard.type("Acme");
  await page.keyboard.press("Control+Enter");
  await expect(field(page, 0, "payee")).toHaveAttribute("readonly", "");
  await expect(field(page, 0, "payee")).toBeFocused();
  await expect(drafts(page).first()).toContainText("This item may have been created", {
    timeout: 10_000,
  });
  await expect(field(page, 0, "payee")).toHaveValue("Acme");
  await page.getByLabel("Never answer").uncheck();
  await button(page, "Create").click();
  await expect(page.locator("output")).toHaveText("Created 1");
  await expect(drafts(page)).toHaveCount(0);
  expect(await firstIds(page, 2)).toEqual(["INV-1001", "INV-0001"]);
});

test("T-CR-08 created items: changed and deleted by a colleague, and released by a sort", async ({
  page,
}) => {
  await button(page, "New item").click();
  await paste(page, "Acme\t1\nBolt\t2");
  await button(page, "Create").click();
  await expect(page.locator('[data-bmesh-row-id="INV-1002"]')).toBeVisible();
  await button(page, "Change the last item").click();
  await expect(page.locator('[data-bmesh-row-id="INV-1002"]')).toContainText(
    "Changed by a colleague",
  );
  await button(page, "Delete the last item").click();
  await expect(page.locator('[data-bmesh-row-id="INV-1002"]')).toHaveCount(0);
  expect(await firstIds(page, 2)).toEqual(["INV-1001", "INV-0001"]);
  // To the end of the list: its own place there stays empty.
  await page.locator(".bmesh-viewport").evaluate((list) => (list.scrollTop = list.scrollHeight));
  await expect(page.locator('[data-bmesh-row-id="INV-1000"]')).toBeVisible();
  await expect(page.locator('[data-bmesh-row-id="INV-1001"]')).toHaveCount(0);
  await page.locator(".bmesh-viewport").evaluate((list) => (list.scrollTop = 0));
  await expect(page.locator('[data-bmesh-row-id="INV-1001"]')).toHaveCount(1);
  await button(page, "Sort by amount").click();
  await expect(page.locator('[data-bmesh-row-id="INV-1001"].bmesh-row-created')).toHaveCount(0);
});

test("T-CR-08 in groups a create reads the groups again, once", async ({ page }) => {
  await button(page, "Group by region").click();
  await expect(page.locator("[data-bmesh-group-cell]").first()).toBeVisible();
  await button(page, "New item").click();
  await page.keyboard.type("Acme");
  const before = await requests(page);
  await page.keyboard.press("Control+Enter");
  await expect(said(page)).toHaveText("1 item created");
  await expect.poll(() => requests(page)).toBe(before + 1);
  await expect(drafts(page)).toHaveCount(0);
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
});

test("T-CR-03 a hidden required column shows with the items, and T-CR-15 above an empty list", async ({
  page,
}) => {
  await button(page, "Hide Payee").click();
  await expect(page.getByRole("columnheader", { name: "Payee" })).toHaveCount(0);
  await button(page, "Search for nothing").click();
  await expect(rows(page)).toHaveCount(0);
  await button(page, "New item").click();
  await expect(page.getByRole("columnheader", { name: "Payee" })).toBeVisible();
  await expect(field(page, 0, "payee")).toBeFocused();
  await page.keyboard.type("Acme");
  await button(page, "Create").click();
  await expect(said(page)).toHaveText("1 is hidden by the search or filters");
  await expect(page.locator("output")).toHaveText("Created 1");
  await expect(page.getByRole("columnheader", { name: "Payee" })).toHaveCount(0);
  expect(await firstIds(page, 1)).toEqual(["INV-1001"]);
});

test("T-CR-01 the fields stand under their headers, also after a horizontal scroll", async ({
  page,
}) => {
  await button(page, "New item").click();
  const lined = async (column: string, header: string): Promise<number> => {
    const [a, b] = await Promise.all([
      field(page, 0, column).boundingBox(),
      page.getByRole("columnheader", { name: header }).boundingBox(),
    ]);
    return Math.abs(a!.x - b!.x);
  };
  expect(await lined("amount", "Amount")).toBeLessThan(2);
  await page.setViewportSize({ width: 700, height: 600 });
  await page.locator(".bmesh-viewport").evaluate((list) => (list.scrollLeft = 260));
  await expect.poll(() => lined("status", "Status")).toBeLessThan(2);
  // The keyboard takes the list along.
  await field(page, 0, "region").focus();
  await expect
    .poll(() => page.locator(".bmesh-viewport").evaluate((list) => list.scrollLeft))
    .toBeGreaterThan(400);
  await expect.poll(() => lined("region", "Region")).toBeLessThan(2);
});

for (const order of ["band first", "list first"] as const) {
  test(`T-CR-01 a field with the focus stays in sight when the scroll is told late, ${order}`, async ({
    page,
  }) => {
    await button(page, "New item").click();
    await page.setViewportSize({ width: 700, height: 600 });
    await expect(field(page, 0, "region")).toBeAttached();
    // On a busy computer the events of a scroll come after the next frame: they are held back here.
    await page.evaluate(async (isBandFirst) => {
      const list = document.querySelector<HTMLElement>(".bmesh-viewport")!;
      const band = document.querySelector<HTMLElement>(".bmesh-drafts")!;
      const frames = async (count: number): Promise<void> => {
        for (let i = 0; i < count; i += 1) await new Promise(requestAnimationFrame);
      };
      await frames(3);
      const hold = (event: Event): void => {
        if (event.target === list || event.target === band) event.stopImmediatePropagation();
      };
      window.addEventListener("scroll", hold, true);
      list.scrollLeft = 260;
      band.querySelector<HTMLElement>('[data-bmesh-draft-field="region"]')!.focus();
      await frames(3);
      window.removeEventListener("scroll", hold, true);
      for (const each of isBandFirst ? [band, list] : [list, band]) {
        each.dispatchEvent(new Event("scroll"));
      }
      await frames(3);
    }, order === "band first");
    await expect(field(page, 0, "region")).toBeFocused();
    const [box, band] = await Promise.all([
      field(page, 0, "region").boundingBox(),
      page.locator(".bmesh-drafts").boundingBox(),
    ]);
    expect(box!.x + box!.width).toBeLessThanOrEqual(band!.x + band!.width + 1);
  });
}

test("T-CR-02 accessible, with items, errors and a message", async ({ page }) => {
  await button(page, "New item").click();
  await paste(page, "Acme\tmany\nBolt\t2");
  await button(page, "Create").click();
  await expect(page.locator("output")).toHaveText("1 to fix");
  await page.screenshot({ path: test.info().outputPath("create-items.png") });
  const results = await new AxeBuilder({ page }).include(".bmesh-root").analyze();
  expect(
    exemptBodyScroller(results.violations).map(({ id, nodes }) => `${id}: ${nodes[0]?.html}`),
  ).toEqual([]);
});

test("INV-4 what a paste left out is seen below the field, until the user goes on", async ({
  page,
}) => {
  await button(page, "New item").click();
  await expect(field(page, 0, "region")).toBeVisible();
  await field(page, 0, "region").focus();
  await paste(page, "North\tout\nSouth\tout");
  const notice = page.locator(".bmesh-edit-paste");
  await expect(notice).toHaveText("2 rows pasted. 2 cells did not fit and were left out");
  await expect(notice).toBeInViewport();
  await page.keyboard.press("Tab");
  await expect(notice).toHaveCount(0);
});
