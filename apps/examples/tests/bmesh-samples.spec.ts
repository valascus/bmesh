/**
 * The samples of the docs and the READMEs (`apps/examples/src/samples`): each one mounts, and the page
 * with everything does what it says. A console error, or a warning of ours, fails the test.
 */
import { expect, test, type Locator, type Page } from "@playwright/test";

const said: string[] = [];

test.beforeEach(({ page }) => {
  said.length = 0;
  page.on("console", (message) => {
    const isOurs = message.type() === "warning" && message.text().includes("[bmesh]");
    if (message.type() === "error" || isOurs) said.push(message.text());
  });
  page.on("pageerror", (error) => said.push(error.message));
});

test.afterEach(() => {
  expect(said).toEqual([]);
});

const open = async (page: Page, sample: string) => {
  await page.goto(`/?example=sample-${sample}`);
  await expect(
    page.locator('[role="grid"], [role="treegrid"]').and(page.getByLabel("Payments")),
  ).toBeVisible();
};

const row = (page: Page, id: string) => page.locator(`.bmesh-viewport [data-bmesh-row-id="${id}"]`);
const cell = (page: Page, id: string, column: string) =>
  row(page, id).locator(`[data-bmesh-column-id="${column}"]`);
/** A group row by the value of its group, as its label says it. */
const group = (page: Page, value: string) =>
  page.locator(".bmesh-group-row").filter({ hasText: value });
const footer = (page: Page) => page.getByRole("row", { name: /^Total/ });

const openGroup = async (page: Page, value: string) => {
  await group(page, value).getByRole("button").first().click();
  await expect(group(page, value)).toHaveAttribute("aria-expanded", "true");
};

test("local rows: the rows of the component are shown and sorted", async ({ page }) => {
  await open(page, "local-rows");
  await expect(cell(page, "p1", "payee")).toHaveText("Northwind");
  await expect(cell(page, "p1", "amount")).toHaveText("€1,250.00");
  await page.getByRole("columnheader", { name: "Amount" }).click();
  await expect(page.locator(".bmesh-viewport [data-bmesh-row-id]").first()).toHaveAttribute(
    "data-bmesh-row-id",
    "p3",
  );
});

test("server: pages and the sort come from getRows", async ({ page }) => {
  await open(page, "server");
  await expect(cell(page, "p0", "payee")).toHaveText("Payee 0");
  await page.getByRole("columnheader", { name: "Payee" }).click();
  await page.getByRole("columnheader", { name: "Payee" }).click();
  await expect(cell(page, "p499", "payee")).toBeVisible();
});

test("select, filter, group and total", async ({ page }) => {
  await open(page, "grouped");
  await expect(footer(page)).toContainText("1,350.00");
  await expect(group(page, "open")).toContainText("1,269.90");
  await openGroup(page, "open");
  await cell(page, "p1", "bmesh:selection").click();
  await expect(page.locator(".bmesh-toolbar-selection")).toContainText("1 selected");
  await page.getByRole("button", { name: "Filter: Payee" }).click();
  const popover = page.locator("[data-bmesh-column-filter-popover]");
  await popover.getByRole("textbox", { name: "Payee" }).fill("Fabrikam");
  await expect(row(page, "p1")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(popover).toHaveCount(0);
  await expect(footer(page)).toContainText("80.10");
});

test("editable cell: the saved value is in the rows of the app", async ({ page }) => {
  await open(page, "editable");
  await cell(page, "p1", "payee").dblclick();
  await page.getByRole("textbox").fill("Litware");
  await page.keyboard.press("Enter");
  await expect(cell(page, "p1", "payee")).toHaveText("Litware");
  await page.getByRole("columnheader", { name: "Payee" }).click();
  await expect(cell(page, "p1", "payee")).toHaveText("Litware");
});

test.describe("everything together", () => {
  test.beforeEach(async ({ page }) => {
    await open(page, "everything");
    await expect(footer(page)).toContainText("1,349.42");
    await openGroup(page, "open");
    await openGroup(page, "paid");
  });

  test("a saved edit stays after a refresh and sits in its right group", async ({ page }) => {
    await expect(group(page, "open")).toContainText("1,269.15");
    await expect(group(page, "paid")).toContainText("80.27");

    await cell(page, "p3", "status").dblclick();
    await page.getByRole("combobox").selectOption("paid");
    await page.keyboard.press("Enter");
    await expect(group(page, "open")).toContainText("1,250.10");
    // A double click to edit ticks nothing: only the checkboxes choose what an act gets.
    await expect(page.locator(".bmesh-toolbar-selection")).toHaveCount(0);
    await expect(group(page, "paid")).toContainText("99.32");
    await expect(footer(page)).toContainText("1,349.42");

    await page.getByRole("button", { name: "Refresh" }).click();
    await expect(group(page, "open")).toContainText("1,250.10");
    await expect(group(page, "paid")).toContainText("99.32");
    await expect(footer(page)).toContainText("1,349.42");
    await openGroupIfClosed(page, "paid");
    await expect(cell(page, "p3", "status")).toHaveText("paid");
    // It is listed under "paid": below that group row.
    const top = async (target: Locator) => (await target.boundingBox())!.y;
    expect(await top(row(page, "p3"))).toBeGreaterThan(await top(group(page, "paid")));
  });

  const dialog = (page: Page) => page.locator("[data-bmesh-confirm-dialog]");
  const answer = (page: Page, name: "Confirm" | "Cancel") =>
    dialog(page).getByRole("button", { name }).click();

  test("Cancel acts on nothing, a yes on exactly the selected rows", async ({ page }) => {
    await cell(page, "p1", "bmesh:selection").click();
    await cell(page, "p4", "bmesh:selection").click();
    await expect(page.locator(".bmesh-toolbar-selection")).toContainText("2 selected");

    await page.getByRole("button", { name: "Delete" }).click();
    await answer(page, "Cancel");
    await expect(dialog(page)).toHaveCount(0);
    for (const id of ["p1", "p2", "p3", "p4"]) await expect(row(page, id)).toHaveCount(1);
    await expect(footer(page)).toContainText("1,349.42");

    await page.getByRole("button", { name: "Delete" }).click();
    await answer(page, "Confirm");
    await expect(row(page, "p1")).toHaveCount(0);
    await expect(row(page, "p4")).toHaveCount(0);
    await expect(row(page, "p2")).toHaveCount(1);
    await expect(row(page, "p3")).toHaveCount(1);
    await expect(footer(page)).toContainText("99.25");
  });

  test("a ticked group deletes the rows of that group only", async ({ page }) => {
    await group(page, "paid").locator("[data-bmesh-group-checkbox]").click();
    await page.getByRole("button", { name: "Delete" }).click();
    await answer(page, "Confirm");
    await expect(row(page, "p2")).toHaveCount(0);
    await expect(row(page, "p4")).toHaveCount(0);
    await expect(footer(page)).toContainText("1,269.15");
  });

  test("the menu of a row asks too", async ({ page }) => {
    await cell(page, "p2", "payee").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await answer(page, "Cancel");
    await expect(row(page, "p2")).toHaveCount(1);
    await cell(page, "p2", "payee").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await answer(page, "Confirm");
    await expect(row(page, "p2")).toHaveCount(0);
  });
});

const openGroupIfClosed = async (page: Page, value: string) => {
  if ((await group(page, value).getAttribute("aria-expanded")) !== "true") {
    await openGroup(page, value);
  }
};
