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
    setColumnFilter(columnId: string, model: unknown): unknown;
  };
  queryLog: unknown[];
}

const openColumns = async (
  page: Page,
  direction: "ltr" | "rtl" = "ltr",
  more = "",
): Promise<void> => {
  await page.goto(`/?example=columns${more}`);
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
  // The guard at the edge of the dialog has the focus for a moment, before it passes it on.
  await expect
    .poll(() => dialog.evaluate((element) => element.contains(document.activeElement)))
    .toBe(true);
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
  // Its live region empties itself a second after "500 rows loaded".
  await expect(page.locator(".bmesh-root > [role=status]")).toHaveText("");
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
  for (const name of ["No filters", "Group", "Sort", "Customise", "Columns"]) {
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

const filterBy = (page: Page, ids: readonly string[]) =>
  page.evaluate((columnIds) => {
    for (const id of columnIds) {
      (window as unknown as Harness).gridApi.setColumnFilter(id, { op: "neq", value: "x" });
    }
  }, ids);

test("T-CP-22 an act that takes its own button away keeps the focus, in Firefox too", async ({
  page,
}) => {
  await openColumns(page);
  const button = (name: string | RegExp) => page.getByRole("button", { name });
  const press = async (name: string | RegExp) => {
    await button(name).first().focus();
    await page.keyboard.press("Enter");
  };
  await filterBy(page, ["region", "account"]);
  await press("2 filters");
  await press("Remove filter: Region Does not equal x");
  await expect(button("Remove filter: Region Does not equal x")).toHaveCount(0);
  await expect(button("Remove filter: Account Does not equal x")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(button("Close")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(button("No filters")).toBeFocused();

  await filterBy(page, ["region"]);
  await press("Clear filters");
  await expect(button("Clear filters")).toHaveCount(0);
  await expect(button("No filters")).toBeFocused();

  await press(/^Group$/);
  // The popover takes the focus a frame after it opens; an Enter before that would be taken from us.
  await expect(button("Close")).toBeFocused();
  await press("Group by Region");
  await expect(button("Stop grouping by Region")).toBeVisible();
  await expect(button("Group by Owner")).toBeFocused();
  await press("Stop grouping by Region");
  await expect(button("Group by Region")).toBeVisible();
  await expect(page.locator("[data-bmesh-toolbar-popover] :focus")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(button(/^Group$/)).toBeFocused();

  await press(/^Columns$/);
  await page.getByRole("checkbox", { name: "Region" }).uncheck();
  await press("Reset columns");
  await expect(page.getByRole("checkbox", { name: "Region" })).toBeChecked();
  await expect(button("Reset columns")).toBeFocused();
  await expect(button("Reset columns")).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(button(/^Columns$/)).toBeFocused();
});

test("T-CP-23 a drag released outside the list changes nothing; its edge still scrolls, in Firefox too", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 380 });
  await openColumns(page);
  const dialog = await openChooser(page);
  const list = dialog.locator("[data-bmesh-chooser-list]");
  const scrollTop = () => list.evaluate((element) => element.scrollTop);
  const before = (await columnsOf(page)).order;
  const rows = dialog.locator('ul[aria-label="Not pinned"] [data-bmesh-chooser-item]');
  const grip = rows.last().locator("[data-bmesh-chooser-grip]");
  const toEnd = () => list.evaluate((element) => void (element.scrollTop = element.scrollHeight));
  const seen = (await list.boundingBox())!;
  const middle = seen.y + seen.height / 2;
  for (const [x, y] of [
    [seen.x + 20, seen.y - 40],
    [seen.x + 20, seen.y + seen.height + 30],
    [seen.x + seen.width + 60, middle],
  ] as const) {
    await toEnd();
    const from = (await grip.boundingBox())!;
    await page.mouse.move(from.x + 5, from.y + 5);
    await page.mouse.down();
    await page.mouse.move(from.x + 5, middle, { steps: 3 });
    await page.mouse.move(x, y, { steps: 3 });
    await expect(dialog.locator("[data-bmesh-chooser-drop]")).toHaveCount(0);
    await page.mouse.up();
    expect((await columnsOf(page)).order).toEqual(before);
  }
  // At the edge, still inside, the list scrolls, and a drop there lands where the line is.
  await toEnd();
  const from = (await grip.boundingBox())!;
  const bottom = await scrollTop();
  const moved = await rows.last().getAttribute("data-bmesh-chooser-item");
  await page.mouse.move(from.x + 5, from.y + 5);
  await page.mouse.down();
  for (let i = 0; i < 6; i += 1) await page.mouse.move(from.x + 5 + (i % 2), seen.y + 8);
  expect(await scrollTop()).toBeLessThan(bottom);
  const line = dialog.locator("[data-bmesh-chooser-drop]");
  const target = await line.getAttribute("data-bmesh-chooser-item");
  const placement = await line.getAttribute("data-bmesh-chooser-drop");
  await page.mouse.up();
  const { order } = await columnsOf(page);
  expect(order.indexOf(moved!) - order.indexOf(target!)).toBe(placement === "after" ? 1 : -1);
});

test("T-CP-32 a column that moves out of sight is scrolled in, with the focus, in Firefox too", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1000, height: 600 });
  await openColumns(page);
  const isInSight = (id: string) =>
    header(page, id).evaluate((cell) => {
      const { left, top, width, height } = cell.getBoundingClientRect();
      const hit = document.elementFromPoint(left + width / 2, top + height / 2);
      return hit !== null && cell.contains(hit);
    });
  await header(page, "amount").focus();
  for (let i = 0; i < 4; i += 1) {
    await page.keyboard.press("Alt+ArrowDown");
    await item(page, "Move right").focus();
    await page.keyboard.press("Enter");
    await expect(item(page, "Move right")).toHaveCount(0);
    await expect(header(page, "amount")).toBeFocused();
    await expect.poll(() => isInSight("amount")).toBe(true);
  }
  expect(
    await page.locator(".bmesh-viewport").evaluate((element) => element.scrollLeft),
  ).toBeGreaterThan(0);
});

test("T-CP-34 in a modal dialog of the app the menu and the chooser keep their focus, in Firefox too", async ({
  page,
}) => {
  await openColumns(page, "ltr", "&dialog");
  await header(page, "region").focus();
  await page.keyboard.press("Alt+ArrowDown");
  await item(page, "Hide column").focus();
  await page.keyboard.press("Enter");
  await expect(header(page, "region")).toHaveCount(0);
  await expect(header(page, "owner")).toBeFocused();
  await page.keyboard.press("Alt+ArrowDown");
  await item(page, "Pin end").focus();
  await page.keyboard.press("Enter");
  await expect(item(page, "Pin end")).toHaveCount(0);
  await expect(header(page, "owner")).toBeFocused();
  // Escape closes the menu, and the chooser, but not the dialog around them.
  const app = page.getByRole("dialog", { name: "Accounts" });
  await page.keyboard.press("Alt+ArrowDown");
  await expect(item(page, "Hide column")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(item(page, "Hide column")).toHaveCount(0);
  await expect(app).toBeVisible();
  const chooser = await openChooser(page);
  await chooser.getByRole("checkbox", { name: "Region" }).check();
  await page.keyboard.press("Escape");
  await expect(chooser).toHaveCount(0);
  await expect(app).toBeVisible();
  await expect(header(page, "region")).toBeVisible();
});

test("T-CP-34 a click beside the menu or the chooser closes it and leaves a focus, in Firefox too", async ({
  page,
}) => {
  await openColumns(page);
  const cell = page.locator('[data-bmesh-row-id="8"] [data-bmesh-column-id="score"]');
  const hasFocus = () => page.evaluate(() => document.activeElement !== document.body);
  await header(page, "region").focus();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(item(page, "Hide column")).toBeVisible();
  await cell.click();
  await expect(item(page, "Hide column")).toHaveCount(0);
  await expect.poll(hasFocus).toBe(true);
  const chooser = await openChooser(page);
  await cell.click();
  await expect(chooser).toHaveCount(0);
  await expect.poll(hasFocus).toBe(true);
});

test("T-CP-28 T-CP-34 the chooser counts hidden columns, also during a search, in Firefox too", async ({
  page,
}) => {
  await openColumns(page);
  const dialog = await openChooser(page);
  await dialog.getByRole("searchbox").fill("o");
  // Fourth of ten: Segment and Rank are hidden, and counted.
  await dialog.getByRole("button", { name: "Move Region, position 4 of 10" }).focus();
  await page.keyboard.press("ArrowUp");
  await expect(dialog.getByRole("button", { name: "Move Region, position 3 of 10" })).toBeFocused();
  await expect(dialog.getByRole("status")).toHaveText("Region moved to position 3 of 10");
});
