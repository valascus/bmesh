import { expect, test } from "@playwright/test";

test("T-QS-01 T-QS-04 T-QS-10 search, a filter slot and a computed column, one request each", async ({
  page,
}) => {
  await page.goto("/?example=search");
  const status = page.getByLabel("Status", { exact: true });
  const cell = (rowId: string, columnId: string) =>
    page.locator(`[data-bmesh-row-id="${rowId}"] [data-bmesh-column-id="${columnId}"]`);
  const requestsNow = async (): Promise<number> =>
    Number(/(\d+) requests/.exec((await status.textContent()) ?? "")![1]);

  await expect(status).toContainText("200 rows");
  await expect(cell("1", "fee")).toHaveText("0.02");
  let requests = await requestsNow();

  // Typing: one request once it stops, over accounts and references.
  const search = page.getByRole("searchbox", { name: "Search" });
  // The keys come in one task of the page: on a busy computer keys sent from here can be more than
  // the 250 ms of the debounce apart, and that rightly is a search of its own.
  await search.evaluate((input: HTMLInputElement) => {
    const { set } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!;
    for (const text of ["a", "ac", "acm", "acme"]) {
      set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
  await expect(status).toHaveText(`70 rows, ${(requests += 1)} requests`);
  await expect(cell("1", "reference")).toHaveText("ACME-1");

  await page.getByRole("button", { name: "Open only" }).click();
  await expect(page.getByRole("button", { name: "Open only" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(status).toHaveText(new RegExp(`^4\\d rows, ${(requests += 1)} requests$`));

  // A new expression is one request; the header and the values follow.
  const fee = page.getByRole("combobox", { name: "Fee" });
  await fee.selectOption("2");
  await expect(cell("1", "fee")).toHaveText("0.04");
  await expect(page.getByRole("columnheader", { name: /Fee \(2%\)/ })).toBeVisible();
  requests += 1;
  expect(await requestsNow()).toBe(requests);

  // Hiding it asks for nothing, and Enter sends a search without the wait.
  await fee.selectOption("");
  await expect(page.getByRole("columnheader", { name: /Fee/ })).toHaveCount(0);
  await search.fill("bolt 1");
  await search.press("Enter");
  await expect(status).toContainText(`${(requests += 1)} requests`);
  await page.waitForTimeout(400);
  expect(await requestsNow()).toBe(requests);
});
