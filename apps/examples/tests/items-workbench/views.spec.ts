/** Saved views, the view as text, and what the browser remembers (R-PRO-37, R-PRO-38) on the Items page. */
import { expect, test, type Page } from "@playwright/test";
import {
  asked,
  choose,
  dialog,
  forget,
  header,
  inDialog,
  open,
  openLayout,
  paneOf,
  rows,
  settle,
  sortBy,
  toast,
  toolbar,
} from "./page";

const views = (page: Page) => page.getByRole("button", { name: /^View:/ });
const share = (page: Page) => page.getByRole("button", { name: "Share view" });
const saveAs = async (page: Page, name: string): Promise<void> => {
  await views(page).click();
  await dialog(page).getByLabel("Save as new view").fill(name);
  await dialog(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
};
const use = async (page: Page, name: string): Promise<void> => {
  await views(page).click();
  await dialog(page).getByRole("button", { name, exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
};
const readText = async (page: Page): Promise<string> => {
  await share(page).click();
  const text = (await page.getByTestId("view-string").textContent())!;
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  return text;
};
const paste = async (page: Page, text: string): Promise<void> => {
  await share(page).click();
  await dialog(page).getByLabel("Open a view sent to you").fill(text);
  await dialog(page).getByRole("button", { name: "Apply" }).click();
};

test("T-PX-38 R-PRO-38: a view is saved, marked when it changes, applied, overwritten and deleted", async ({
  page,
}) => {
  await open(page);
  await expect(views(page)).toHaveText("View: Default view");
  await sortBy(page, "reference");
  await choose(page, "Side", "Hide column");
  await expect(views(page)).toHaveText("View: Default view *");
  await saveAs(page, "By reference");
  await expect(views(page)).toHaveText("View: By reference");

  await forget(page);
  await use(page, "Default view");
  await expect(views(page)).toHaveText("View: Default view");
  await expect(header(page, "side")).toBeVisible();
  await expect(header(page, "transactionDate")).toHaveAttribute("aria-sort", "descending");
  await settle(page);
  // Order, columns and sort in one step.
  expect(await asked(page)).toEqual(["standard/rows/query-changed"]);

  await forget(page);
  await use(page, "By reference");
  await expect(header(page, "side")).toHaveCount(0);
  await expect(header(page, "reference")).toHaveAttribute("aria-sort", "ascending");
  await expect(views(page), "just applied is not changed").toHaveText("View: By reference");
  await settle(page);
  expect((await asked(page)).filter((r) => r !== "standard/rows/query-changed")).toEqual([]);

  // Save over it, and what was saved is what comes back.
  await choose(page, "Notes", "Hide column");
  await expect(views(page)).toHaveText("View: By reference *");
  await views(page).click();
  await dialog(page).getByRole("button", { name: "Save view" }).click();
  await expect(views(page)).toHaveText("View: By reference");
  await use(page, "Default view");
  await expect(header(page, "notes")).toBeVisible();
  await use(page, "By reference");
  await expect(header(page, "notes")).toHaveCount(0);

  await views(page).click();
  await dialog(page).getByRole("button", { name: "Delete view By reference" }).click();
  await expect(dialog(page).getByRole("button", { name: "By reference", exact: true })).toHaveCount(
    0,
  );
});

test("T-PX-38 R-PRO-38: another layout changes nothing of the default view, but a saved view has its own", async ({
  page,
}) => {
  await open(page);
  await expect(views(page)).toHaveText("View: Default view");
  for (const layout of ["Split", "Stack"] as const) {
    await openLayout(page, layout);
    await settle(page);
    await expect(views(page)).toHaveText("View: Default view");
  }
  await sortBy(page, "reference", { pane: "ledger" });
  await expect(views(page)).toHaveText("View: Default view *");
  await saveAs(page, "Two lists");
  await expect(views(page)).toHaveText("View: Two lists");
  await page.getByRole("radio", { name: "Standard" }).check();
  await expect(views(page)).toHaveText("View: Two lists *");
});

test("T-PX-38 R-PRO-38: a change that is taken back is no change", async ({ page }) => {
  await open(page);
  await choose(page, "Notes", "Move right");
  await expect(views(page)).toHaveText("View: Default view *");
  await choose(page, "Notes", "Move left");
  await expect(views(page)).toHaveText("View: Default view");
  // What is searched, selected and opened is not part of a view.
  await toolbar(page).getByRole("searchbox").fill("osprey");
  await rows(page).first().locator('[data-bmesh-column-id="reference"]').click();
  await expect(views(page)).toHaveText("View: Default view");
});

test("T-PX-37 R-PRO-37: the page goes into a text and comes back from it", async ({ page }) => {
  await open(page);
  await openLayout(page, "Split");
  await page.getByRole("checkbox", { name: "Link tables" }).check();
  await sortBy(page, "status", { pane: "bank" });
  await choose(page, "Description", "Pin start", "bank");
  await inDialog(page, /^Status/, (d) => d.getByLabel("Exempted").check(), "ledger");
  await inDialog(page, "Customise", (d) => d.getByLabel("Compact").check(), "bank");
  const text = await readText(page);
  expect(text).toMatch(/^v1!split!1!compact\.0\.horizontal!t1;.*!t1;/);
  expect(text).toContain("s=status.a");
  expect(text).toContain("f=status:exempted");

  await use(page, "Default view");
  await expect(rows(page).first()).toBeVisible();
  await paste(page, text);
  await expect(toast(page)).toHaveText("View applied");
  await expect(page.getByRole("radio", { name: "Split" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Link tables" })).toBeChecked();
  await expect(header(page, "status", "bank")).toHaveAttribute("aria-sort", "ascending");
  await expect(header(page, "status", "ledger")).toHaveAttribute("aria-sort", "none");
  await expect(paneOf(page, "ledger").locator(".iw-chips")).toContainText("Status: Exempted");
  await expect.poll(async () => (await rows(page, "bank").first().boundingBox())!.height).toBe(28);
  expect(await readText(page)).toBe(text);
  await expect(views(page)).toHaveText("View: Shared view");
});

test("T-PX-37 R-PRO-37: a text with columns that are gone says so; another text is refused", async ({
  page,
}) => {
  await open(page);
  const text = await readText(page);
  // The view of somebody who had two more columns, and had hidden the reference.
  await paste(page, text.replace(/o=/, "o=owner,team,").replace("h=", "h=reference,"));
  await expect(toast(page)).toHaveText(
    "View applied. 2 columns in it no longer exist and were ignored.",
  );
  await expect(header(page, "reference"), "always shown").toBeVisible();

  await forget(page);
  for (const wrong of [
    "hello",
    "v1!standard",
    "v2!standard!0!standard.0.horizontal!t1;o=status",
    "v1!split!0!standard.0.horizontal!t1;o=status",
  ]) {
    await paste(page, wrong);
    await expect(dialog(page).getByRole("alert")).toHaveText("This is not a view of this page");
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
  }
  await settle(page);
  expect(await asked(page)).toEqual([]);
});

test("T-PX-37 R-PRO-37: a reload opens the page as it was, with one request for each list", async ({
  page,
}) => {
  await open(page);
  await openLayout(page, "Stack");
  await sortBy(page, "status", { pane: "ledger" });
  await inDialog(page, /^Status/, (d) => d.getByLabel("Excluded").check(), "bank");
  await inDialog(page, "Customise", (d) => d.getByLabel("Banded rows").check(), "bank");
  await saveAs(page, "Stacked");
  await toolbar(page, "bank").getByRole("searchbox").fill("osprey");
  // Written 300 ms after the last change.
  await settle(page);
  await page.reload();
  await expect(rows(page, "ledger").first()).toBeVisible();
  await settle(page);
  expect((await asked(page)).sort()).toEqual([
    "bank/rows/aux:totals",
    "bank/rows/initial",
    "ledger/rows/aux:totals",
    "ledger/rows/initial",
  ]);
  await expect(page.getByRole("radio", { name: "Stack" })).toBeChecked();
  await expect(header(page, "status", "ledger")).toHaveAttribute("aria-sort", "ascending");
  await expect(paneOf(page, "bank").locator(".iw-chips")).toContainText("Status: Excluded");
  await expect(paneOf(page, "bank").locator(".bmesh-root")).toHaveAttribute(
    "data-look-banded",
    "true",
  );
  await expect(views(page)).toHaveText("View: Stacked");
  // A search is of the moment.
  await expect(toolbar(page, "bank").getByRole("searchbox")).toHaveValue("");
});

test("T-PX-37 R-PRO-37: what the browser cannot remember or read does not stop the page", async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem("bmesh-items-workbench", "{not json");
    localStorage.setItem("bmesh-items-workbench-views", "[]");
    localStorage.setItem("bmesh-reference-look", '{"density":"tiny","lines":7}');
    Storage.prototype.setItem = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
  });
  await open(page);
  await expect(views(page)).toHaveText("View: Default view");
  await sortBy(page, "reference");
  await saveAs(page, "For now");
  await expect(views(page)).toHaveText("View: For now");
});
