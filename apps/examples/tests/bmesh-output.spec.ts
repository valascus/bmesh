import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";

const open = async (page: Page) => {
  await page.goto("/?example=output");
  await expect(page.locator('[data-bmesh-row-id="PAY-00001"]')).toBeVisible();
};
const cell = (page: Page, row: number, column: string) =>
  page.locator(
    `[data-bmesh-row-id="PAY-${String(row).padStart(5, "0")}"] [data-bmesh-column-id="${column}"]`,
  );
const said = (page: Page) => page.getByTestId("said");

test.describe("copying", () => {
  test.beforeEach(async ({ page, context, browserName }) => {
    if (browserName === "chromium") {
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    }
    await open(page);
  });

  test("T-EX-01 a range is pasted into a text field with its real values", async ({ page }) => {
    await cell(page, 1, "payee").hover();
    await page.mouse.down();
    await cell(page, 2, "currency").hover();
    await cell(page, 3, "status").hover();
    await page.mouse.up();
    await page.keyboard.press("ControlOrMeta+c");
    await expect(said(page)).toHaveText("Copied 12 cells");
    await page.getByLabel("Paste here").focus();
    await page.keyboard.press("ControlOrMeta+v");
    await expect(page.getByLabel("Paste here")).toHaveValue(
      [
        "Acme Ltd\t-1000.00\tGBP\tTo do",
        "'=SUM(A1:A9)\t1001.07\tEUR\tMatched",
        'The "Old" Mill\t1002.14\tUSD\tMatched',
      ].join("\n"),
    );
  });

  test("T-EX-07 a range over rows that were never on screen", async ({ page }) => {
    await cell(page, 2, "amount").click();
    // Straight to a place 3,000 rows below: what is in between has not been loaded.
    await page.evaluate(() => {
      const height = document.querySelector<HTMLElement>("[data-bmesh-row-id]")!.offsetHeight;
      document.querySelector(".bmesh-viewport")!.scrollTop = height * 3_000;
    });
    await cell(page, 3_004, "amount").click();
    await page.keyboard.press("Shift+ArrowDown");
    await page.evaluate(() => {
      type Range = { anchor: object; focus: object };
      const { gridApi: api } = window as never as {
        gridApi: { setCellRanges(r: Range[]): void; getSnapshot(): { cellRanges: Range[] } };
      };
      const { focus } = api.getSnapshot().cellRanges[0]!;
      api.setCellRanges([{ anchor: { rowId: "PAY-00002", columnId: "amount" }, focus }]);
    });
    await page.keyboard.press("ControlOrMeta+c");
    await expect(said(page)).toHaveText("Copied 3,004 cells", { timeout: 15_000 });
    await page.getByLabel("Paste here").focus();
    await page.keyboard.press("ControlOrMeta+v");
    const lines = (await page.getByLabel("Paste here").inputValue()).split("\n");
    expect(lines).toEqual(
      Array.from({ length: 3_004 }, (_, i) => {
        const n = i + 1;
        const cents = String((n * 7) % 100).padStart(2, "0");
        return `${n % 3 === 0 ? "-" : ""}${1_000 + n}.${cents}`;
      }),
    );
  });

  test("T-EX-17 what is pasted says that it is the copy of a grid, until something else is copied", async ({
    page,
  }) => {
    const paste = async () => {
      const seen = page.evaluate(
        () =>
          new Promise<[string, string]>((resolve) =>
            document.addEventListener(
              "paste",
              ({ clipboardData: data }) =>
                resolve([data!.getData("text/plain"), data!.getData("application/x-bmesh-cells")]),
              { once: true },
            ),
          ),
      );
      await page.getByLabel("Paste here").focus();
      await page.keyboard.press("ControlOrMeta+v");
      return seen;
    };
    await cell(page, 2, "amount").click();
    await page.keyboard.press("ControlOrMeta+c");
    await expect(said(page)).toHaveText("Copied 1 cells");
    expect(await paste()).toEqual(["1001.07", "1"]);
    // The same characters from somewhere else.
    await page.evaluate(() => navigator.clipboard.writeText("1001.07"));
    expect(await paste()).toEqual(["1001.07", ""]);
  });

  test("T-EX-07 more than 5,000 rows are refused with words", async ({ page }) => {
    await cell(page, 2, "amount").click();
    await page.keyboard.press("Control+Shift+End");
    await expect(page.locator('[data-bmesh-row-id="PAY-12000"]')).toBeVisible();
    await page.keyboard.press("ControlOrMeta+c");
    await expect(said(page)).toHaveText("Copy up to 5,000 rows at a time");
  });

  test("T-EX-05 text that is selected on the page is what Ctrl+C copies", async ({ page }) => {
    await cell(page, 1, "id").click();
    await page.evaluate(() => {
      const label = document.querySelector("label:has(textarea)")!.firstChild!;
      getSelection()!.setBaseAndExtent(label, 0, label, label.textContent!.length);
    });
    await page.keyboard.press("ControlOrMeta+c");
    await page.getByLabel("Paste here").focus();
    await page.keyboard.press("ControlOrMeta+v");
    await expect(page.getByLabel("Paste here")).toHaveValue("Paste here");
    await expect(said(page)).toHaveText("Nothing yet");
    // A click on a cell is about the cell again.
    await page.getByLabel("Paste here").fill("");
    await cell(page, 2, "id").click();
    await page.keyboard.press("ControlOrMeta+c");
    await expect(said(page)).toHaveText("Copied 1 cells");
  });
});

test("T-EX-05 says when the browser refuses the clipboard", async ({ page }) => {
  await page.addInitScript(() => {
    navigator.clipboard.writeText = () => Promise.reject(new DOMException("", "NotAllowedError"));
    document.execCommand = () => false;
  });
  await open(page);
  await cell(page, 1, "id").click();
  await page.keyboard.press("ControlOrMeta+c");
  await expect(said(page)).toHaveText("Copy was blocked by the browser");
  await expect(page.locator(".bmesh-status")).toHaveText("Copy was blocked by the browser");
});

test("T-EX-10 exports every row with progress, and stops when told to", async ({ page }) => {
  await open(page);
  const bar = page.getByLabel("Export", { exact: true });
  await page.getByRole("button", { name: "Export all" }).click();
  await expect.poll(() => bar.evaluate((e: HTMLProgressElement) => e.value)).toBeGreaterThan(400);
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(said(page)).toHaveText("No file: The export was aborted.");

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export all" }).click();
  const text = await readFile(await (await download).path(), "utf8");
  await expect(said(page)).toHaveText("Exported 12,000 rows");
  const lines = text.split("\r\n");
  expect(lines).toHaveLength(12_001);
  expect(lines.slice(0, 4)).toEqual([
    "\uFEFFReference,Payee,Amount,Currency,Status,Booked",
    "PAY-00001,Acme Ltd,-1000.00,GBP,To do,2026-01-01",
    "PAY-00002,'=SUM(A1:A9),1001.07,EUR,Matched,2026-02-02",
    'PAY-00003,"The ""Old"" Mill",1002.14,USD,Matched,2026-03-03',
  ]);
  expect(lines.at(-1)).toMatch(/^PAY-12000,/);
});

test("T-EX-07 exports what is selected", async ({ page }) => {
  await open(page);
  await cell(page, 2, "id").click();
  await cell(page, 5, "id").click({ modifiers: ["ControlOrMeta"] });
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export selected" }).click();
  const text = await readFile(await (await download).path(), "utf8");
  expect(text.split("\r\n").map((line) => line.split(",")[0])).toEqual([
    "\uFEFFReference",
    "PAY-00002",
    "PAY-00005",
  ]);
  await expect(said(page)).toHaveText("Exported 2 rows");
});
