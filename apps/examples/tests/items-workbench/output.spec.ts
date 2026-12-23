/** The view as CSV on the clipboard (R-PRO-43) on the Items page. */
import { expect, test, type Page } from "@playwright/test";
import {
  asked,
  choose,
  forget,
  inDialog,
  items,
  open,
  openLayout,
  row,
  settle,
  sortBy,
  toast,
  toolbar,
  viewport,
  type TestItem,
} from "./page";

const STATUS: Record<string, string> = {
  outstanding: "Outstanding",
  case: "Outstanding, case",
  matched: "Matched",
  exempted: "Exempted",
  excluded: "Excluded",
};
const quoted = (text: string): string =>
  /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
const read = (page: Page): Promise<string> => page.evaluate(() => navigator.clipboard.readText());
const exportView = (page: Page, pane?: "bank" | "ledger") =>
  toolbar(page, pane).getByRole("button", { name: "Export view as CSV" }).click();

test.beforeEach(async ({ context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
});

test("T-PX-43 R-PRO-43: every matching item, the visible columns, and the values as they are", async ({
  page,
}) => {
  await open(page);
  await choose(page, "Amount", "Pin start");
  for (const column of ["Notes", "Side", "Description", "Account", "Item Type", "Case ID"]) {
    await inDialog(page, "Columns", (d) =>
      d.getByRole("checkbox", { name: column, exact: true }).uncheck(),
    );
  }
  await inDialog(page, /^Status/, (d) => d.getByLabel("Outstanding", { exact: true }).check());
  await sortBy(page, "reference");
  await settle(page);
  // A split item is open: its lines are not in the file.
  const wanted = (await items(page))
    .filter((i) => i.status === "outstanding")
    .sort((a, b) => a.reference.localeCompare(b.reference) || (a.id < b.id ? -1 : 1));
  await forget(page);
  await exportView(page);
  await expect(toast(page)).toHaveText(
    `Copied ${wanted.length.toLocaleString("en-GB")} rows as CSV`,
  );
  const [head, ...lines] = (await read(page)).replace(/\r\n$/, "").split("\r\n");
  expect(head).toBe("Amount,Status,Transaction Date,Reference,Currency");
  expect(lines).toEqual(
    wanted.map((i) =>
      [i.amount, STATUS[i.status]!, i.transactionDate, i.reference, i.currency]
        .map(quoted)
        .join(","),
    ),
  );
  // Read in blocks, for the file alone.
  const requests = await asked(page);
  expect(requests).toEqual(requests.map(() => "standard/rows/aux:export"));
  expect(requests.length).toBeLessThanOrEqual(Math.ceil(wanted.length / 1_000) + 1);
});

test("T-PX-43 R-PRO-43: in the order of the groups, without group rows, totals or lines", async ({
  page,
}) => {
  await open(page);
  const parent = (await items(page)).find((i) => i.childCount > 0 && i.side === "Bank")!;
  await openLayout(page, "Split");
  await toolbar(page, "bank").getByRole("searchbox").fill(parent.reference);
  await row(page, parent.id, "bank").locator("[data-bmesh-tree-toggle]").click();
  await expect(
    viewport(page, "bank").locator('[data-bmesh-row-id^="child:"]').first(),
  ).toBeVisible();
  await toolbar(page, "bank").getByRole("searchbox").fill("");
  await inDialog(
    page,
    /^Group/,
    (d) => d.getByRole("button", { name: "Group by Currency" }).click(),
    "bank",
  );
  await expect(viewport(page, "bank").locator(".bmesh-group-row")).toHaveCount(4);
  await exportView(page, "bank");
  const bank = (await items(page)).filter((i) => i.side === "Bank");
  await expect(toast(page)).toHaveText(`Copied ${bank.length.toLocaleString("en-GB")} rows as CSV`);
  const lines = (await read(page)).trimEnd().split("\r\n");
  expect(lines).toHaveLength(bank.length + 1);
  const at = lines[0]!.split(",").indexOf("Currency");
  const currencies = lines.slice(1).map((l) => l.match(/,(GBP|EUR|USD|JPY),/)![1]!);
  expect(at).toBeGreaterThan(0);
  expect(currencies).toEqual([...currencies].sort());
  expect(lines.join("\n")).not.toMatch(/Total|Line 1 of/);
});

test("T-PX-43 R-PRO-43: says so when the browser keeps the clipboard shut", async ({ page }) => {
  await page.addInitScript(() => {
    navigator.clipboard.writeText = () => Promise.reject(new DOMException("", "NotAllowedError"));
  });
  await open(page);
  await exportView(page);
  await expect(toast(page)).toHaveText("Copy was blocked by the browser");
});

export type { TestItem };
