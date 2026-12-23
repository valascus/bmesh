/** Typed columns, truncation, derived cells and copying (R-PRO-01 to R-PRO-04) on the Items page. */
import { expect, test } from "@playwright/test";
import {
  asked,
  cell,
  forget,
  header,
  items,
  open,
  rows,
  settle,
  sortBy,
  texts,
  toast,
  toolbar,
  viewport,
} from "./page";

test("T-PX-01 R-PRO-01: amounts, dates and statuses are shown and sorted by their type", async ({
  page,
}) => {
  await open(page);
  const all = await items(page);
  const first = (await rows(page).first().getAttribute("data-bmesh-row-id"))!;
  const item = all.find(({ id }) => id === first)!;
  await expect(cell(page, first, "transactionDate")).toHaveText(
    item.transactionDate.split("-").reverse().join("/"),
  );
  await expect(cell(page, first, "amount")).toHaveCSS("text-align", "end");
  await expect(cell(page, first, "amount")).toHaveCSS("font-variant-numeric", "tabular-nums");

  // The smallest amount is below zero, with a real minus; yen has no decimals and is the largest.
  await sortBy(page, "amount");
  const byAmount = [...all].sort((a, b) => Number(a.amount) - Number(b.amount));
  await expect.poll(async () => (await texts(page, "amount"))[0]).toMatch(/^−[\d,]+$/);
  expect((await texts(page, "amount"))[0]!.replace(/,/g, "").replace("−", "-")).toBe(
    byAmount[0]!.amount,
  );
  await sortBy(page, "amount");
  await expect
    .poll(async () => (await texts(page, "amount"))[0]!.replace(/,/g, ""))
    .toBe(byAmount.at(-1)!.amount);

  // By the words on the screen: "Excluded" comes first, and not "case", its key.
  await sortBy(page, "status");
  await expect.poll(async () => (await texts(page, "status"))[0]).toBe("Excluded");
  await sortBy(page, "status");
  await expect.poll(async () => (await texts(page, "status"))[0]).toBe("Outstanding, case");
});

test("T-PX-01 R-PRO-01: a missing value is a dash", async ({ page }) => {
  await open(page);
  const none = (await items(page)).find((i) => i.caseId === null)!;
  await toolbar(page).getByRole("searchbox").fill(none.reference);
  await expect(cell(page, none.id, "caseId")).toBeAttached();
  await viewport(page).evaluate((el) => el.scrollTo(2_000, 0));
  await expect(cell(page, none.id, "caseId")).toHaveText("–");
});

test("T-PX-02 R-PRO-02: a cut description shows in full after a rest; Escape closes it", async ({
  page,
}) => {
  await open(page);
  const long = (
    await rows(page).evaluateAll((all) =>
      all
        .filter((r) => {
          const c = r.querySelector<HTMLElement>('[data-bmesh-column-id="description"]');
          return c !== null && c.scrollWidth > c.clientWidth;
        })
        .map((r) => r.getAttribute("data-bmesh-row-id")),
    )
  )[0]!;
  const tooltip = page.locator(".bmesh-truncation-tooltip");
  await cell(page, long, "description").hover();
  await expect(tooltip).toHaveText((await cell(page, long, "description").textContent())!);
  await expect(tooltip).toHaveAttribute("aria-hidden", "true");
  await page.keyboard.press("Escape");
  await expect(tooltip).toHaveCount(0);
});

test("T-PX-02 R-PRO-02: an amount stays whole, however narrow its column gets", async ({
  page,
}) => {
  await open(page);
  const box = (await header(page, "amount").boundingBox())!;
  await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 5, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect
    .poll(async () => (await header(page, "amount").boundingBox())!.width)
    .toBeLessThan(140);
  const cut = await rows(page).evaluateAll(
    (all) =>
      all.filter((r) => {
        const c = r.querySelector<HTMLElement>('[data-bmesh-column-id="amount"]')!;
        return c.scrollWidth > c.clientWidth;
      }).length,
  );
  expect(cut).toBe(0);
});

test("T-PX-03 R-PRO-03: a custom column sorts by its number and is searched by its text", async ({
  page,
}) => {
  await open(page);
  await sortBy(page, "notes");
  await expect.poll(async () => (await texts(page, "notes"))[0]).toBe("–");
  await sortBy(page, "notes");
  await expect.poll(async () => (await texts(page, "notes"))[0]).toBe("3 notes");

  // The text of a note is not on the screen, and is found.
  const wanted = (await items(page)).filter((i) => i.noteText.includes("account closed"));
  await toolbar(page).getByRole("searchbox").fill("Account Closed");
  await expect(viewport(page).locator("..")).toContainText(
    `Total, ${wanted.length.toLocaleString("en-GB")} items`,
  );
});

test("T-PX-04 R-PRO-04: a range of cells is copied as the values are, in Firefox too", async ({
  page,
  context,
  browserName,
}) => {
  if (browserName === "chromium") {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  }
  await open(page);
  const all = new Map((await items(page)).map((item) => [item.id, item]));
  const ids = (await rows(page).evaluateAll((found) =>
    found.slice(0, 3).map((r) => r.getAttribute("data-bmesh-row-id")!),
  )) as string[];
  await forget(page);
  await cell(page, ids[0]!, "transactionDate").hover();
  await page.mouse.down();
  await cell(page, ids[1]!, "reference").hover();
  await cell(page, ids[2]!, "amount").hover();
  await page.mouse.up();
  await page.keyboard.press("ControlOrMeta+c");
  await expect(toast(page)).toHaveText("Copied 12 cells");

  const search = toolbar(page).getByRole("searchbox");
  await page.evaluate(() => {
    const area = document.createElement("textarea");
    area.id = "paste";
    document.querySelector(".iw-demo")!.append(area);
  });
  await page.locator("#paste").focus();
  await page.keyboard.press("ControlOrMeta+v");
  await expect(page.locator("#paste")).toHaveValue(
    ids
      .map((id) => all.get(id)!)
      .map((i) => [i.transactionDate, i.description, i.reference, i.amount].join("\t"))
      .join("\n"),
  );
  await expect(search).toHaveValue("");
  await settle(page);
  expect(await asked(page), "what is on the screen is copied without a request").toEqual([]);
});

test("T-PX-04 R-PRO-04: Shift and the arrows make a range; Escape and a new sort clear it", async ({
  page,
}) => {
  await open(page);
  const [a, b] = (await rows(page).evaluateAll((found) =>
    found.slice(0, 2).map((r) => r.getAttribute("data-bmesh-row-id")!),
  )) as [string, string];
  const inRange = viewport(page).locator(".bmesh-cell-range-selected");
  await cell(page, a, "description").click();
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(inRange).toHaveCount(4);
  await expect(cell(page, b, "reference")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  await expect(cell(page, b, "description")).not.toHaveAttribute("aria-selected", "true");

  await cell(page, a, "description").click();
  await page.keyboard.press("Shift+ArrowDown");
  await expect(inRange).toHaveCount(2);
  await sortBy(page, "account");
  await expect.poll(() => inRange.count()).toBeLessThan(2);
});

test("T-PX-04 R-PRO-04: a range dragged over the edge goes on over the rows behind it, in Firefox too", async ({
  page,
  context,
  browserName,
}) => {
  if (browserName === "chromium") {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  }
  await open(page);
  await forget(page);
  const list = viewport(page);
  const box = (await list.boundingBox())!;
  const start = (await rows(page)
    .nth(2)
    .locator('[data-bmesh-column-id="reference"]')
    .boundingBox())!;
  const x = start.x + 20;
  await page.mouse.move(x, start.y + 10);
  await page.mouse.down();
  await page.mouse.move(x, box.y + box.height / 2, { steps: 4 });
  // Rests below the last row: the list scrolls under it.
  await page.mouse.move(x, box.y + box.height - 6, { steps: 4 });
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(36 * 25);
  await page.mouse.move(x, box.y + box.height / 2);
  await page.mouse.up();
  const top = await list.evaluate((el) => el.scrollTop);
  await settle(page);
  expect(await list.evaluate((el) => el.scrollTop), "it stops with the drag").toBe(top);
  expect((await asked(page)).filter((r) => r.includes("/rows/"))).toEqual(
    (await asked(page)).filter((r) => r === "standard/rows/window"),
  );
  await page.keyboard.press("ControlOrMeta+c");
  await expect(toast(page)).toHaveText(/^Copied \d+ cells$/);
  const copied = Number((await toast(page).innerText()).replace(/\D/g, ""));
  expect(copied).toBeGreaterThan(25);
});
