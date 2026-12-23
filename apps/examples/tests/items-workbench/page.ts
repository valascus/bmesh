/** What the specs of the Items reference page share: opening it, its parts, and what the server was asked. */
import { expect, type Locator, type Page } from "@playwright/test";

export type PaneKind = "standard" | "bank" | "ledger";
export interface TestItem {
  readonly id: string;
  readonly side: "Bank" | "Ledger";
  readonly status: string;
  readonly noteText: string;
  readonly transactionDate: string;
  readonly description: string;
  readonly reference: string;
  readonly amount: string;
  readonly currency: string;
  readonly account: string;
  readonly caseId: string | null;
  readonly matchingRule: string | null;
  readonly childCount: number;
  readonly counterparty?: string;
}
interface Harness {
  itemsWorkbench: {
    server: {
      log: { pane: string; call: string; reason: string }[];
      getItems(): readonly TestItem[];
    };
    apis: Record<PaneKind, { getSnapshot(): { rowIdByIndex: string[]; totalCount?: number } }>;
  };
}

const NAMES = { standard: "Items", bank: "Bank items", ledger: "Ledger items" } as const;

/** Opens the page and waits for the rows of its lists. `query` is added to the address. */
export const open = async (
  page: Page,
  { query = "", latency = 30, panes = ["standard"] as readonly PaneKind[] } = {},
): Promise<void> => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/?example=items-workbench&latency=${latency}${query}`);
  for (const pane of panes) await expect(rows(page, pane).first()).toBeVisible();
};
export const openLayout = async (page: Page, layout: "Split" | "Stack"): Promise<void> => {
  await page.getByRole("radio", { name: layout }).check();
  for (const pane of ["bank", "ledger"] as const) {
    await expect(rows(page, pane).first()).toBeVisible();
  }
};

/** Finds by the region, also while a dialog hides the page from the accessibility tree. */
export const paneOf = (page: Page, pane: PaneKind = "standard"): Locator =>
  page.locator(`section[aria-label="${NAMES[pane]}"]`);
export const toolbar = (page: Page, pane: PaneKind = "standard"): Locator =>
  paneOf(page, pane).locator(".iw-toolbar");
export const viewport = (page: Page, pane: PaneKind = "standard"): Locator =>
  paneOf(page, pane).locator(".bmesh-viewport");
export const rows = (page: Page, pane: PaneKind = "standard"): Locator =>
  viewport(page, pane).locator('[data-bmesh-row-id]:has([role="gridcell"])');
export const row = (page: Page, id: string, pane: PaneKind = "standard"): Locator =>
  viewport(page, pane).locator(`[data-bmesh-row-id="${id}"]`);
export const cell = (
  page: Page,
  id: string,
  column: string,
  pane: PaneKind = "standard",
): Locator => row(page, id, pane).locator(`[role="gridcell"][data-bmesh-column-id="${column}"]`);
export const header = (page: Page, column: string, pane: PaneKind = "standard"): Locator =>
  paneOf(page, pane).locator(`[role="columnheader"][data-bmesh-column-id="${column}"]`);
/** A click on the words of a header; `shift` adds the column to the sort. */
export const sortBy = (
  page: Page,
  column: string,
  { pane = "standard" as PaneKind, shift = false } = {},
): Promise<void> =>
  header(page, column, pane)
    .locator(".bmesh-header-cell-label")
    .click({ position: { x: 4, y: 6 }, modifiers: shift ? ["Shift"] : [] });
export const SELECTION = "bmesh:selection";
export const footer = (page: Page, pane: PaneKind = "standard"): Locator =>
  paneOf(page, pane).locator(".bmesh-footer, [data-bmesh-part='footer']").first();
export const bulkBar = (page: Page): Locator => page.locator(".iw-bulk");
export const toast = (page: Page): Locator => page.locator(".iw-toast");
export const panel = (page: Page): Locator => page.locator("aside.iw-panel");
export const dialog = (page: Page): Locator => page.locator("[data-bmesh-toolbar-popover]");

/** The text of a column in the rows that are drawn, from the top. */
export const texts = (page: Page, column: string, pane: PaneKind = "standard"): Promise<string[]> =>
  viewport(page, pane)
    // Not the cells that the grid measures its font with.
    .locator(`[data-bmesh-row-id] [role="gridcell"][data-bmesh-column-id="${column}"]`)
    .evaluateAll((cells) =>
      cells
        .map((c) => ({ top: c.getBoundingClientRect().top, text: c.textContent ?? "" }))
        .sort((a, b) => a.top - b.top)
        .map(({ text }) => text),
    );
/** The headers from the start to the end, as they stand on the screen. */
export const headers = (page: Page, pane: PaneKind = "standard"): Promise<string[]> =>
  paneOf(page, pane)
    .locator('[role="columnheader"]')
    .evaluateAll((cells) =>
      cells
        .map((c) => ({
          left: c.getBoundingClientRect().left,
          id: c.getAttribute("data-bmesh-column-id") ?? "",
        }))
        .sort((a, b) => a.left - b.left)
        .map(({ id }) => id),
    );

/** The items as the server has them. */
export const items = (page: Page): Promise<readonly TestItem[]> =>
  page.evaluate(() => (window as unknown as Harness).itemsWorkbench.server.getItems());

/** Forgets the requests so far. */
export const forget = (page: Page): Promise<void> =>
  page.evaluate(() => {
    (window as unknown as Harness).itemsWorkbench.server.log.length = 0;
  });
/** The requests since then, as `pane/call/reason`. */
export const asked = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    (window as unknown as Harness).itemsWorkbench.server.log.map(
      ({ pane, call, reason }) => `${pane}/${call}/${reason}`,
    ),
  );
/** Long enough for a debounce (250 ms) and an answer (30 ms): what was not asked by now is not asked. */
export const settle = (page: Page): Promise<void> => page.waitForTimeout(450);

export const sum = (values: readonly string[]): string => {
  // Money is added in minor units, as text: never as a float.
  const scale = Math.max(...values.map((v) => v.split(".")[1]?.length ?? 0), 0);
  const total = values.reduce((acc, v) => {
    const [whole = "0", part = ""] = v.replace("-", "").split(".");
    const minor = BigInt(whole + part.padEnd(scale, "0"));
    return v.startsWith("-") ? acc - minor : acc + minor;
  }, 0n);
  const digits = String(total < 0n ? -total : total).padStart(scale + 1, "0");
  const whole = digits.slice(0, digits.length - scale).replace(/\B(?=(\d{3})+$)/g, ",");
  return `${total < 0n ? "−" : ""}${whole}${scale ? `.${digits.slice(-scale)}` : ""}`;
};

/** Opens the menu of a column and chooses an item of it. */
export const choose = async (
  page: Page,
  column: string,
  item: string,
  pane: PaneKind = "standard",
): Promise<void> => {
  await paneOf(page, pane)
    .getByRole("button", { name: `Column menu: ${column}`, exact: true })
    .click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
};
/** Sets something in the dialog of a toolbar button, and closes it. */
export const inDialog = async (
  page: Page,
  button: string | RegExp,
  act: (dialog: Locator) => Promise<void>,
  pane: PaneKind = "standard",
): Promise<void> => {
  await toolbar(page, pane).getByRole("button", { name: button }).click();
  await act(dialog(page));
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
};
/** The first row that is fully or partly in view. */
export const firstVisible = (
  page: Page,
  pane: PaneKind = "standard",
): Promise<string | undefined> =>
  viewport(page, pane).evaluate((el) => {
    const { top } = el.getBoundingClientRect();
    return [...el.querySelectorAll<HTMLElement>("[data-bmesh-row-id]")]
      .map((r) => ({ id: r.dataset.bmeshRowId, box: r.getBoundingClientRect() }))
      .filter((r) => r.box.bottom > top + 1)
      .sort((a, b) => a.box.top - b.box.top)[0]?.id;
  });
