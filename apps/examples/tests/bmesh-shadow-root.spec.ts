/**
 * A grid in a shadow root does what it does in a page. `document.activeElement` is the host there, an event that
 * the document hears seems to come from the host, and a focus that moves inside the root is not heard outside.
 *
 * Each test runs in the page itself as well: that is what the shadow root is measured by.
 */
import { expect, test, type Page } from "@playwright/test";
import type { ShadowPage } from "./fixtures/shadow-root";

type ShadowWindow = { shadowPage: ShadowPage };

test.use({ viewport: { width: 1000, height: 700 } });

const cell = (page: Page, row: string, column: string) =>
  page.locator(`[role="row"][data-bmesh-row-id="${row}"] [data-bmesh-column-id="${column}"]`);
const header = (page: Page, column: string) =>
  page.locator(`[role="columnheader"][data-bmesh-column-id="${column}"]`);
const editor = (page: Page) => page.locator(".bmesh-edit-input");
const log = (page: Page) =>
  page.evaluate(() => (window as unknown as ShadowWindow).shadowPage.log.slice());
/** Where the focus is, as the root of the grid sees it: `row.column`, the id or the tag of a control, or nothing. */
const at = (page: Page) =>
  page.evaluate(() => {
    const element = (window as unknown as ShadowWindow).shadowPage.root.activeElement;
    if (!element || element === document.body) return "nothing";
    if (element.id === "inside" || element.getAttribute("role") === "menuitem") {
      return element.id === "inside" ? "inside" : "menuitem";
    }
    const row = element.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id");
    const column = element.closest("[data-bmesh-column-id]")?.getAttribute("data-bmesh-column-id");
    if (!column) return element.getAttribute("role") ?? element.tagName;
    const isCell = element.matches("[role=gridcell],[role=columnheader]");
    return `${row ?? "header"}.${column}${isCell ? "" : ` ${element.tagName}`}`;
  });
const isAt = (page: Page, where: string) => expect.poll(() => at(page)).toBe(where);

for (const root of ["page", "open", "closed"] as const) {
  const open = async (page: Page, query = "") => {
    await page.goto(
      `/tests/fixtures/shadow-root.html?${root === "page" ? "" : `root=${root}`}${query}`,
    );
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            !!(window as unknown as ShadowWindow).shadowPage?.root?.querySelector(
              '[data-bmesh-row-id="r3"] [data-bmesh-column-id="b"]',
            ),
        ),
      )
      .toBe(true);
  };
  /** Playwright does not look into a closed root: the grid is asked for the focus. */
  const focusCell = async (page: Page, row: string, column: string) => {
    await page.evaluate(
      ([row, column]) =>
        void (window as unknown as ShadowWindow).shadowPage.api.focusCell(row, column),
      [row, column] as const,
    );
    await isAt(page, `${row}.${column}`);
  };

  test.describe(`in ${root === "page" ? "the page" : `a shadow root (${root})`}`, () => {
    test("arrows, Home, End and the page keys move the focus", async ({ page }) => {
      await open(page);
      await focusCell(page, "r1", "a");
      for (const [key, where] of [
        ["ArrowDown", "r2.a"],
        ["ArrowRight", "r2.b"],
        ["ArrowUp", "r1.b"],
        ["ArrowLeft", "r1.a"],
        ["Control+End", "r199.acts"],
        ["Control+Home", "r0.bmesh:selection"],
        ["ArrowUp", "header.bmesh:selection"],
        ["ArrowRight", "header.id"],
        ["ArrowDown", "r0.id"],
      ] as const) {
        await page.keyboard.press(key);
        await isAt(page, where);
      }
    });

    test("right to left, set outside of it, the arrows go the other way", async ({ page }) => {
      await open(page, "&dir=rtl");
      await focusCell(page, "r1", "b");
      await page.keyboard.press("ArrowLeft");
      await isAt(page, "r1.c");
      await page.keyboard.press("ArrowRight");
      await isAt(page, "r1.b");
    });

    test("the grid is one tab stop, and has its cell again when the focus comes back", async ({
      page,
    }) => {
      await open(page);
      await focusCell(page, "r1", "a");
      await page.keyboard.press("ArrowDown");
      await isAt(page, "r2.a");
      await page.keyboard.press("Tab");
      await expect(page.locator("#after")).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await isAt(page, "r2.a");
    });

    test("the row with the focus is deleted: the focus stays in the grid", async ({ page }) => {
      await open(page);
      await focusCell(page, "r1", "a");
      await page.keyboard.press("ArrowDown");
      await isAt(page, "r2.a");
      await page.evaluate(() => (window as unknown as ShadowWindow).shadowPage.remove("r2"));
      await expect.poll(() => at(page)).toMatch(/^r\d+\.a$/);
      await page.keyboard.press("ArrowRight");
      await expect.poll(() => at(page)).toMatch(/^r\d+\.b$/);
    });

    test("the focus that is outside stays there when rows change", async ({ page }) => {
      await open(page);
      await focusCell(page, "r1", "a");
      await page.locator("#before").focus();
      await page.evaluate(() => (window as unknown as ShadowWindow).shadowPage.remove("r1"));
      await page.waitForTimeout(200); // nothing tells that nothing moves
      await expect(page.locator("#before")).toBeFocused();
    });

    test("a cell is edited: Enter and Tab send, Escape does not", async ({ page }) => {
      await open(page);
      await focusCell(page, "r1", "a");
      await page.keyboard.press("Enter");
      await isAt(page, "r1.a INPUT");
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.type("one");
      await page.keyboard.press("Tab");
      await expect.poll(() => log(page)).toEqual(["r1 a one"]);
      await isAt(page, "r1.b INPUT");
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.type("two");
      await page.keyboard.press("Escape");
      await isAt(page, "r1.b");
      expect(await log(page)).toEqual(["r1 a one"]);
    });
  });
}

for (const root of ["page", "open", "open&nested"] as const) {
  const open = async (page: Page, query = "") => {
    await page.goto(
      `/tests/fixtures/shadow-root.html?${root === "page" ? "" : `root=${root}`}${query}`,
    );
    await expect(cell(page, "r3", "b")).toBeVisible();
  };
  const type = async (page: Page, row: string, column: string, value: string) => {
    await cell(page, row, column).dblclick();
    await expect(editor(page)).toBeFocused();
    await editor(page).fill(value);
  };

  test.describe(`with the mouse, in ${{ page: "the page", open: "a shadow root", "open&nested": "two shadow roots" }[root]}`, () => {
    test("a press in the editor keeps it, a press on another cell or outside sends", async ({
      page,
    }) => {
      await open(page);
      await type(page, "r1", "a", "typed");
      await editor(page).click();
      await expect(editor(page)).toBeFocused();
      expect(await log(page)).toEqual([]);
      await cell(page, "r4", "b").click();
      await expect.poll(() => log(page)).toEqual(["r1 a typed"]);
      await type(page, "r2", "a", "more");
      await page.locator("#after").click();
      await expect.poll(() => log(page)).toEqual(["r1 a typed", "r2 a more"]);
      await expect(editor(page)).toHaveCount(0);
    });

    test("an editor that was scrolled away is a draft when another cell gets the focus", async ({
      page,
    }) => {
      await open(page);
      await type(page, "r1", "a", "draft");
      await page.locator(".bmesh-viewport").hover();
      await page.mouse.wheel(0, 3000);
      await expect(cell(page, "r90", "b")).toBeVisible();
      await cell(page, "r90", "b").click();
      await page.waitForTimeout(200); // nothing tells that nothing is sent
      expect(await log(page)).toEqual([]);
      await isAt(page, "r90.b");
    });

    test("the menu of a column opens, moves with the arrows and gives the focus back", async ({
      page,
    }) => {
      await open(page);
      const button = header(page, "a").getByRole("button").first();
      await button.click();
      await expect(page.getByRole("menu")).toBeVisible();
      await page.keyboard.press("ArrowDown");
      await isAt(page, "menuitem");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menu")).toHaveCount(0);
      await expect.poll(() => at(page)).toMatch(/^header\.a/);
    });

    test("an action that asks first runs after a yes, and the focus is in the grid again", async ({
      page,
    }) => {
      await open(page);
      await cell(page, "r1", "acts").getByRole("button").click();
      await page.getByRole("menuitem", { name: "Drop" }).click();
      // Not by its role: in two roots Base UI hides the outer host, and with it its own dialog, from screen readers.
      const dialog = page.locator("[data-bmesh-confirm-dialog]");
      await expect(dialog).toBeVisible();
      await dialog.locator("button").last().click();
      await expect.poll(() => log(page)).toEqual(["drop r1"]);
      await expect(dialog).toHaveCount(0);
      await expect.poll(() => at(page)).toMatch(/^r1\.acts/);
    });

    test("Escape in the menu of a row gives the focus back to its cell", async ({ page }) => {
      await open(page);
      await cell(page, "r1", "acts").getByRole("button").click();
      await page.getByRole("menuitem", { name: "Open" }).focus();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menu")).toHaveCount(0);
      await isAt(page, "r1.acts");
      await page.keyboard.press("ArrowDown");
      await isAt(page, "r2.acts");
    });

    test("a drag selects a range, scrolls past the edge, and Escape ends it", async ({ page }) => {
      await open(page);
      const from = (await cell(page, "r1", "a").boundingBox())!;
      const to = (await cell(page, "r4", "c").boundingBox())!;
      await page.mouse.move(from.x + 20, from.y + 10);
      await page.mouse.down();
      await page.mouse.move(to.x + 20, to.y + 10, { steps: 5 });
      await expect(page.locator(".bmesh-cell-range-selected")).toHaveCount(12);
      const list = (await page.locator(".bmesh-viewport").boundingBox())!;
      await page.mouse.move(to.x + 20, list.y + list.height + 40, { steps: 5 });
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (window as unknown as ShadowWindow).shadowPage.api.getSnapshot().cellRanges?.[0]
                ?.focus.rowId,
          ),
        )
        .toMatch(/^r(1[5-9]|[2-9]\d)$/);
      await page.keyboard.press("Escape");
      await page.mouse.up();
      await expect(page.locator(".bmesh-cell-range-selected")).toHaveCount(0);
    });

    test("a drag in a grid without `cellCopy()` ends at the cell under the pointer", async ({
      page,
    }) => {
      await open(page, "&plain");
      const from = (await cell(page, "r1", "a").boundingBox())!;
      const to = (await cell(page, "r4", "c").boundingBox())!;
      await page.mouse.move(from.x + 20, from.y + 10);
      await page.mouse.down();
      await page.mouse.move(to.x + 20, to.y + 10, { steps: 5 });
      await page.mouse.up();
      await expect(page.locator(".bmesh-cell-range-selected")).toHaveCount(12);
      await isAt(page, "r4.c");
    });

    test("a detail row has its own control on Tab, which keeps its keys", async ({ page }) => {
      await open(page, "&detail");
      await cell(page, "r1", "id").click();
      await page.evaluate(
        () => void (window as unknown as ShadowWindow).shadowPage.api.toggleDetail("r1"),
      );
      await expect(page.locator("#inside")).toBeVisible();
      await page.keyboard.press("Tab");
      await isAt(page, "inside");
      await page.keyboard.type("xy");
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.type("z");
      await expect(page.locator("#inside")).toHaveValue("xzy");
      await page.keyboard.press("Shift+Tab");
      await isAt(page, "r1.id");
    });
  });
}
