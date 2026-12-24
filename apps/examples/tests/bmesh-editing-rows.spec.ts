/** Row mode in a real browser: `?example=row-mode`, the lines of a react-hook-form with a rule across them. */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { exemptBodyScroller } from "./axe-exemption";

const cell = (page: Page, row: string, column: string): Locator =>
  page.locator(`[data-bmesh-row-id="${row}"] [data-bmesh-column-id="${column}"]`);
const field = (page: Page, row: string, column: string): Locator =>
  page.locator(`[data-bmesh-row-id="${row}"] [data-bmesh-draft-field="${column}"]`);
const said = (page: Page): Locator => page.locator(".bmesh-edit-status");
const alert = (page: Page): Locator => page.getByRole("alert");
const send = (page: Page): Locator => page.getByRole("button", { name: "Send" });
/** What the form holds. */
const values = (page: Page): Promise<Record<string, string | null>[]> =>
  page.evaluate(() => (window as any).rowMode.form.getValues("lines"));
const start = async (page: Page, query = ""): Promise<void> => {
  await page.goto(`/?example=row-mode${query}`);
  await expect(cell(page, "l1", "amount")).toHaveText(/£/);
};

test("T-ED-20 by keyboard: open a line, type, commit and cancel", async ({ page }) => {
  await start(page);
  await cell(page, "l1", "amount").click();
  await page.keyboard.press("F2");
  await expect(field(page, "l1", "amount")).toBeFocused();
  await expect(field(page, "l1", "amount")).toHaveAccessibleName("Amount, row 2");
  await page.keyboard.type("1,00.5x"); // replaces: the text is selected
  await page.keyboard.press("Enter");
  await expect(field(page, "l1", "amount")).toHaveAccessibleDescription("Enter a valid number");
  await expect(said(page)).toHaveText("1 row needs fixing");
  await expect(page.locator(".bmesh-edit-message")).toHaveText("Enter a valid number");
  await expect(page.locator(".bmesh-edit-message")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("100.50");
  await page.keyboard.press("Enter");
  await expect(cell(page, "l1", "amount")).toBeFocused();
  await expect(cell(page, "l1", "amount")).toHaveText("£100.50");
  // T-ED-26: what is left is calculated in every line.
  await expect(cell(page, "l2", "rest")).toHaveText("£49.50");

  await page.keyboard.press("F2");
  await page.keyboard.type("7");
  await expect(cell(page, "l2", "rest")).toHaveText("£143.00");
  await page.keyboard.press("Escape");
  await expect(cell(page, "l1", "amount")).toBeFocused();
  await expect(cell(page, "l1", "amount")).toHaveText("£100.50");
  await expect(cell(page, "l2", "rest")).toHaveText("£49.50");
});

test("T-ED-26 a choice fills in another field of its line", async ({ page }) => {
  await start(page);
  await cell(page, "l1", "account").dblclick();
  await expect(field(page, "l1", "account")).toBeFocused();
  await field(page, "l1", "account").selectOption("Rent");
  await expect(field(page, "l1", "tax")).toHaveValue("0%");
});

test("a click into a field leaves the caret where it is, and the focus never leaves the field", async ({
  page,
}) => {
  await start(page);
  await cell(page, "l1", "account").dblclick();
  await field(page, "l2", "text").waitFor({ state: "detached" });
  await cell(page, "l2", "text").dblclick();
  await expect(field(page, "l2", "text")).toBeFocused();
  await field(page, "l1", "tax").click();
  await page.evaluate(() => {
    const moves: string[] = ((window as any).moves = []);
    const note = ({ target }: Event) => moves.push((target as Element).tagName);
    document.addEventListener("focusin", note, true);
  });
  const text = field(page, "l2", "text");
  const { width, height } = (await text.boundingBox())!;
  await text.click({ position: { x: width - 6, y: height / 2 } });
  await page.waitForTimeout(100);
  await page.keyboard.type("!");
  await expect(text).toHaveValue("Team lunch!");
  expect(await page.evaluate(() => (window as any).moves)).toEqual(["INPUT"]);
});

test("INV-12 Tab goes through the open lines and out of the grid, both ways", async ({ page }) => {
  await start(page);
  await cell(page, "l1", "account").dblclick();
  await cell(page, "l2", "account").dblclick();
  await field(page, "l1", "account").focus();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("button", { name: "Add from CSV" })).toBeFocused();
  await page.keyboard.press("Tab"); // the one tab stop: the cell that had the focus, so its field
  await expect(field(page, "l1", "account")).toBeFocused();
  for (const column of ["tax", "text", "due", "amount"]) {
    await page.keyboard.press("Tab");
    await expect(field(page, "l1", column)).toBeFocused();
  }
  await page.keyboard.press("Tab");
  await expect(field(page, "l2", "account")).toBeFocused();
  await field(page, "l2", "amount").focus();
  await page.keyboard.press("Tab");
  await expect(send(page)).toBeFocused();
});

test("T-ED-21 add with the rest filled in, duplicate, remove; Escape takes a new line out", async ({
  page,
}) => {
  await start(page);
  await cell(page, "l2", "amount").dblclick();
  await page.keyboard.type("50");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Add a line" }).click();
  await expect.poll(async () => (await values(page)).at(-1)!.amount).toBe("200.00");
  await expect(page.locator(":focus")).toHaveAccessibleName("Account, row 4");
  await page.keyboard.press("Escape");
  expect(await values(page)).toHaveLength(3);
  await expect(cell(page, "l2", "account")).toBeFocused();
  await cell(page, "l1", "actions").getByRole("button", { name: "Duplicate" }).click();
  await expect(page.locator(":focus")).toHaveAccessibleName("Account, row 3");
  expect((await values(page)).map(({ amount }) => amount)).toEqual([
    "600.00",
    "150.00",
    "150.00",
    "50",
  ]);
  await cell(page, "l1", "actions").getByRole("button", { name: "Remove" }).click();
  expect(await values(page)).toHaveLength(3);
  await expect(page.locator('[role="grid"] :focus')).toHaveCount(1);
});

test("T-ED-23, T-ED-25 the submit opens the lines with errors, and says that of the form", async ({
  page,
}) => {
  await start(page);
  await cell(page, "l1", "amount").dblclick();
  await page.keyboard.type("5");
  await page.keyboard.press("Enter");
  await send(page).click();
  await expect(alert(page)).toHaveText("The lines are 855.00 together, not 1000.00");
  await cell(page, "l2", "account").dblclick();
  await field(page, "l2", "account").selectOption("");
  await expect(alert(page)).toHaveText("");
  await send(page).click();
  await expect(field(page, "l2", "account")).toBeFocused();
  await expect(field(page, "l2", "account")).toHaveAccessibleDescription("Enter a value");
  await field(page, "l2", "account").selectOption("Meals");
  await field(page, "l2", "amount").fill("395");
  await send(page).click();
  await expect(page.locator("output")).toHaveText("Sent 3 lines");
  await expect(page.locator("[data-bmesh-draft-field]")).toHaveCount(0);
});

test("T-ED-24 a sheet and a CSV file become lines", async ({ page }) => {
  await start(page);
  await cell(page, "l2", "account").dblclick();
  await field(page, "l2", "account").evaluate((element) => {
    const data = new DataTransfer();
    data.setData("text/plain", "Travel\t20%\tTrain\t28/03/2027\t1,000.25\nNobody\t\t\t\t7");
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
    // Firefox leaves the data of an event that a script made empty.
    Object.defineProperty(event, "clipboardData", { value: data });
    element.dispatchEvent(event);
  });
  await expect(said(page)).toHaveText("2 rows pasted. 1 cell needs fixing");
  expect((await values(page)).slice(2)).toMatchObject([
    { account: "Travel", text: "Train", due: "2027-03-28", amount: "1000.25" },
    { account: "Nobody", amount: "7" },
  ]);
  await page.getByRole("button", { name: "Add from CSV" }).click();
  expect((await values(page)).at(-1)).toMatchObject({ due: "2027-04-01", amount: "12.50" });
});

test("INV-4 lines that a paste cut are said to who sees the page too", async ({ page }) => {
  await start(page);
  await cell(page, "l2", "account").dblclick();
  await field(page, "l2", "account").evaluate((element) => {
    const data = new DataTransfer();
    data.setData(
      "text/plain",
      Array.from({ length: 600 }, (_, at) => `Travel\t\t${at}`).join("\n"),
    );
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: data });
    element.dispatchEvent(event);
  });
  await expect(said(page)).toHaveText("Only the first 498 rows were pasted");
  // The region for screen readers is one pixel wide.
  const widths = await page
    .getByText("Only the first 498 rows were pasted")
    .evaluateAll((all) => all.map((element) => element.getBoundingClientRect().width));
  expect(Math.max(...widths)).toBeGreaterThan(50);
});

test("a posted line is locked, and right to left the fields are in their cells", async ({
  page,
}) => {
  await start(page);
  await cell(page, "l0", "amount").dblclick();
  await expect(field(page, "l0", "amount")).toHaveCount(0);
  await page.getByLabel("Direction").selectOption("rtl");
  await cell(page, "l1", "amount").dblclick();
  const [outer, inner] = await Promise.all([
    cell(page, "l1", "amount").boundingBox(),
    field(page, "l1", "amount").boundingBox(),
  ]);
  expect(Math.abs(outer!.x - inner!.x)).toBeLessThan(3);
  expect(Math.abs(outer!.width - inner!.width)).toBeLessThan(4);
});

test("INV-20 200 open lines: one commit for a frame of a scroll, and the focus, caret and text stay", async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).commits = 0;
    (window as any).__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true,
      renderers: new Map(),
      inject: () => 1,
      onCommitFiberRoot: () => void ((window as any).commits += 1),
      onCommitFiberUnmount() {},
      onPostCommitFiberRoot() {},
    };
  });
  await start(page, "&rows=200");
  await page.evaluate(() => {
    const { session, source } = (window as any).rowMode;
    for (const id of source.getRowIds()) session.openRow(id, { focus: id === "l0" });
  });
  await expect(field(page, "l0", "account")).toBeFocused(); // T-ED-22
  const caret = (from: number, to: number): Promise<void> =>
    field(page, "l3", "text").evaluate(
      (element: HTMLInputElement, range) => element.setSelectionRange(...range),
      [from, to] as [number, number],
    );
  await field(page, "l3", "text").click();
  await caret(0, 0);
  await page.keyboard.type("typed ");
  await field(page, "l4", "amount").fill("12x");
  await field(page, "l3", "text").focus();
  await caret(2, 4);
  const perFrame = await page.evaluate(async () => {
    const list = document.querySelector(".bmesh-viewport")!;
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const quiet = async () => {
      for (let still = 0, seen = -1; still < 10; still += 1) {
        await frame();
        if ((window as any).commits !== seen) still = 0;
        seen = (window as any).commits;
      }
    };
    await quiet();
    const counts: number[] = [];
    for (let step = 0; step < 60; step += 1) {
      const before = (window as any).commits;
      list.scrollTop += 60;
      await frame();
      counts.push((window as any).commits - before);
    }
    await quiet();
    return counts;
  });
  expect(Math.max(...perFrame)).toBe(1);
  await expect(field(page, "l4", "amount")).toHaveCount(0);
  await expect(field(page, "l3", "text")).toBeFocused();
  await expect(page.locator('[data-bmesh-draft-field="amount"]').nth(9)).toHaveValue("1.00");
  const nodes = await page.locator("[data-bmesh-root] *").count();
  expect(nodes).toBeLessThan(2_500);
  await page.evaluate(() => void (document.querySelector(".bmesh-viewport")!.scrollTop = 0));
  await expect(field(page, "l4", "amount")).toHaveValue("12x");
  await expect(field(page, "l3", "text")).toHaveValue("typed Line 3");
  expect(
    await field(page, "l3", "text").evaluate((element: HTMLInputElement) => [
      element === document.activeElement,
      element.selectionStart,
      element.selectionEnd,
    ]),
  ).toEqual([true, 2, 4]);
});

test("T-ED-27 an editor of the whole line: the focus comes with its data, and Tab stays in it", async ({
  page,
}) => {
  await start(page, "&editor=row");
  await cell(page, "l1", "amount").dblclick();
  const editor = page.getByRole("group", { name: "Row 2" });
  await expect(editor).toHaveText(/Loading/);
  const [account, amount] = [
    editor.getByLabel("Account, row 2"),
    editor.getByLabel("Amount, row 2"),
  ];
  await expect(amount).toBeFocused(); // the field that was used is there at once
  await page.keyboard.press("Escape");
  await expect(editor).toHaveCount(0);
  await cell(page, "l1", "account").dblclick();
  await expect(account).toBeFocused();
  await expect(editor).toBeInViewport();
  await page.keyboard.press("Tab");
  await expect(amount).toBeFocused();
  await amount.fill("12x");
  await page.keyboard.press("Enter");
  await expect(amount).toHaveAccessibleDescription("Enter a valid number");
  await amount.fill("12");
  await page.keyboard.press("Tab");
  await expect(editor.getByRole("button", { name: "Done" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(send(page)).toBeFocused();
  await page.keyboard.press("Shift+Tab"); // the one tab stop of the grid
  await expect(account).toBeFocused();
  await editor.getByRole("button", { name: "Done" }).click();
  await expect(cell(page, "l1", "amount")).toHaveText("£12.00");
});

test("T-A11Y axe finds nothing in open lines with errors", async ({ page }) => {
  await start(page);
  await cell(page, "l1", "amount").dblclick();
  await page.keyboard.type("x");
  await page.keyboard.press("Enter");
  await expect(field(page, "l1", "amount")).toHaveAttribute("aria-invalid", "true");
  const { violations } = await new AxeBuilder({ page }).include(".bmesh-root").analyze();
  expect(
    exemptBodyScroller(violations).map(({ id, nodes }) => [id, nodes.map(({ html }) => html)]),
  ).toEqual([]);
});
