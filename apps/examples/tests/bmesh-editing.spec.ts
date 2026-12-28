/** P12 cell mode in a real browser: `?example=editing`, a slow server that can refuse a save. */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { exemptBodyScroller } from "./axe-exemption";

const cell = (page: Page, row: number, column: string): Locator =>
  page.locator(
    `[data-bmesh-row-id="PAY-${String(row).padStart(4, "0")}"] [data-bmesh-column-id="${column}"]`,
  );
const editor = (page: Page): Locator => page.locator(".bmesh-edit-host .bmesh-edit-input");
const said = (page: Page): Locator => page.locator(".bmesh-edit-status");
const alert = (page: Page): Locator => page.getByRole("alert");
const answerAfter = async (page: Page, seconds: string): Promise<void> => {
  await page.getByLabel("Server answers after").selectOption({ label: seconds });
};

test.beforeEach(async ({ page }) => {
  await page.goto("/?example=editing");
  await expect(cell(page, 1, "amount")).toHaveText("£0.00");
});

test("T-ED-04 keyboard only: open, type, save, and go on with the arrow keys", async ({ page }) => {
  await answerAfter(page, "0.3 s");
  await cell(page, 2, "amount").click();
  await expect(cell(page, 2, "amount")).toBeFocused();
  await page.keyboard.press("F2");
  await expect(editor(page)).toBeFocused();
  await expect(editor(page)).toHaveValue("137.31");
  await expect(editor(page)).toHaveAccessibleName("Amount of PAY-0002");
  await page.keyboard.type("1,250.5"); // replaces: the text is selected
  await page.keyboard.press("Enter");

  const target = cell(page, 2, "amount");
  await expect(target).toHaveAttribute("aria-busy", "true");
  await expect(target).toHaveAccessibleName("£1,250.50, Saving");
  await expect(said(page)).toHaveText("Saving");
  await expect(target).toBeFocused();
  await expect(target).not.toHaveAttribute("aria-busy", /.*/);
  await expect(target).toHaveText("£1,250.50");
  await expect(cell(page, 2, "version")).toHaveText("2");
  await expect(said(page)).toHaveText(/Saved/);

  // No pause between the keys: the focus is back on the cell when the editor closes.
  for (const key of ["ArrowDown", "Enter", "Escape", "ArrowDown", "Enter", "Enter", "ArrowUp"]) {
    await page.keyboard.press(key);
  }
  await expect(cell(page, 3, "amount")).toBeFocused();
  await expect(editor(page)).toHaveCount(0);
});

test("T-ED-04 Tab goes through the editable cells and on to the next row; no key is lost", async ({
  page,
}) => {
  await cell(page, 1, "payee").dblclick();
  await page.keyboard.press("ControlOrMeta+a"); // a text of several lines is added to, not replaced
  await page.keyboard.type("Ann");
  await page.keyboard.press("Tab");
  await page.keyboard.type("5");
  await page.keyboard.press("Tab");
  await page.keyboard.type("03/04/2027");
  await page.keyboard.press("Tab");
  await expect(cell(page, 1, "status").locator("select")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("radiogroup")).toBeFocused();
  await page.keyboard.press("3"); // the custom editor
  await page.keyboard.press("Tab");
  await expect(cell(page, 2, "payee").locator(".bmesh-edit-input")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("radiogroup")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(cell(page, 1, "payee")).toHaveText("Ann");
  await expect(cell(page, 1, "amount")).toHaveText("£5.00");
  await expect(cell(page, 1, "due")).toHaveText("2027-04-03");
  await expect(cell(page, 1, "priority")).toHaveText("3");
  await expect(cell(page, 1, "version")).toHaveText("5");
});

test("T-ED-08, T-ED-09 an invalid value: Enter keeps the editor, a click elsewhere keeps the text", async ({
  page,
}) => {
  await cell(page, 1, "amount").dblclick();
  await editor(page).fill("12.345");
  await page.keyboard.press("Enter");
  await expect(alert(page)).toHaveText("Enter a number with up to two decimal places");
  await expect(alert(page)).toBeVisible();
  await expect(editor(page)).toBeFocused();
  await expect(editor(page)).toHaveAttribute("aria-invalid", "true");
  await expect(editor(page)).toHaveAccessibleDescription(
    "Enter a number with up to two decimal places",
  );
  await page.keyboard.press("Backspace");
  await expect(editor(page)).not.toHaveAttribute("aria-invalid", /.*/);

  await editor(page).fill("abc");
  await cell(page, 3, "payee").click();
  await expect(editor(page)).toHaveCount(0);
  await expect(cell(page, 3, "payee")).toBeFocused();
  const failed = cell(page, 1, "amount");
  await expect(failed).toHaveAttribute("aria-invalid", "true");
  await expect(failed).toHaveAccessibleName("abc, Enter a valid number");
  await failed.click();
  await page.keyboard.press("F2");
  await expect(editor(page)).toHaveValue("abc");
  await page.keyboard.press("Escape");
  await expect(failed).toHaveAttribute("aria-invalid", "true");
  await page.keyboard.press("Escape");
  await expect(failed).not.toHaveAttribute("aria-invalid", /.*/);
  await expect(failed).toHaveText("£0.00");
});

test("T-ED-12 a refused save keeps the value, shows why, and is sent again with Enter", async ({
  page,
}) => {
  await answerAfter(page, "0.3 s");
  await page.getByRole("button", { name: "Fail the next save" }).click();
  await cell(page, 2, "amount").dblclick();
  await editor(page).fill("99");
  await page.keyboard.press("Enter");
  const target = cell(page, 2, "amount");
  await expect(target).toHaveAttribute("aria-invalid", "true");
  await expect(target).toHaveAccessibleName("£99.00, Could not save: The period is closed");
  await expect(said(page)).toHaveText("Could not save: The period is closed");
  await target.hover();
  await expect(page.getByText("Could not save: The period is closed").last()).toBeVisible();
  // The refused text stands over the saved one. The rule reads the covered text, and the name has the one on top.
  const results = await new AxeBuilder({ page })
    .include(".bmesh-root")
    .disableRules(["label-content-name-mismatch"])
    .analyze();
  expect(exemptBodyScroller(results.violations)).toEqual([]);

  await expect(target).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(editor(page)).toHaveValue("99");
  await page.keyboard.press("Enter");
  await expect(target).toHaveText("£99.00");
  await expect(target).not.toHaveAttribute("aria-invalid", /.*/);
});

test("T-ED-07 an editor that is scrolled away, both ways, keeps its text and gets the focus back", async ({
  page,
}) => {
  await page.setViewportSize({ width: 620, height: 700 });
  await cell(page, 2, "amount").dblclick();
  await editor(page).fill("77");
  const viewport = page.locator(".bmesh-viewport");
  await viewport.evaluate((element) => (element.scrollTop = 6_000));
  await expect(cell(page, 200, "amount")).toBeVisible();
  await viewport.evaluate((element) => (element.scrollTop = 0));
  await expect(editor(page)).toBeVisible();
  await expect(editor(page)).toHaveValue("77");
  await expect(editor(page)).toBeFocused();
  await viewport.evaluate((element) => (element.scrollLeft = 5_000));
  await page.waitForTimeout(300);
  await viewport.evaluate((element) => (element.scrollLeft = 0));
  await expect(editor(page)).toHaveValue("77");
  await expect(editor(page)).toBeFocused();
  // The editor's cell is the grid's one tab stop again (INV-12).
  const stops = (): Promise<string[]> =>
    page
      .locator("[data-bmesh-root]")
      .evaluate((grid) =>
        [...grid.querySelectorAll<HTMLElement>("a[href],button,input,select,textarea,[tabindex]")]
          .filter((element) => element.tabIndex >= 0)
          .map((element) => element.closest("[data-bmesh-column-id]")?.textContent ?? "?"),
      );
  await expect.poll(async () => (await stops()).length).toBe(1);
  await expect(cell(page, 2, "amount")).toHaveAttribute("tabindex", "0");
  await page.keyboard.type("8");
  await page.keyboard.press("Enter");
  await expect(cell(page, 2, "amount")).toHaveAccessibleName(/^£778\.00/);
});

test("T-ED-07 a pending save is still marked after a sort and a refresh", async ({ page }) => {
  await answerAfter(page, "5 s");
  await cell(page, 1, "payee").dblclick();
  await editor(page).fill("Pending Ltd");
  await page.keyboard.press("Enter");
  await page.getByRole("columnheader", { name: /Amount/ }).click();
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect(cell(page, 1, "payee")).toHaveAttribute("aria-busy", "true");
  await expect(cell(page, 1, "payee").locator(".bmesh-edit-mark")).toHaveText("Pending Ltd");
});

test("T-ED-15, T-ED-16 the row stays after a save; with `move` it goes and the focus goes along", async ({
  page,
}) => {
  await answerAfter(page, "0 s");
  await page.getByRole("columnheader", { name: /Amount/ }).click();
  const first = page.locator('.bmesh-row[data-bmesh-row-parity="even"]').first();
  await expect(cell(page, 1, "amount")).toHaveText("£0.00");
  await cell(page, 1, "amount").dblclick();
  const before = await cell(page, 1, "amount").boundingBox();
  await editor(page).fill("30");
  await page.keyboard.press("Enter");
  await expect(cell(page, 1, "amount")).toHaveText("£30.00");
  expect(await cell(page, 1, "amount").boundingBox()).toEqual(before);
  await expect(first).toBeVisible();

  await page.getByLabel("After an edit the row").selectOption("move");
  await cell(page, 1, "amount").dblclick();
  await editor(page).fill("60");
  await page.keyboard.press("Enter");
  await expect(cell(page, 1, "amount")).toHaveText("£60.00");
  await expect
    .poll(async () => (await cell(page, 1, "amount").boundingBox())?.y)
    .toBeGreaterThan(before!.y + 20);
  await expect(cell(page, 1, "amount")).toBeFocused();
});

test("T-ED-31 a saved row stays until rows load, then it is in its real place; the keyboard stays in the grid", async ({
  page,
}) => {
  // Pages of 100 rows: the example reads all 500 at once.
  await page.route(/examples\/editing\.tsx/, async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace(
      /locale: "en-GB",\s*interaction/,
      'locale: "en-GB", maxRowsPerRequest: 100, interaction',
    );
    expect(body).toContain("maxRowsPerRequest: 100");
    await route.fulfill({ response, body });
  });
  await page.goto("/?example=editing");
  await answerAfter(page, "0 s");
  await page.getByRole("columnheader", { name: /Amount/ }).click();
  await expect(cell(page, 1, "amount")).toHaveText("£0.00");
  const shown = (): Promise<string[]> =>
    page.locator("[data-bmesh-row-id^=PAY]").evaluateAll((rows) =>
      rows
        .map((row) => ({ top: row.getBoundingClientRect().top, id: row.dataset.bmeshRowId! }))
        .sort((a, b) => a.top - b.top)
        .map(({ id }) => id),
    );
  const before = await shown();
  const third = Number(before[2]!.slice(4));
  await cell(page, third, "amount").dblclick();
  await editor(page).fill("99999");
  await page.keyboard.press("Enter");
  await expect(cell(page, third, "amount")).toHaveText("£99,999.00");
  await page.waitForTimeout(300);
  expect((await shown()).slice(0, before.length)).toEqual(before);

  const viewport = page.locator(".bmesh-viewport");
  const top = (): Promise<number> => viewport.evaluate((element) => element.scrollTop);
  const focused = (): Promise<string | undefined> =>
    page.evaluate(
      () => document.activeElement?.closest<HTMLElement>("[data-bmesh-row-id]")?.dataset.bmeshRowId,
    );
  expect(await focused()).toBe(before[2]);
  const rowHeight = (await cell(page, third, "amount").boundingBox())!.height;
  // Past the rows that are loaded: the row goes, and the one in its place has the focus. What is on screen stays
  // where it is: the offset takes in the row that left from above, once (DV-12-64).
  for (const [to, by] of [
    [1_200, 1],
    [3_200, 0],
    [4_800, 0],
  ] as const) {
    await viewport.evaluate((element, y) => (element.scrollTop = y), to);
    await page.waitForTimeout(300);
    expect(Math.abs((await top()) - (to - by * rowHeight))).toBeLessThanOrEqual(1);
  }
  expect(await focused()).toBe(before[3]);
  await viewport.evaluate((element) => (element.scrollTop = 0));
  await expect
    .poll(async () => (await shown()).slice(0, 5))
    .toEqual([before[0], before[1], ...before.slice(3, 6)]);
  await page.keyboard.press("ArrowDown");
  await expect.poll(focused).toBe(before[4]);
  await page.keyboard.press("Control+End");
  await expect(cell(page, third, "amount")).toHaveText("£99,999.00");
});

test("T-ED-01, T-ED-03 a locked row has no editor and is read as read-only", async ({ page }) => {
  await cell(page, 4, "amount").dblclick(); // PAY-0004 is locked
  await expect(editor(page)).toHaveCount(0);
  await expect(cell(page, 4, "amount")).toHaveAttribute("aria-readonly", "true");
  await cell(page, 5, "amount").click();
  await expect(cell(page, 5, "amount")).not.toHaveAttribute("aria-readonly", /.*/);
  await page.keyboard.type("42"); // typing starts an edit here
  await expect(editor(page)).toHaveValue("42");
});

test("T-ED-06 the editor of a pinned column stays with its pane", async ({ page }) => {
  await page.setViewportSize({ width: 620, height: 700 });
  await page.evaluate(() => {
    // The payee is editable; pin it through the grid's own column menu state.
    (
      window as unknown as { gridApi?: { setColumnPinning(id: string, pin: "start"): void } }
    ).gridApi?.setColumnPinning("payee", "start");
  });
  await cell(page, 1, "payee").dblclick();
  const before = await editor(page).boundingBox();
  await page.locator(".bmesh-viewport").evaluate((element) => (element.scrollLeft = 200));
  await page.waitForTimeout(200);
  expect(await editor(page).boundingBox()).toEqual(before);
});

test("T-ED-08 a text with a line break keeps it when something is added to it", async ({
  page,
}) => {
  await page.route(/examples\/editing\.tsx/, async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    await route.fulfill({ response, body: body.replaceAll("Supplier ", "Line one\\nLine two ") });
  });
  await page.goto("/?example=editing");
  const cell = page.locator('[data-bmesh-row-id="PAY-0001"] [data-bmesh-column-id="payee"]');
  await expect(cell).toContainText("Line two");
  await cell.dblclick();
  const input = page.locator(".bmesh-edit-host .bmesh-edit-input");
  await input.press("End");
  await page.keyboard.type("!");
  await input.press("Enter");
  // The mark holds the value that is sent.
  await expect(cell.locator(".bmesh-edit-mark")).toHaveText(/Line one\nLine two 0!/, {
    useInnerText: false,
  });
});

test("T-ED-07 what the app interrupts is kept as a draft, listed while it is off screen, and never sent", async ({
  page,
}) => {
  const api = "window.gridApi";
  await cell(page, 2, "amount").dblclick();
  await editor(page).fill("15");
  await page.evaluate(`${api}.setSort([{ field: "amount", direction: "desc" }])`);
  const notice = page.getByRole("group", { name: "1 change that is not on screen is not saved" });
  await expect(notice).toContainText("Amount of PAY-0002: 15 (Not saved yet)");
  await expect(notice).toBeInViewport({ ratio: 1 }); // the grid is taller than the window
  const results = await new AxeBuilder({ page }).include(".bmesh-root").analyze();
  expect(exemptBodyScroller(results.violations)).toEqual([]);
  // The user goes on elsewhere: still nothing is sent.
  await page.locator('[data-bmesh-column-id="amount"][role="gridcell"]').first().click();
  await expect(said(page)).not.toHaveText(/Saving/);
  await page.evaluate(`${api}.setSort([])`);
  await expect(notice).toHaveCount(0);
  await expect(cell(page, 2, "amount")).toHaveAccessibleName("15, Not saved yet");
  await cell(page, 2, "amount").click();
  await page.keyboard.press("F2");
  await expect(editor(page)).toHaveValue("15");
  await page.keyboard.type("1500");
  await page.keyboard.press("Enter");
  await expect(cell(page, 2, "amount")).toHaveText("£1,500.00");
  await expect(cell(page, 2, "amount")).not.toHaveAttribute("aria-busy", /.*/);
});

test("T-ED-10 Ctrl+C held on a failed cell while the page is busy: the grid keeps its own text", async ({
  page,
  context,
  browserName,
}) => {
  // Firefox does not let a page read the clipboard.
  const canRead = browserName === "chromium";
  if (canRead) await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const formatted = (): Promise<string> =>
    page.evaluate(() =>
      (
        window as never as { gridApi: { getFormattedCellValue(a: string, b: string): string } }
      ).gridApi.getFormattedCellValue("PAY-0002", "amount"),
    );
  const before = await formatted();
  await answerAfter(page, "0 s");
  await page.getByRole("button", { name: "Fail the next save" }).click();
  const target = cell(page, 2, "amount");
  await target.dblclick();
  await editor(page).fill("4321");
  await editor(page).press("Enter");
  await expect(target).toHaveAttribute("aria-invalid", "true");
  await expect(target).toBeFocused();
  await page.keyboard.down("ControlOrMeta");
  await page.evaluate(
    () =>
      void setTimeout(() => {
        const end = performance.now() + 700;
        while (performance.now() < end);
      }, 20),
  );
  await page.waitForTimeout(60);
  await Promise.all([page.keyboard.down("c"), page.keyboard.down("c"), page.keyboard.down("c")]);
  await page.keyboard.up("c");
  await page.keyboard.up("ControlOrMeta");
  expect(await formatted()).toBe(before);
  if (canRead) {
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("£4,321.00");
  }
  // Another cell of the row is saved: the grid writes the cells of the row again.
  await cell(page, 2, "payee").dblclick();
  await editor(page).fill("Other");
  await editor(page).press("Enter");
  await expect(cell(page, 2, "payee")).toHaveText("Other");
  await target.focus();
  await target.press("Escape"); // drops the failed value
  await expect(page.locator(".bmesh-edit-mark")).toHaveCount(0);
  await expect(target).toHaveText(before);
});

test("T-ED-04 Delete opens the editor empty and sends nothing: Escape keeps, Enter saves", async ({
  page,
}) => {
  await answerAfter(page, "0 s");
  const target = cell(page, 2, "amount");
  await target.click();
  await page.keyboard.press("Delete");
  await expect(editor(page)).toBeFocused();
  await expect(editor(page)).toHaveValue("");
  await expect(cell(page, 2, "version")).toHaveText("1");
  await page.keyboard.press("Escape");
  await expect(editor(page)).toHaveCount(0);
  await expect(target).toHaveText("£137.31");
  await expect(cell(page, 2, "version")).toHaveText("1");

  await page.keyboard.press("Delete");
  await page.keyboard.press("Enter");
  await expect(cell(page, 2, "version")).toHaveText("2");
  await expect(target).not.toHaveText("£137.31");
  await expect(target).toBeFocused();
});

test("T-ED-04 Delete on a cell with a list opens it with nothing picked and sends nothing", async ({
  page,
}) => {
  await answerAfter(page, "0 s");
  const target = cell(page, 2, "status");
  const before = await target.textContent();
  await target.click();
  await page.keyboard.press("Delete");
  await expect(page.locator(".bmesh-edit-host")).toBeVisible();
  await expect(cell(page, 2, "version")).toHaveText("1");
  await page.keyboard.press("Escape");
  await expect(page.locator(".bmesh-edit-host")).toHaveCount(0);
  await expect(target).toHaveText(before!);
  await expect(cell(page, 2, "version")).toHaveText("1");
});

test("an amount pasted from a total keeps its minus in the editor", async ({ page }) => {
  await page.evaluate(() => {
    const area = document.body.appendChild(document.createElement("textarea"));
    area.id = "copy-source";
    area.value = "\u2212£5.00";
    area.select();
  });
  await page.keyboard.press("ControlOrMeta+c");
  await page.locator("#copy-source").evaluate((element) => element.remove());
  await cell(page, 2, "amount").click();
  await page.keyboard.press("F2");
  await expect(editor(page)).toBeFocused();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("ControlOrMeta+v");
  await page.keyboard.press("Enter");
  await expect(cell(page, 2, "amount")).toHaveText("-£5.00");
});
