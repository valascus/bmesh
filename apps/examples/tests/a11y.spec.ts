// P2 accessibility acceptance specs (master plan §11 P2, R-NFR-02, INV-18, D-35). The axe runs on
// the example pages live in bmesh-a11y.spec.ts and bmesh-multi-grid.spec.ts; the exemption of the
// Body scroller from `scrollable-region-focusable` is documented in ADR-0027 (axe-exemption.ts).
import AxeBuilder from "@axe-core/playwright";
import { exemptBodyScroller } from "./axe-exemption";
import { expect, test, type Page } from "@playwright/test";

const TOTAL_ROWS = 100_000;

interface GridWindow {
  gridApi: {
    focusCell(rowId: string, columnId?: string): { ok: boolean };
    setSelection(selection: unknown): { ok: boolean };
    setSort(sort: unknown): { ok: boolean };
    setColumnWidth(columnId: string, width: number): { ok: boolean };
    getSnapshot(): {
      columnLayout: {
        visibleStart: unknown[];
        visibleMain: unknown[];
        visibleEnd: unknown[];
      };
    };
  };
  interactionHost: { setOpenRow(rowId: string | undefined, source?: string): void };
}

const open = async (page: Page, example: string, row = "0"): Promise<void> => {
  await page.goto(`/?example=${example}`);
  await page.waitForFunction(() => "gridApi" in window, undefined, { timeout: 10_000 });
  await expect(page.locator(`[data-bmesh-row-id="${row}"]`)).toBeVisible();
};

const grid = (page: Page) => page.locator('[data-bmesh-part="grid"]');

const axe = async (page: Page): Promise<void> => {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(exemptBodyScroller(results.violations)).toEqual([]);
};

test.describe("P2 accessibility (R-NFR-02)", () => {
  test("T-A11Y-01 grid/treegrid roles and absolute aria-rowindex", async ({ page }) => {
    // A flat grid is a `grid`; with detail rows it is a `treegrid`; never both, and only one element.
    await open(page, "interactions");
    await expect(page.locator('[role="grid"], [role="treegrid"]')).toHaveCount(1);
    await expect(grid(page)).toHaveAttribute("role", "grid");

    // INV-18: the header owns row 1; data rows are `index + 2`, absolute, wherever they scroll to.
    await expect(page.locator(".bmesh-header")).toHaveAttribute("aria-rowindex", "1");
    await expect(page.locator('[data-bmesh-row-id="0"]')).toHaveAttribute("aria-rowindex", "2");
    await expect(page.locator('[data-bmesh-row-id="7"]')).toHaveAttribute("aria-rowindex", "9");
    await page.locator(".bmesh-viewport").evaluate((viewport) => {
      viewport.scrollTop = 50_000 * 32;
      viewport.dispatchEvent(new Event("scroll"));
    });
    await expect(page.locator('[data-bmesh-row-id="50000"]')).toHaveAttribute(
      "aria-rowindex",
      "50002",
    );
    await expect(page.locator('[data-bmesh-row-id="50003"]')).toHaveAttribute(
      "aria-rowindex",
      "50005",
    );
    // Every mounted body row carries an index and no two rows share one.
    const indices = await page
      .locator(".bmesh-viewport [role='row'][data-bmesh-row-id]")
      .evaluateAll((rows) => rows.map((row) => row.getAttribute("aria-rowindex")));
    expect(indices.every((index) => index !== null && Number(index) >= 2)).toBe(true);
    expect(new Set(indices).size).toBe(indices.length);

    // Detail rows make it a treegrid, with levels on the rows.
    await open(page, "detail");
    await expect(page.locator('[role="grid"], [role="treegrid"]')).toHaveCount(1);
    await expect(grid(page)).toHaveAttribute("role", "treegrid");
  });

  test("T-A11Y-02 aria-rowcount, aria-colcount, aria-multiselectable", async ({ page }) => {
    await open(page, "interactions");
    const columns = await page.evaluate(() => {
      const { columnLayout } = (window as unknown as GridWindow).gridApi.getSnapshot();
      return (
        columnLayout.visibleStart.length +
        columnLayout.visibleMain.length +
        columnLayout.visibleEnd.length
      );
    });
    // header + every data row (INV-18); the count is known, so never -1.
    await expect(grid(page)).toHaveAttribute("aria-rowcount", String(TOTAL_ROWS + 1));
    await expect(grid(page)).toHaveAttribute("aria-colcount", String(columns));
    await expect(grid(page)).toHaveAttribute("aria-multiselectable", "true");
    // Cell indices stay within the column count, in every pane.
    const colIndices = await page
      .locator(".bmesh-viewport [role='gridcell']")
      .evaluateAll((cells) => cells.map((cell) => Number(cell.getAttribute("aria-colindex"))));
    expect(colIndices.length).toBeGreaterThan(0);
    for (const index of colIndices) {
      expect(index).toBeGreaterThanOrEqual(1);
      expect(index).toBeLessThanOrEqual(columns);
    }
  });

  test("T-A11Y-03 one announcer shared by both panes and the app", async ({ page }) => {
    await page.goto("/?example=multi-grid");
    await page.waitForFunction(() => "bankApi" in window && "ledgerApi" in window, undefined, {
      timeout: 10_000,
    });
    await expect(page.locator('[data-bmesh-part="grid"]')).toHaveCount(2);
    // Every grid has its own live region element, but only one speaks (D-35, E-134).
    await expect(page.locator(".bmesh-status")).toHaveCount(2);
    await expect(page.locator('[data-bmesh-row-id="B0"]')).toBeVisible();
    await expect(page.locator('[data-bmesh-row-id="G0"]')).toBeVisible();
    // Let the "rows loaded" announcement of the first load clear so the burst below is the only text.
    await expect
      .poll(
        () =>
          page.evaluate(
            () =>
              Array.from(document.querySelectorAll(".bmesh-status")).filter(
                (region) => (region.textContent ?? "") !== "",
              ).length,
          ),
        { timeout: 8_000 },
      )
      .toBe(0);
    await page.evaluate(() => {
      const w = window as unknown as {
        bankApi: GridWindow["gridApi"];
        ledgerApi: GridWindow["gridApi"];
      };
      // Both panes announce the same sort in one burst.
      w.bankApi.setSort([{ field: "amount", direction: "desc" }]);
      w.ledgerApi.setSort([{ field: "amount", direction: "desc" }]);
    });
    // The words arrive once, in a single region; the other stays empty at every sample.
    const sampled = await page.evaluate(
      () =>
        new Promise<string[][]>((resolve) => {
          const samples: string[][] = [];
          const sample = () =>
            samples.push(
              Array.from(document.querySelectorAll(".bmesh-status")).map(
                (region) => region.textContent ?? "",
              ),
            );
          let ticks = 0;
          const timer = setInterval(() => {
            sample();
            ticks += 1;
            if (ticks >= 30) {
              clearInterval(timer);
              resolve(samples);
            }
          }, 25);
        }),
    );
    const spoken = sampled.filter((regions) => regions.some((text) => text !== ""));
    expect(spoken.length).toBeGreaterThan(0);
    for (const regions of spoken) {
      expect(regions.filter((text) => text !== "")).toHaveLength(1);
    }
    const lines = new Set(spoken.map((regions) => regions.find((text) => text !== "")));
    expect([...lines], "announcement texts").toHaveLength(1); // one announcement, not one per pane
    // Both panes are still plain grids to axe.
    await axe(page);
  });

  test("T-A11Y-04 aria-selected and aria-current on the open row, aria-sort on the header", async ({
    page,
  }) => {
    await open(page, "interactions");
    // Selected rows: aria-selected on the row, never aria-current.
    await page.locator('[data-bmesh-row-id="3"] [role="gridcell"]').first().click();
    await expect(page.locator('[data-bmesh-row-id="3"]')).toHaveAttribute("aria-selected", "true");
    await expect(page.locator('[data-bmesh-row-id="3"]')).not.toHaveAttribute("aria-current", /.*/);
    await expect(page.locator('[data-bmesh-row-id="4"]')).not.toHaveAttribute(
      "aria-selected",
      "true",
    );

    // The open row (a panel's row) carries aria-current; focus and selection never do.
    await page.evaluate(() => {
      (window as unknown as GridWindow).interactionHost.setOpenRow("5", "api");
    });
    await expect(page.locator('[data-bmesh-row-id="5"]')).toHaveAttribute("aria-current", "true");
    await expect(page.locator('[aria-current="true"]')).toHaveCount(1);
    await expect(page.locator('[data-bmesh-row-id="3"]')).toHaveAttribute("aria-selected", "true");
    await page.evaluate(() => {
      (window as unknown as GridWindow).interactionHost.setOpenRow("9", "api");
    });
    await expect(page.locator('[data-bmesh-row-id="9"]')).toHaveAttribute("aria-current", "true");
    await expect(page.locator('[data-bmesh-row-id="5"]')).not.toHaveAttribute("aria-current", /.*/);
    await expect(page.locator('[aria-current="true"]')).toHaveCount(1);
    // A focused cell is not the open row.
    await page.evaluate(() => {
      (window as unknown as GridWindow).gridApi.focusCell("6", "account");
    });
    await expect(page.locator('[aria-current="true"]')).toHaveCount(1);

    // aria-sort follows the sort (R-NFR-02).
    const header = page.locator('[role="columnheader"][data-bmesh-column-id="amount"]');
    await expect(header).toHaveAttribute("aria-sort", "none");
    await page.evaluate(() => {
      (window as unknown as GridWindow).gridApi.setSort([{ field: "amount", direction: "desc" }]);
    });
    await expect(header).toHaveAttribute("aria-sort", "descending");
    await page.evaluate(() => {
      (window as unknown as GridWindow).gridApi.setSort([{ field: "amount", direction: "asc" }]);
    });
    await expect(header).toHaveAttribute("aria-sort", "ascending");
    await axe(page);
  });

  test("T-A11Y-05 tooltip and actions reachable and labelled", async ({ page }) => {
    await open(page, "actions");
    // Row actions: "{Label}: {rowName}" per row, so identical buttons are told apart.
    const first = page.locator("[data-bmesh-row-id]").first();
    const buttons = first.locator("[data-bmesh-action-id]");
    await expect(buttons.first()).toBeVisible();
    const names = await buttons.evaluateAll((els) =>
      els.map((el) => el.getAttribute("aria-label")),
    );
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      expect(name).toMatch(/^[^:]+: \S/);
    }
    const second = await page
      .locator("[data-bmesh-row-id]")
      .nth(1)
      .locator("[data-bmesh-action-id]")
      .first()
      .getAttribute("aria-label");
    expect(second).not.toBe(names[0]); // the row name differs between rows

    // Reachable by keyboard: the actions cell takes roving focus and Enter enters its controls.
    await page.evaluate(() => {
      (window as unknown as GridWindow).gridApi.focusCell(
        (document.querySelector("[data-bmesh-row-id]") as HTMLElement).dataset.bmeshRowId!,
        "actions",
      );
    });
    await page.keyboard.press("Enter");
    await expect
      .poll(() =>
        page.evaluate(() => document.activeElement?.hasAttribute("data-bmesh-action-id") ?? false),
      )
      .toBe(true);
    await page.keyboard.press("Escape"); // leaves widget mode, focus back on the cell
    await expect
      .poll(() =>
        page.evaluate(() => document.activeElement?.getAttribute("data-bmesh-column-id") ?? "none"),
      )
      .toBe("actions");

    // The truncation tooltip opens on keyboard focus, is aria-hidden (the cell text is complete in
    // the DOM) and Escape closes it without moving focus (WCAG 1.4.13).
    await page.evaluate(() => {
      const api = (window as unknown as GridWindow).gridApi;
      api.setColumnWidth("account", 48);
    });
    const cell = page.locator('[data-bmesh-row-id="0"] [data-bmesh-column-id="account"]');
    await expect(cell).toHaveAttribute("data-bmesh-truncate", "");
    await page.evaluate(() => {
      (window as unknown as GridWindow).gridApi.focusCell("0", "account");
    });
    await expect(cell).toBeFocused();
    const tooltip = page.locator(".bmesh-truncation-tooltip");
    await expect(tooltip).toBeVisible({ timeout: 3_000 });
    await expect(tooltip).toHaveAttribute("aria-hidden", "true");
    const full = (await cell.textContent())?.trim();
    expect((await tooltip.textContent())?.trim()).toBe(full);
    await page.keyboard.press("Escape");
    await expect(tooltip).toHaveCount(0);
    await expect(cell).toBeFocused();
  });

  test("T-A11Y-07 focus visible and never hidden by sticky chrome", async ({ page }) => {
    await open(page, "interactions");
    await page.evaluate(() => {
      (window as unknown as GridWindow).gridApi.focusCell("0", "account");
    });
    const cell = page.locator('[data-bmesh-row-id="0"] [data-bmesh-column-id="account"]');
    await cell.focus();
    await expect(cell).toBeFocused();
    // A visible focus indicator: a real outline (not removed by a reset).
    const outline = await cell.evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        style: style.outlineStyle,
        width: Number.parseFloat(style.outlineWidth),
      };
    });
    expect(outline.style).not.toBe("none");
    expect(outline.width).toBeGreaterThan(0);

    // Arrow down past the bottom edge, and up past the top edge: the focused cell is always fully
    // inside the Body's visible box, below the sticky header and above the bottom edge.
    const visible = async (): Promise<boolean> =>
      page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        const body = document.querySelector(".bmesh-viewport") as HTMLElement | null;
        const header = document.querySelector(".bmesh-header") as HTMLElement | null;
        if (!el || !body || !header) return false;
        const rect = el.getBoundingClientRect();
        const box = body.getBoundingClientRect();
        return (
          rect.height > 0 &&
          rect.top >= Math.max(box.top, header.getBoundingClientRect().bottom) - 1 &&
          rect.bottom <= box.bottom + 1
        );
      });
    for (let i = 0; i < 40; i += 1) {
      await page.keyboard.press("ArrowDown");
      expect(await visible(), `ArrowDown #${i + 1}`).toBe(true);
    }
    for (let i = 0; i < 40; i += 1) {
      await page.keyboard.press("ArrowUp");
      expect(await visible(), `ArrowUp #${i + 1}`).toBe(true);
    }
    await page.keyboard.press("PageDown");
    await expect.poll(visible).toBe(true);
    await axe(page);
  });

  test("T-A11Y-08 axe on a Root with a toolbar, chips and a bulk bar: 0 violations; Grid has only row/rowgroup children", async ({
    page,
  }) => {
    await open(page, "items");
    const rootElement = page.locator('[data-bmesh-part="root"]');
    /** Roles of the Grid's element children; none may be anything but a row or a row group. */
    const strays = () =>
      grid(page).evaluate((element) =>
        Array.from(element.children)
          .filter((child) => !["row", "rowgroup"].includes(child.getAttribute("role") ?? ""))
          .map((child) => child.outerHTML.slice(0, 120)),
      );
    const check = async (state: string) => {
      expect(await strays(), state).toEqual([]);
      await axe(page);
    };

    // Data, with a chip and the bulk bar.
    await page.evaluate(() => {
      const api = (
        window as unknown as { gridApi: Record<string, (...args: unknown[]) => unknown> }
      ).gridApi;
      api["setColumnFilter"]!("account", { op: "contains", value: "Account" });
      api["setSelection"]!({ kind: "explicit", rowIds: new Set(["1", "2"]) });
    });
    await expect(rootElement.locator(".bmesh-filter-chip")).toHaveCount(1);
    await expect(rootElement.getByRole("button", { name: "Write off" })).toBeVisible();
    await expect(rootElement.locator('[data-bmesh-row-id="1"]')).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await check("data");

    // No results.
    await page.evaluate(() => {
      (
        window as unknown as { gridApi: { setColumnFilter(id: string, model: unknown): unknown } }
      ).gridApi.setColumnFilter("account", { op: "contains", value: "no such item" });
    });
    await expect(grid(page).locator('[data-bmesh-state="no-results"]')).toBeVisible();
    await check("no results");

    // Loading, then error: the next requests hang, then fail.
    await page.evaluate(() => {
      const w = window as unknown as {
        adapter: { getRows: () => Promise<unknown> };
        gridApi: { setSort(sort: unknown): unknown };
        fail: () => void;
      };
      const answer = new Promise((resolve) => {
        w.fail = () => resolve({ ok: false, error: { kind: "network", message: "Simulated" } });
      });
      w.adapter.getRows = () => answer;
      w.gridApi.setSort([{ field: "amount", direction: "desc" }]);
    });
    await expect(grid(page)).toHaveAttribute("aria-busy", "true");
    await check("loading");
    await page.evaluate(() => (window as unknown as { fail: () => void }).fail());
    await expect(grid(page).locator('[data-bmesh-state="error"]')).toBeVisible();
    await check("error");
  });
});
