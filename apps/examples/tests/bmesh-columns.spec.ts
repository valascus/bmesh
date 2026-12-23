import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";

interface Harness {
  gridApi: {
    getState(): {
      columns: {
        order: readonly string[];
        hidden: readonly string[];
        pinned: Record<string, string>;
        widths: Record<string, number>;
      };
    };
    subscribe(listener: () => void): () => void;
  };
  queryLog: unknown[];
}

const openColumns = async (page: Page, direction: "ltr" | "rtl" = "ltr"): Promise<void> => {
  await page.goto("/?example=columns");
  await page.waitForFunction(() => "gridApi" in window, undefined, { timeout: 10_000 });
  await expect(page.locator('[data-bmesh-row-id="0"]')).toBeVisible();
  await page.getByLabel("Direction").selectOption(direction);
  await page.evaluate(() => ((window as unknown as Harness).queryLog.length = 0));
};
const columnsOf = (page: Page) =>
  page.evaluate(() => (window as unknown as Harness).gridApi.getState().columns);
const requests = (page: Page) =>
  page.evaluate(() => (window as unknown as Harness).queryLog.length);
/** Visible headers as they stand on the screen, from left to right. */
const headers = (page: Page) =>
  page.locator('[role="columnheader"]').evaluateAll((cells) =>
    cells
      .map((cell) => [cell.getBoundingClientRect().left, cell.dataset.bmeshColumnId!] as const)
      .sort(([a], [b]) => a - b)
      .map(([, id]) => id),
  );
const header = (page: Page, id: string) =>
  page.locator(`[role="columnheader"][data-bmesh-column-id="${id}"]`);
const menuOf = (page: Page, label: string) =>
  page.getByRole("button", { name: `Column menu: ${label}` });
const item = (page: Page, name: string) => page.getByRole("menuitem", { name, exact: true });
const openChooser = async (page: Page): Promise<Locator> => {
  await page.getByRole("button", { name: "Columns", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Columns" });
  await expect(dialog).toBeVisible();
  return dialog;
};

for (const direction of ["ltr", "rtl"] as const) {
  test(`T-CP-14 Move left and Move right are those of the screen (${direction})`, async ({
    page,
  }) => {
    await openColumns(page, direction);
    const before = await headers(page);
    const at = before.indexOf("amount");
    await menuOf(page, "Amount").click();
    await item(page, "Move right").click();
    await expect.poll(async () => (await headers(page)).indexOf("amount")).toBe(at + 1);
    await expect(header(page, "amount")).toBeFocused();
    await menuOf(page, "Amount").click();
    await item(page, "Move left").click();
    await expect.poll(() => headers(page)).toEqual(before);
    // Account is the first column that is not pinned: the border of the pinned zone is on this side.
    await menuOf(page, "Account").click();
    const border = direction === "ltr" ? "Move left" : "Move right";
    await expect(item(page, border)).toHaveAttribute("aria-disabled", "true");
    expect(await requests(page)).toBe(0);
  });
}

test("T-KB-07 with the keyboard: Alt+ArrowDown, an act, and back on the header cell", async ({
  page,
}) => {
  await openColumns(page);
  const amount = header(page, "amount");
  await amount.focus();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(item(page, "Move left")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(amount).toBeFocused();

  // Wider stays open, one step for each key press.
  await page.keyboard.press("Alt+ArrowDown");
  await expect(item(page, "Wider")).toBeVisible();
  await page.keyboard.type("Wider");
  await expect(item(page, "Wider")).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(page.getByText("180 px", { exact: true })).toBeVisible();
  expect((await columnsOf(page)).widths.amount).toBe(180);
  await page.keyboard.press("Escape");
  await expect(amount).toBeFocused();

  // Pinned: the cell is a new element, elsewhere.
  await page.keyboard.press("Alt+ArrowDown");
  await item(page, "Pin end").focus();
  await page.keyboard.press("Enter");
  await expect(amount).toBeFocused();
  expect((await columnsOf(page)).pinned.amount).toBe("end");
  await expect(page.locator(".bmesh-root > [role=status]")).toHaveText(
    "Amount is pinned to the end",
  );

  // Hidden: the focus is on the neighbour, and the arrows go on from there.
  await header(page, "region").focus();
  await page.keyboard.press("Alt+ArrowDown");
  await item(page, "Hide column").focus();
  await page.keyboard.press("Enter");
  await expect(header(page, "region")).toHaveCount(0);
  await expect(header(page, "owner")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(header(page, "score")).toBeFocused();
  expect(await requests(page)).toBe(0);
});

test("T-QS-11 the + inserts a hidden column after its own; a computed one asks once", async ({
  page,
}) => {
  await openColumns(page);
  const plus = (label: string) =>
    page.getByRole("button", { name: `Add a column after ${label}`, exact: true });
  await header(page, "account").hover();
  await plus("Account").click();
  await item(page, "Segment").click();
  await expect(header(page, "segment")).toBeFocused();
  expect((await headers(page)).slice(0, 3)).toEqual(["id", "account", "segment"]);
  expect(await requests(page)).toBe(0);

  await plus("Account").click();
  await item(page, "Rank").click();
  await expect(header(page, "rank")).toBeFocused();
  await expect.poll(() => requests(page)).toBe(1);
  await expect(page.locator('[data-bmesh-row-id="1"] [data-bmesh-column-id="rank"]')).toHaveText(
    "87",
  );

  await plus("Account").click();
  await expect(item(page, "All columns are shown.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(header(page, "account")).toBeFocused();

  // The same list with the keyboard, in the menu.
  await menuOf(page, "Rank").click();
  await item(page, "Hide column").click();
  await header(page, "amount").focus();
  await page.keyboard.press("Alt+ArrowDown");
  await item(page, "Add a column after Amount").focus();
  await page.keyboard.press("ArrowRight");
  await expect(item(page, "Rank")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(header(page, "rank")).toBeFocused();
  const order = await headers(page);
  expect(order.indexOf("rank")).toBe(order.indexOf("amount") + 1);
});

test("T-QS-11 the chooser with the keyboard, in Firefox too", async ({ page }) => {
  await openColumns(page);
  await page.getByRole("button", { name: "Columns", exact: true }).focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Columns" });
  const grip = (label: string, position: number) =>
    dialog.getByRole("button", { name: `Move ${label}, position ${position} of 10` });
  await grip("Amount", 3).focus();
  await page.keyboard.press("ArrowUp");
  await expect(grip("Amount", 2)).toBeFocused();
  await expect(dialog.getByRole("status")).toHaveText("Amount moved to position 2 of 10");
  // The border of the pinned zone.
  await page.keyboard.press("ArrowUp");
  await expect(grip("Amount", 2)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(grip("Amount", 4)).toBeFocused();
  expect((await headers(page)).slice(0, 4)).toEqual(["id", "account", "region", "amount"]);

  await expect(dialog.getByRole("checkbox", { name: "Account" })).toBeDisabled();
  await dialog.getByRole("checkbox", { name: "Owner" }).focus();
  await page.keyboard.press("Space");
  await expect(header(page, "owner")).toHaveCount(0);
  await expect(dialog.getByRole("status")).toHaveText("Owner is hidden");

  // Tab goes round inside the dialog; Escape gives the focus back to the button.
  for (let i = 0; i < 40; i += 1) await page.keyboard.press("Tab");
  expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Columns", exact: true })).toBeFocused();
  expect(await requests(page)).toBe(0);
});

for (const direction of ["ltr", "rtl"] as const) {
  test(`T-QS-11 a drag in the chooser is one change, on release (${direction})`, async ({
    page,
  }) => {
    await openColumns(page, direction);
    const dialog = await openChooser(page);
    await page.evaluate(() => {
      const state = window as unknown as Harness & { changes: number };
      state.changes = 0;
      state.gridApi.subscribe(() => (state.changes += 1));
    });
    const changes = () => page.evaluate(() => (window as unknown as { changes: number }).changes);
    const grip = dialog.getByRole("button", { name: /^Move Amount/ });
    const from = (await grip.boundingBox())!;
    const target = (await dialog.locator('[data-bmesh-chooser-item="owner"]').boundingBox())!;
    const x = from.x + from.width / 2;
    await page.mouse.move(x, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, target.y + target.height * 0.8, { steps: 6 });
    await expect(dialog.locator('[data-bmesh-chooser-drop="after"]')).toHaveCount(1);
    expect(await changes()).toBe(0);
    await page.mouse.up();
    await expect(dialog.getByRole("status")).toHaveText("Amount moved to position 5 of 10");
    expect(await changes()).toBe(1);
    await expect(dialog.getByRole("button", { name: /^Move Amount/ })).toBeFocused();

    // Escape gives a drag up, and leaves the dialog open.
    const again = (await dialog.getByRole("button", { name: /^Move Amount/ }).boundingBox())!;
    await page.mouse.move(x, again.y + 5);
    await page.mouse.down();
    await page.mouse.move(x, from.y, { steps: 4 });
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(dialog).toBeVisible();
    expect(await changes()).toBe(1);

    await dialog.getByRole("button", { name: "Reset columns" }).click();
    await expect(dialog.getByRole("button", { name: "Reset columns" })).toBeDisabled();
    expect((await columnsOf(page)).hidden).toEqual(["segment", "rank"]);
    expect(await requests(page)).toBe(0);
  });
}

test("T-A11Y the menu, the + and the chooser have no axe violation", async ({ page }) => {
  await openColumns(page);
  const violations = async (selector: string) =>
    (
      await new AxeBuilder({ page })
        .include(selector)
        // A long menu scrolls with its items: the arrow keys focus them, no Tab does.
        .disableRules(selector.includes("menu") ? ["scrollable-region-focusable"] : [])
        .analyze()
    ).violations.map(({ id }) => id);
  await menuOf(page, "Amount").click();
  await expect(item(page, "Wider")).toBeVisible();
  expect(await violations("[data-bmesh-column-menu]")).toEqual([]);
  await page.keyboard.press("Escape");
  await openChooser(page);
  expect(await violations("[data-bmesh-toolbar-popover]")).toEqual([]);
});

test("T-A11Y at 200% zoom the chooser fits the page and scrolls", async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 360 });
  await openColumns(page);
  const dialog = await openChooser(page);
  const box = (await dialog.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(640);
  expect(box.y + box.height).toBeLessThanOrEqual(360);
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toHaveCount(0);
});

test.describe("with a finger", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 800, height: 700 } });
  test("T-A11Y the controls show without hover and are 24 px or more", async ({
    page,
    browserName,
  }) => {
    test.skip(browserName === "firefox", "Playwright has no mobile Firefox");
    await openColumns(page);
    const box = (await menuOf(page, "Account").boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(24);
    await expect(header(page, "account").locator(".bmesh-header-cell-controls")).toHaveCSS(
      "opacity",
      "1",
    );
    await menuOf(page, "Account").tap();
    await item(page, "Wider").tap();
    expect((await columnsOf(page)).widths.account).toBe(300);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Columns", exact: true }).tap();
    await page.getByRole("checkbox", { name: "Region" }).tap();
    await expect(header(page, "region")).toHaveCount(0);
  });
});

test("T-CP-15 the toolbar acts on the grid; a popover changes nothing of it", async ({ page }) => {
  await openColumns(page);
  // The grid draws its columns off screen a moment after it is mounted.
  await expect(page.locator("[data-bmesh-settling]")).toHaveCount(0);
  await page.waitForTimeout(300);
  // Any render of the grid that shows would change its DOM.
  await page.evaluate(() => {
    const state = window as unknown as { mutations: number };
    state.mutations = 0;
    new MutationObserver((records) => (state.mutations += records.length)).observe(
      document.querySelector(".bmesh-root")!,
      { childList: true, subtree: true, characterData: true },
    );
  });
  for (const name of ["No filters", "Group", "Customise", "Columns"]) {
    await page.getByRole("button", { name, exact: true }).click();
    const dialog = page.getByRole("dialog", { name });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toHaveCount(0);
  }
  expect(await page.evaluate(() => (window as unknown as { mutations: number }).mutations)).toBe(0);
  expect(await requests(page)).toBe(0);

  await page.getByRole("searchbox", { name: "Search" }).fill("Account 000012");
  await expect(page.locator('[data-bmesh-row-id="12"]')).toBeVisible();
  await expect(page.locator('[data-bmesh-row-id="0"]')).toHaveCount(0);
  await page.getByRole("button", { name: "Clear filters" }).click();
  // The grid keeps the row that was on top in its place; the others are back around it.
  await expect(page.locator('[data-bmesh-row-id="13"]')).toBeVisible();
  await expect(page.getByRole("searchbox", { name: "Search" })).toHaveValue("");

  await page.getByRole("button", { name: "Customise" }).click();
  await page.getByRole("radio", { name: "Comfortable" }).check();
  await expect
    .poll(async () => (await page.locator('[data-bmesh-row-id="13"]').boundingBox())!.height)
    .toBe(40);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Group", exact: true }).click();
  await page.getByRole("button", { name: "Group by Region" }).click();
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-bmesh-group-cell]").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Group: Region" })).toBeFocused();
});
