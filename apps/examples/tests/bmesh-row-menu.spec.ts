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
  // Both places in one step: a scroll between two questions would put them apart.
  await expect
    .poll(() =>
      button.evaluate((element) => {
        const at = element.getBoundingClientRect();
        const box = document.querySelector(".bmesh-actions-kebab-menu")!.getBoundingClientRect();
        const gap = Math.max(box.top - at.bottom, at.top - box.bottom);
        return Math.abs(gap) <= 4 && box.left < at.right && box.right > at.left
          ? "at its button"
          : `button ${JSON.stringify(at)}, menu ${JSON.stringify(box)}`;
      }),
    )
    .toBe("at its button");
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

    test("one menu is open at a time, at its own button, and its button closes it, in Firefox too", async ({
      page,
    }) => {
      await open(page, of);
      for (const button of [kebabs(page).nth(0), kebabs(page).nth(8), kebabs(page).nth(4)]) {
        await button.click();
        await expect(menu(page)).toHaveCount(1);
        await expect(page.locator('.bmesh-actions-kebab[aria-expanded="true"]')).toHaveCount(1);
        await expectWhole(page, button);
      }
      await kebabs(page).nth(4).click({ delay: 120 });
      await expect(menu(page)).toHaveCount(0);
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

// Found in the review of the menu in the top layer.

/** Rules for the whole page: many apps have one of them, for tests or for people who want less motion. */
const RESETS: Record<string, string> = {
  "animation: none": "*, ::before, ::after { animation: none !important }",
  "animation: none, with more weight and later":
    "#none#none, html body *:not(#none#none) { animation: none !important }",
  "animation-duration: 0s, with more weight and later":
    "html body *:not(#none#none) { animation-duration: 0s !important }",
  "animation-duration: 0s": "*, ::before, ::after { animation-duration: 0s !important }",
  "animation-duration: 0.01ms":
    "*, ::before, ::after { animation-duration: 0.01ms !important; animation-iteration-count: 1 !important }",
};

/** How many items of an open menu are on top of the page. */
const itemsOnTop = (page: Page): Promise<number> =>
  menu(page)
    .getByRole("menuitem", { includeHidden: true })
    .evaluateAll(
      (items) =>
        items.filter((item) => {
          const { x, y, width, height } = item.getBoundingClientRect();
          return item.contains(document.elementFromPoint(x + width / 2, y + height / 2));
        }).length,
    );

for (const [name, content] of Object.entries(RESETS)) {
  test.describe(`a page with ${name} for everything`, () => {
    test.beforeEach(async ({ page }) => {
      await open(page, PAGES[0]!);
      await page.addStyleTag({ content });
    });

    test("the open menu can be seen, in Firefox too", async ({ page }) => {
      await kebabs(page).nth(1).click();
      await expect(menu(page)).toHaveCount(1);
      await expect.poll(() => itemsOnTop(page)).toBe(2);
      await expectWhole(page, kebabs(page).nth(1));
    });

    test("the menu is whole after its row moved, in Firefox too", async ({ page }) => {
      await callApi(page, PAGES[0]!, "setSort", [{ field: "account", direction: "asc" }]);
      await expect(page.locator('[role="columnheader"][aria-sort="ascending"]')).toHaveCount(1);
      const button = page.locator('[data-bmesh-row-id="1"] .bmesh-actions-kebab');
      await button.click();
      const before = (await button.boundingBox())!.y;
      await page.evaluate(() => {
        const host = window as unknown as {
          patchRow(id: string, fields: Record<string, unknown>): void;
          gridApi: GridApi<object>;
        };
        host.patchRow("1", { account: "Account 000006x" });
        return host.gridApi.refresh();
      });
      await expect.poll(async () => (await button.boundingBox())!.y).toBeGreaterThan(before);
      await expect.poll(() => itemsOnTop(page)).toBe(2);
      await expectWhole(page, button);
    });

    // Seen in the wrong place is better than never seen: Firefox needs the animation for this.
    if (name.includes("more weight")) return;
    test("the menu is away while its button is scrolled out, in Firefox too", async ({ page }) => {
      await kebabs(page).nth(1).click();
      await expect(menu(page)).toHaveCount(1);
      await page
        .locator(".bmesh-viewport")
        .first()
        .evaluate((element) => element.scrollBy({ top: 90 }));
      await expect.poll(() => itemsOnTop(page)).toBe(0);
    });
  });
}

test("a grid in a box that scrolls: the menu is away while the box hides its button, in Firefox too", async ({
  page,
  browserName,
}) => {
  test.fail(
    browserName === "firefox",
    "Firefox has no position-visibility in the top layer, and a view timeline knows the grid's own scroller only (docs/guides).",
  );
  await open(page, PAGES[0]!);
  await page.evaluate(() => {
    const frame = document.querySelector<HTMLElement>(".bmesh-root")!.parentElement!;
    const box = document.createElement("div");
    box.id = "box";
    box.style.cssText = "height: 300px; overflow: auto; margin-top: 120px";
    frame.before(box);
    frame.style.height = "900px";
    box.append(frame);
  });
  const button = kebabs(page).first();
  await button.click();
  await expectWhole(page, button);
  await page.locator("#box").evaluate((element) => element.scrollBy({ top: 160 }));
  const top = (await page.locator("#box").boundingBox())!.y;
  await expect
    .poll(async () => {
      const at = (await button.boundingBox())!;
      return at.y + at.height;
    })
    .toBeLessThan(top);
  await expect.poll(() => itemsOnTop(page)).toBe(0);
});

test("a menu with more items than there is room stays in the window and scrolls, in Firefox too", async ({
  page,
}) => {
  await open(page, PAGES[0]!);
  await page.addStyleTag({
    content: ".bmesh-actions-kebab-menu > button { min-block-size: 260px }",
  });
  for (const button of [kebabs(page).nth(3), (await edgeButtons(page))[1]!]) {
    await button.click();
    await expect(menu(page)).toHaveCount(1);
    const box = (await menu(page).boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(720);
    expect(box.x + box.width).toBeLessThanOrEqual(1280);
    // Its button is not under it, and its last item can be reached.
    await expect(button).toBeInViewport({ ratio: 1 });
    const last = menu(page).getByRole("menuitem").last();
    await last.scrollIntoViewIfNeeded();
    await last.evaluate((item) => item.scrollIntoView({ block: "end" }));
    // Both places at one moment: on a busy computer the browser may still be placing the menu.
    await expect
      .poll(() =>
        last.evaluate((item) => {
          const list = item.closest('[role="menu"]')!.getBoundingClientRect();
          return item.getBoundingClientRect().bottom - list.bottom;
        }),
      )
      .toBeLessThanOrEqual(0.5);
    await button.click();
    await expect(menu(page)).toHaveCount(0);
  }
});

/** The page with a confirm dialog, its actions in a menu. */
const openWithConfirm = async (page: Page): Promise<void> => {
  await page.route("**/examples/actions.tsx*", async (route) => {
    const response = await route.fetch();
    const text = await response.text();
    // The toolbar and the context menu take it too, and only the grid reads `actionsDisplayMax`.
    const body = text.replaceAll(
      "requestConfirm: confirm.request",
      "actionsDisplayMax: 1, requestConfirm: confirm.request",
    );
    expect(body).not.toBe(text);
    await route.fulfill({ response, body });
  });
  await open(page, { ...PAGES[0]!, url: "/?example=actions" });
};
const dialog = (page: Page): Locator => page.locator("[data-bmesh-confirm-dialog]");

for (const [how, answer] of Object.entries({
  cancel: (page: Page) =>
    dialog(page)
      .getByRole("button", { name: /cancel/i })
      .click(),
  Escape: (page: Page) => page.keyboard.press("Escape"),
  confirm: (page: Page) =>
    dialog(page)
      .getByRole("button", { name: /confirm/i })
      .click(),
})) {
  test(`after a confirm by the keys, ${how} gives the focus back to the cell of the menu, in Firefox too`, async ({
    page,
  }) => {
    await openWithConfirm(page);
    await kebabs(page).nth(1).click();
    const item = menu(page).getByRole("menuitem", { name: "Escalate" });
    await item.focus();
    await page.keyboard.press("Enter");
    await expect(dialog(page)).toBeVisible();
    await expect(menu(page)).toHaveCount(0);
    await answer(page);
    await expect(dialog(page)).toBeHidden();
    const cell = page.locator('.bmesh-row [data-bmesh-column-id="actions"]').nth(1);
    // The cell itself or its button: either way the next arrow key starts there.
    await expect
      .poll(() => cell.evaluate((element) => element.contains(document.activeElement)))
      .toBe(true);
  });
}

test("an open menu does not stand on top of the confirm dialog of another row, in Firefox too", async ({
  page,
}) => {
  await openWithConfirm(page);
  await kebabs(page).nth(1).click();
  await expect.poll(() => itemsOnTop(page)).toBe(2);
  const other = page.locator(".bmesh-row").nth(5).locator('[role="gridcell"]').first();
  await other.click({ button: "right" });
  await page.locator('[data-bmesh-context-menu] [data-bmesh-action-id="escalate"]').click();
  await expect(dialog(page)).toBeVisible();
  await expect.poll(() => itemsOnTop(page)).toBe(0);
});

test.describe("the default buttons, faults from before the top layer", () => {
  test.beforeEach(async ({ page }) => {
    await open(page, PAGES[0]!);
    await kebabs(page).nth(1).click();
    await expect(menu(page)).toHaveCount(1);
  });

  test("Escape closes the menu, in Firefox too", async ({ page }) => {
    await kebabs(page).nth(1).focus();
    await page.keyboard.press("Escape");
    await expect(menu(page)).toHaveCount(0);
  });

  test("Escape after a click on the button closes the menu and keeps the selection, in Firefox too", async ({
    page,
  }) => {
    const selected = () =>
      page.evaluate(() =>
        JSON.stringify(
          (window as unknown as { gridApi: GridApi<object> }).gridApi.getSnapshot().selection,
        ),
      );
    await page.keyboard.press("Escape");
    await expect(menu(page)).toHaveCount(0);
    await page.evaluate(() =>
      (window as unknown as { gridApi: GridApi<object> }).gridApi.selectRows(["4"]),
    );
    const before = await selected();
    await kebabs(page).nth(1).click();
    await expect(menu(page)).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(menu(page)).toHaveCount(0);
    expect(await selected()).toBe(before);
    const cell = page.locator('.bmesh-row [data-bmesh-column-id="actions"]').nth(1);
    await expect(cell).toBeFocused();
  });

  test("an arrow key reaches the first item, in Firefox too", async ({ page }) => {
    await kebabs(page).nth(1).focus();
    await page.keyboard.press("ArrowDown");
    await expect(menu(page).getByRole("menuitem").first()).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowUp");
    await expect(menu(page).getByRole("menuitem").last()).toBeFocused();
    // From an item too, Escape closes it and gives the focus back.
    await page.keyboard.press("Escape");
    await expect(menu(page)).toHaveCount(0);
    const cell = page.locator('.bmesh-row [data-bmesh-column-id="actions"]').nth(1);
    await expect
      .poll(() => cell.evaluate((element) => element.contains(document.activeElement)))
      .toBe(true);
  });

  test("the menu has the name of its button, in Firefox too", async ({ page }) => {
    const name = (await kebabs(page).nth(1).getAttribute("aria-label"))!;
    expect(name).toContain("Account 000001");
    await expect(menu(page)).toHaveAccessibleName(name);
  });

  test("a click elsewhere closes the menu, in Firefox too", async ({ page }) => {
    await page.locator('.bmesh-row [role="gridcell"]').first().click();
    await expect(menu(page)).toHaveCount(0);
  });
});

// Found in the second review.
test.describe("a touch, the page around the grid, a row that goes away", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto("/?example=items");
    await kebabs(page).first().waitFor();
  });

  test.describe("with a finger", () => {
    test.use({ hasTouch: true });
    test("a tap on the button of an open menu closes it, in Firefox too", async ({ page }) => {
      for (let i = 0; i < 5; i += 1) {
        await kebabs(page).nth(1).tap();
        await expect(menu(page)).toHaveCount(1);
        await page.waitForTimeout(100);
        await kebabs(page).nth(1).tap();
        await page.waitForTimeout(100);
        await expect(menu(page)).toHaveCount(0);
      }
    });
  });

  test("ActionsCell outside of a grid: its menu stands at its button, in Firefox too", async ({
    page,
  }) => {
    await page.evaluate(async () => {
      const load = (id: string) => import(/* @vite-ignore */ `/@id/${id}`);
      const [{ ActionsCell }, react, dom] = await Promise.all([
        load("@bmesh/react"),
        load("react"),
        load("react-dom/client"),
      ]);
      const card = document.createElement("div");
      document.body.prepend(card);
      card.id = "card";
      const frame = document.createElement("div");
      card.append(frame);
      const actions = ["one", "two"].map((id) => ({ id, label: id, scope: "row", onClick() {} }));
      (dom.createRoot ?? dom.default.createRoot)(frame).render(
        (react.createElement ?? react.default.createElement)(ActionsCell, {
          api: (window as unknown as { gridApi: GridApi<object> }).gridApi,
          row: {},
          rowId: "x",
          actions,
          displayMax: 1,
        }),
      );
    });
    const button = page.locator("#card .bmesh-actions-kebab");
    await button.click();
    await expect(menu(page)).toHaveCount(1);
    const at = (await button.boundingBox())!;
    const box = (await menu(page).boundingBox())!;
    const gap = Math.max(
      box.y - (at.y + at.height),
      at.y - (box.y + box.height),
      box.x - (at.x + at.width),
      at.x - (box.x + box.width),
    );
    expect(gap).toBeLessThanOrEqual(8);
  });

  test("a confirm of a button in the row leaves the popover open that the grid is in, in Firefox too", async ({
    page,
  }) => {
    await page.goto("/?example=actions");
    await page.locator(".bmesh-row .bmesh-action-button").first().waitFor();
    await page.evaluate(() => {
      const layer = document.body.appendChild(document.createElement("div"));
      layer.id = "layer";
      layer.popover = "manual";
      layer.style.cssText = "width: 1200px; height: 600px";
      layer.append(document.querySelector(".bmesh")!.closest("body > *")!);
      layer.showPopover();
    });
    await page.locator('.bmesh-row [data-bmesh-action-id="escalate"]').first().click();
    await expect(page.locator("[data-bmesh-confirm-dialog]")).toHaveCount(1);
    expect(await page.locator("#layer").evaluate((e) => e.matches(":popover-open"))).toBe(true);
  });

  for (const how of ["the pointer", "the keys"]) {
    test(`opened with ${how}, its row is taken out: no menu is left and the focus is in the grid, in Firefox too`, async ({
      page,
    }) => {
      await kebabs(page).nth(1).click();
      await expect(menu(page)).toHaveCount(1);
      if (how === "the keys") {
        await kebabs(page).nth(1).focus();
        await page.keyboard.press("ArrowDown");
        await expect(menu(page).getByRole("menuitem").first()).toBeFocused();
      }
      await page.evaluate(() => {
        const { gridApi } = window as unknown as { gridApi: GridApi<object> };
        gridApi.setFilter({
          kind: "not",
          child: { kind: "predicate", predicate: { field: "id", op: "eq", value: "1" } },
        } as never);
      });
      await expect(page.locator('[data-bmesh-row-id="1"]')).toHaveCount(0);
      await expect(menu(page)).toHaveCount(0);
      await expect
        .poll(() =>
          page.evaluate(
            () => document.activeElement?.closest('[role="grid"], [role="treegrid"]') != null,
          ),
        )
        .toBe(true);
      await expect(page.locator('.bmesh [tabindex="0"]')).toHaveCount(1);
      await kebabs(page).nth(1).click();
      await expect(menu(page)).toHaveCount(1);
    });
  }

  test("the arrow keys: from the cell they leave it, on a button they stay, one tab stop, in Firefox too", async ({
    page,
  }) => {
    await page.goto("/?example=actions");
    const buttons = page.locator(".bmesh-row").first().locator(".bmesh-action-button");
    await buttons.first().waitFor();
    const cells = page.locator('.bmesh-row [data-bmesh-column-id="actions"]');
    await page.locator('.bmesh-row [role="gridcell"]').nth(1).click();
    await page.keyboard.press("End");
    await expect(cells.first()).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(cells.nth(1)).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    await expect(buttons.first()).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(buttons.nth(1)).toBeFocused();
    await expect(page.locator('.bmesh [tabindex="0"]')).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(cells.first()).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(cells.nth(1)).toBeFocused();
  });
});
