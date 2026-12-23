/**
 * The menu behind the "⋮" of an actions column can be seen and used as a whole. `toBeVisible` does not see
 * a clip, so each test asks the browser what is on top at the corners of each item.
 */
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { GridApi } from "@bmesh/core";

interface Pages {
  readonly name: string;
  readonly url: string;
  /** Finds the api of the grid in the page. */
  readonly api: string;
}
const PAGES: readonly Pages[] = [
  { name: "default buttons", url: "/?example=items", api: "gridApi" },
  {
    name: "renderRowActions",
    url: "/?example=items-workbench&latency=0",
    api: "itemsWorkbench.apis.standard",
  },
];

test.beforeEach(({ page }) => {
  page.on("pageerror", (error) => {
    throw error;
  });
});

const kebabs = (page: Page): Locator => page.locator(".bmesh-row .bmesh-actions-kebab");
const menu = (page: Page): Locator => page.locator(".bmesh-actions-kebab-menu");

const open = async (page: Page, { url }: Pages): Promise<void> => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(url);
  await kebabs(page).first().waitFor();
};

/** The corners of the menu items where something else is on top, or that are off the screen. */
const hiddenCorners = (page: Page): Promise<string[]> =>
  menu(page).evaluate((element) =>
    Array.from(element.querySelectorAll('[role="menuitem"]')).flatMap((item) => {
      const { left, right, top, bottom } = item.getBoundingClientRect();
      return [
        [left + 2, top + 2],
        [right - 2, top + 2],
        [left + 2, bottom - 2],
        [right - 2, bottom - 2],
      ].flatMap(([x, y]) => {
        const seen = document.elementFromPoint(x!, y!);
        return item.contains(seen) ? [] : [`${item.textContent} at ${x},${y}: ${seen?.className}`];
      });
    }),
  );

/** The menu is whole, and stands at its own button: below or above it, and over some of its width. */
const expectWhole = async (page: Page, button: Locator): Promise<void> => {
  await expect(menu(page).getByRole("menuitem")).not.toHaveCount(0);
  await expect.poll(() => hiddenCorners(page)).toEqual([]);
  const at = (await button.boundingBox())!;
  const box = (await menu(page).boundingBox())!;
  const gap = Math.max(box.y - (at.y + at.height), at.y - (box.y + box.height));
  expect(Math.abs(gap)).toBeLessThanOrEqual(4);
  expect(box.x).toBeLessThan(at.x + at.width);
  expect(box.x + box.width).toBeGreaterThan(at.x);
};

/** The first and the last button that is drawn as a whole. */
const edgeButtons = async (page: Page): Promise<Locator[]> => {
  // Of a page or a dialog that is smaller than the grid: to the end, where the column is.
  await kebabs(page)
    .first()
    .evaluate((button) => button.scrollIntoView({ block: "center", inline: "center" }));
  const read = () =>
    kebabs(page).evaluateAll((all) =>
      all.flatMap((button, index) => {
        const { left, right, top, bottom } = button.getBoundingClientRect();
        const isSeen = [
          [left + 1, top + 1],
          [right - 1, bottom - 1],
        ].every(([x, y]) => button.contains(document.elementFromPoint(x!, y!)));
        return isSeen ? [index] : [];
      }),
    );
  await expect.poll(async () => (await read()).length).toBeGreaterThan(0);
  const seen = await read();
  return [seen[0]!, seen.at(-1)!].map((index) => kebabs(page).nth(index));
};

const expectWholeAtTheEdges = async (page: Page): Promise<void> => {
  for (const button of await edgeButtons(page)) {
    await button.click();
    await expectWhole(page, button);
    await button.click();
    await expect(menu(page)).toHaveCount(0);
  }
};

/** Calls the api of the grid in the page. */
const callApi = (page: Page, { api }: Pages, name: keyof GridApi<object>, ...args: unknown[]) =>
  page.evaluate(
    ([path, method, given]) => {
      const host = path.split(".").reduce<unknown>((at, key) => (at as never)[key], window);
      (host as Record<string, (...all: unknown[]) => void>)[method]!(...given);
    },
    [api, name, args] as const,
  );

const cases: Record<string, (page: Page, of: Pages) => Promise<unknown>> = {
  "as the page comes": async () => {},
  "the column pinned at the start": (page, of) =>
    callApi(page, of, "setColumnPinning", "actions", "start"),
  "the column pinned at the end": (page, of) =>
    callApi(page, of, "setColumnPinning", "actions", "end"),
  "the column not pinned, the grid scrolled sideways": async (page, of) => {
    await page.setViewportSize({ width: 600, height: 720 });
    await callApi(page, of, "setColumnPinning", "actions", null);
    await page
      .locator(".bmesh-viewport")
      .first()
      .evaluate((element) => element.scrollTo({ left: element.scrollWidth }));
  },
  "right to left": (page) =>
    page.evaluate(() => {
      document.documentElement.dir = "rtl";
      for (const element of document.querySelectorAll("[dir]")) element.setAttribute("dir", "rtl");
    }),
  "a grid right to left in a page left to right": (page) =>
    page
      .locator(".bmesh-root")
      .first()
      .evaluate((element) => element.setAttribute("dir", "rtl")),
  "a grid lower than its menu": (page) =>
    page
      .locator(".bmesh-viewport")
      .first()
      .evaluate((element) => {
        element.style.flex = "none";
        element.style.height = "70px";
      }),
  "zoom 200%": (page) => page.evaluate(() => void (document.documentElement.style.zoom = "2")),
  "zoom 50%": (page) => page.evaluate(() => void (document.documentElement.style.zoom = "0.5")),
  "rows of 24px": (page, of) => callApi(page, of, "setViewport", { rowHeight: 24 }),
  "rows of 56px": (page, of) => callApi(page, of, "setViewport", { rowHeight: 56 }),
  "a grid in a modal dialog": (page) =>
    page.evaluate(() => {
      const dialog = document.body.appendChild(document.createElement("dialog"));
      dialog.style.cssText = "width: 80vw; height: 60vh; overflow: hidden";
      dialog.append(document.querySelector(".bmesh")!.closest("body > *")!);
      dialog.showModal();
    }),
};

for (const of of PAGES) {
  test.describe(`the row menu, ${of.name}`, () => {
    for (const [name, prepare] of Object.entries(cases)) {
      test(`${name}: whole at the first and the last row, in Firefox too`, async ({ page }) => {
        await open(page, of);
        await prepare(page, of);
        await expectWholeAtTheEdges(page);
      });
    }

    test("a scroll while it is open: it follows its row, and is away while the row is, in Firefox too", async ({
      page,
    }) => {
      await open(page, of);
      const viewport = page.locator(".bmesh-viewport").first();
      await viewport.evaluate((element) => {
        element.style.flex = "none";
        element.style.height = "200px";
      });
      const [button] = await edgeButtons(page);
      await button!.click();
      await expectWhole(page, button!);
      const before = (await button!.boundingBox())!.y;
      await viewport.evaluate((element) => element.scrollBy({ top: 6 }));
      await expect.poll(async () => (await button!.boundingBox())!.y).toBeLessThan(before);
      await expectWhole(page, button!);
      // Under the header: nothing of the menu stands on the page without its row.
      await viewport.evaluate((element) => element.scrollBy({ top: 90 }));
      await expect
        .poll(() =>
          page.evaluate(() => {
            const items = document.querySelectorAll('.bmesh-actions-kebab-menu [role="menuitem"]');
            return Array.from(items).filter((item) => {
              const { x, y, width, height } = item.getBoundingClientRect();
              return item.contains(document.elementFromPoint(x + width / 2, y + height / 2));
            }).length;
          }),
        )
        .toBe(0);
    });

    test("two menus stand each at its own button, in Firefox too", async ({ page }) => {
      await open(page, of);
      const first = kebabs(page).nth(0);
      const other = kebabs(page).nth(8);
      await first.click();
      await other.click();
      await expect(menu(page)).toHaveCount(2);
      for (const [index, button] of [first, other].entries()) {
        const at = (await button.boundingBox())!;
        const box = (await menu(page).nth(index).boundingBox())!;
        expect(Math.abs(box.y - (at.y + at.height))).toBeLessThanOrEqual(4);
      }
    });

    test("the keys: into the menu and back to the cell, one tab stop, in Firefox too", async ({
      page,
    }) => {
      await open(page, of);
      const cell = page.locator('.bmesh-row [data-bmesh-column-id="actions"]').first();
      await page.locator('.bmesh-row [role="gridcell"]').nth(1).click();
      await page.keyboard.press("End");
      await expect(cell).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(kebabs(page).first()).toBeFocused();
      await page.keyboard.press("Enter");
      await expectWhole(page, kebabs(page).first());
      await expect(kebabs(page).first()).toBeFocused();
      if (of.name === "renderRowActions") {
        await page.keyboard.press("ArrowDown");
        await expect(menu(page).getByRole("menuitem").first()).toBeFocused();
      }
      await expect(page.locator('.bmesh-viewport [tabindex="0"]')).toHaveCount(1);
      await page.keyboard.press("Escape");
      await expect(cell).toBeFocused();
    });
  });
}

for (const [name, opened, patched, account] of [
  ["its row", 1, "1", "Account 000006x"],
  ["another row past it", 3, "8", "Account 000001x"],
  ["a row from above to below it", 3, "1", "Account 000006x"],
] as const) {
  test(`the open row menu when a change moves ${name}: still whole at its button, in Firefox too`, async ({
    page,
  }) => {
    await open(page, PAGES[0]!);
    await callApi(page, PAGES[0]!, "setSort", [{ field: "account", direction: "asc" }]);
    await expect(page.locator('[role="columnheader"][aria-sort="ascending"]')).toHaveCount(1);
    const drawn = () =>
      page.locator(".bmesh-row").evaluateAll((all) =>
        all
          .map((row) => ({
            id:
              row.querySelector("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id") ??
              row.getAttribute("data-bmesh-row-id"),
            top: row.getBoundingClientRect().top,
          }))
          .sort((a, b) => a.top - b.top)
          .map(({ id }) => id),
      );
    await expect.poll(async () => (await drawn())[0]).toBe("0");
    const before = await drawn();
    const button = page.locator(`[data-bmesh-row-id="${opened}"] .bmesh-actions-kebab`);
    await button.click();
    await expectWhole(page, button);
    await page.evaluate(
      ([id, value]) =>
        (
          window as unknown as { patchRow(id: string, fields: Record<string, unknown>): void }
        ).patchRow(id, { account: value }),
      [patched, account] as const,
    );
    await page.evaluate(() =>
      (window as unknown as { gridApi: GridApi<object> }).gridApi.refresh(),
    );
    await expect.poll(drawn).not.toEqual(before);
    await expect(button).toHaveAttribute("aria-expanded", "true");
    await expectWhole(page, button);
  });
}
