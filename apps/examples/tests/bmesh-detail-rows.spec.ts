import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { exemptBodyScroller } from "./axe-exemption";

test("expands and collapses detail rows from keyboard focus", async ({ page }) => {
  await page.goto("/?example=detail");
  await page.waitForFunction(() => "gridApi" in window, undefined, { timeout: 10_000 });
  await expect(page.locator("[data-bmesh-root]")).toBeVisible();
  await expect(page.locator('[data-bmesh-row-id="0"]')).toBeVisible();

  await page.locator(".bmesh-viewport").focus();
  await page.evaluate(() => {
    (
      window as unknown as {
        gridApi: { focusCell: (rowId: string, columnId: string) => { ok: boolean } };
      }
    ).gridApi.focusCell("0", "id");
  });

  // With detail rows configured the grid is a treegrid, so row aria-expanded/aria-level are valid.
  await expect(page.locator("[data-bmesh-root]")).toHaveAttribute("role", "treegrid");

  const parentRow = page.locator('[role="row"][data-bmesh-row-id="0"]');
  await page.keyboard.press("ArrowRight");

  const detailRow = page.locator('[role="row"][data-bmesh-row-id^="detail:0"]').first();
  await expect(detailRow).toBeVisible();
  await expect(parentRow).toHaveAttribute("aria-expanded", "true");
  // The expanded parent is a top-level treeitem row; its detail child sits one level deeper.
  await expect(parentRow).toHaveAttribute("aria-level", "1");
  await expect(detailRow).toHaveAttribute("aria-level", "2");

  await page.keyboard.press("ArrowLeft");
  await expect(page.locator('[role="row"][data-bmesh-row-id^="detail:"]')).toHaveCount(0);
  await expect(parentRow).toHaveAttribute("aria-expanded", "false");
});

/** Cells and rows of a grid that Tab can reach: INV-12 says one, per grid. */
const stops = (page: Page, grid: string) =>
  page.evaluate((selector) => {
    const root = document.querySelector(selector)!;
    return [
      ...root.querySelectorAll<HTMLElement>('[role="gridcell"],[role="columnheader"]'),
    ].filter(
      (element) =>
        element.tabIndex === 0 && element.closest('[role="grid"],[role="treegrid"]') === root,
    ).length;
  }, grid);
/** Where the focus is: the id of the control, else row and column of the cell, else "outside". */
const at = (page: Page) =>
  page.evaluate(() => {
    const element = document.activeElement!;
    if (element.id) return `#${element.id}`;
    if (!element.closest('[role="grid"],[role="treegrid"]')) return "outside";
    const row = element.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id");
    return `${row}.${element.getAttribute("data-bmesh-column-id")}`;
  });

test("the controls of a detail row are reached with Tab from its row, and left both ways", async ({
  page,
}) => {
  await page.goto("/?example=detail");
  const cell = page.locator(
    '[role="row"][data-bmesh-row-id="0"] [role="gridcell"][data-bmesh-column-id="id"]',
  );
  await cell.click();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".bmesh-detail-content")).toBeVisible();
  await page.evaluate(() => {
    const form = document.createElement("div");
    form.innerHTML =
      '<input id="one" aria-label="one"><a id="link" href="#x">link</a><button id="two">two</button>';
    document.querySelector(".bmesh-detail-content")!.append(form);
  });
  await cell.focus();
  const seen: string[] = [];
  for (let i = 0; i < 4; i += 1) {
    await page.keyboard.press("Tab");
    seen.push(await at(page));
  }
  expect(seen).toEqual(["#one", "#link", "#two", "outside"]);
  for (const expected of ["#two", "#link", "#one", "0.id"]) {
    await page.keyboard.press("Shift+Tab");
    await expect.poll(() => at(page)).toBe(expected);
  }
  expect(await stops(page, '[role="treegrid"]')).toBe(1);
  // The grid's keys still act from its cells, and Shift+Tab from the cell leaves the grid.
  await page.keyboard.press("Shift+Tab");
  await expect.poll(() => at(page)).toBe("outside");

  const { violations } = await new AxeBuilder({ page }).include(".bmesh-root").analyze();
  expect(exemptBodyScroller(violations)).toEqual([]);
});

test("a grid in a detail row keeps its one tab stop, also after the outer grid heard Tab", async ({
  page,
}) => {
  await page.goto("/tests/fixtures/data-grid-review.html");
  const outer = page.locator(
    '[data-bmesh-row-id="outer1"] [role="gridcell"][data-bmesh-column-id="name"]',
  );
  await outer.first().click();
  await page.evaluate(() =>
    (
      window as unknown as { review: { outer: { toggleDetail(id: string): void } } }
    ).review.outer.toggleDetail("outer1"),
  );
  const inner = page.locator(
    '[data-frame="inner"] [role="grid"], [data-frame="inner"] [role="treegrid"]',
  );
  await expect(inner.locator('[data-bmesh-row-id="inner0"]').first()).toBeVisible();
  const innerGrid = '[data-frame="inner"] [role="grid"], [data-frame="inner"] [role="treegrid"]';
  const places = () =>
    page.evaluate(() => {
      const element = document.activeElement;
      return element?.closest("[data-frame]")?.getAttribute("data-frame") ?? "outside";
    });
  await outer.first().focus();
  // Tab into the inner grid: its one stop, and the next Tab is past it.
  const seen: string[] = [];
  for (let i = 0; i < 8; i += 1) {
    await page.keyboard.press("Tab");
    seen.push(
      await page.evaluate(() => {
        const element = document.activeElement;
        const grid = element?.closest('[role="grid"],[role="treegrid"]');
        const frame = grid?.closest("[data-frame]")?.getAttribute("data-frame");
        return frame === "inner" ? "inner grid" : "other";
      }),
    );
    if (seen.includes("inner grid") && seen.at(-1) === "other") break;
  }
  expect(seen.filter((place) => place === "inner grid")).toHaveLength(1);
  expect(await places()).not.toBe("inner");
  expect(await stops(page, innerGrid)).toBe(1);
  await page.keyboard.press("Shift+Tab");
  await expect.poll(() => stops(page, innerGrid)).toBe(1);
});
