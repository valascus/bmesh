import { expect, test } from "@playwright/test";

test("T-VS-01 T-VS-06 T-VS-17 T-VS-14 save, change, dirty, apply, and reload the page", async ({
  page,
}) => {
  // Every order of the header that was ever in the document.
  await page.addInitScript(() => {
    const seen: string[] = [];
    Object.assign(globalThis, { headerOrders: seen });
    new MutationObserver(() => {
      const ids = [...document.querySelectorAll('[role="columnheader"]')].map((header) =>
        header.getAttribute("data-bmesh-column-id"),
      );
      const order = ids.join();
      if (ids.length > 0 && seen.at(-1) !== order) seen.push(order);
    }).observe(document, { childList: true, subtree: true, attributes: true });
  });
  await page.goto("/?example=saved-views");
  const status = page.getByLabel("Status", { exact: true });
  const state = page.getByLabel("State of the view");
  const views = page.getByRole("combobox", { name: "View" });
  const headers = page.getByRole("columnheader");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await expect(status).toHaveText("300 rows, 1 requests");
  await expect(state).toHaveText("Unchanged");

  // Change, and save under a name.
  await button("Open only").click();
  await expect(status).toHaveText("225 rows, 2 requests");
  await button("Hide due").click();
  await expect(state).toHaveText("Changed");
  await page.getByLabel("Name of the new view").fill("Open ones");
  await button("Save as").click();
  await expect(state).toHaveText("Unchanged");
  await expect(views).toHaveValue("Open ones");

  // The default and back: one request each, all facets at once.
  await views.selectOption("");
  await expect(status).toHaveText("300 rows, 3 requests");
  await expect(headers).toHaveCount(4);
  await expect(state).toHaveText("Unchanged");
  await views.selectOption("Open ones");
  await expect(status).toHaveText("225 rows, 4 requests");
  await expect(headers).toHaveCount(3);
  await expect(state).toHaveText("Unchanged");

  // A view of before a column was removed: the user is told that it shows more rows.
  await views.selectOption("Last year");
  await expect(page.getByRole("status").filter({ hasText: "without" })).toContainText(
    "without owner, which no longer exists: you see more rows than it had",
  );
  await expect(headers.first()).toHaveAttribute("data-bmesh-column-id", "due");
  await expect(state).toHaveText("Unchanged");
  await expect(status).toHaveText("300 rows, 5 requests");

  // Change it and close the page at once: the reload opens what was on screen, with its marker, and
  // neither the default view nor its request comes first.
  await button("Hide due").click();
  await expect(state).toHaveText("Changed");
  await page.reload();
  await expect(status).toHaveText("300 rows, 1 requests");
  await expect(views).toHaveValue("Last year");
  await expect(state).toHaveText("Changed");
  await expect(headers).toHaveCount(3);
  expect(
    await page.evaluate(() => (globalThis as unknown as { headerOrders: string[] }).headerOrders),
  ).toEqual(["supplier,status,amount"]);
  await button("Undo changes").click();
  await expect(state).toHaveText("Unchanged");
  await expect(headers.first()).toHaveAttribute("data-bmesh-column-id", "due");
});
