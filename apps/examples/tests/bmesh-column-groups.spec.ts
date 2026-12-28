/**
 * Column groups (ADR-0029) over 40 columns, in Chromium and Firefox: each header of a group stands over its
 * columns after every act of a user, its label stays in view, and the keys and axe agree with two header rows.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { exemptBodyScroller } from "./axe-exemption";
import type { GroupsPage } from "./fixtures/column-groups";

test.use({ viewport: { width: 1100, height: 900 } });

const said: string[] = [];
test.beforeEach(({ page }) => {
  said.length = 0;
  page.on("console", (message) => {
    const isOurs = message.type() === "warning" && message.text().includes("[bmesh]");
    if (message.type() === "error" || isOurs) said.push(message.text());
  });
  page.on("pageerror", (error) => said.push(error.message));
});
test.afterEach(() => expect(said).toEqual([]));

const open = async (page: Page, query = "", dir: "ltr" | "rtl" = "ltr") => {
  await page.goto(`/?example=column-groups${query}`);
  await expect(page.locator('[data-bmesh-row-id="IT-0"]')).toBeVisible();
  if (dir === "rtl") await page.getByLabel("Direction").selectOption("rtl");
};
const column = (page: Page, id: string) =>
  page.locator(`[role="columnheader"][data-bmesh-column-id="${id}"]`);
const group = (page: Page, id: string) => page.locator(`[data-bmesh-column-group="${id}"]`);
const reads = (page: Page) => page.evaluate(() => (window as unknown as { reads: number }).reads);
const scrollBy = (page: Page, by: number) =>
  page.locator(".bmesh-viewport").evaluate((element, x) => void (element.scrollLeft += x), by);

/** Where the headers of the groups are, and those of the columns and the first row that are drawn. */
const measure = (page: Page) =>
  page.evaluate(() => {
    const box = (element: Element) => {
      const { left, right, top, bottom } = element.getBoundingClientRect();
      return { left, right, top, bottom };
    };
    const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
    return {
      groups: all(".bmesh-header-group").map((cell) => {
        const pane = cell.closest(".bmesh-pane, .bmesh-header-main")!;
        return {
          id: cell.dataset.bmeshColumnGroup!,
          from: Number(cell.getAttribute("aria-colindex")),
          span: Number(cell.getAttribute("aria-colspan")),
          ...box(cell),
          label: box(cell.firstElementChild!),
          pane: box(pane),
        };
      }),
      columns: all(".bmesh-header .bmesh-header-cell").map((cell) => ({
        id: cell.dataset.bmeshColumnId!,
        index: Number(cell.getAttribute("aria-colindex")),
        ...box(cell),
      })),
      cells: Object.fromEntries(
        all('[data-bmesh-row-id="IT-0"] [data-bmesh-column-id]').map((cell) => [
          cell.dataset.bmeshColumnId!,
          box(cell).left,
        ]),
      ),
    };
  });

/** Every drawn column stands under the header that spans it, and the body under both. */
const expectAligned = async (page: Page): Promise<void> => {
  await expect(async () => {
    const { groups, columns, cells } = await measure(page);
    expect(columns.length).toBeGreaterThan(5);
    let checked = 0;
    for (const { index, left, right, top, id } of columns) {
      if (cells[id] !== undefined) expect(Math.abs(cells[id] - left), id).toBeLessThan(1.5);
      const over = groups.find(({ from, span }) => index >= from && index < from + span);
      if (over === undefined) continue;
      checked += 1;
      expect(over.left - 1, `${id} under ${over.id}`).toBeLessThanOrEqual(left);
      expect(over.right + 1, `${id} under ${over.id}`).toBeGreaterThanOrEqual(right);
      expect(over.bottom - 1).toBeLessThanOrEqual(top);
      if (index === over.from)
        expect(Math.abs(over.left - left) < 1 || Math.abs(over.right - right) < 1).toBe(true);
    }
    if (groups.length > 0) expect(checked).toBeGreaterThan(4);
  }).toPass({ timeout: 5_000 });
};
/** What the header row of the groups says, for the first ones. */
const headers = async (page: Page, count: number): Promise<string[]> =>
  (await measure(page)).groups.slice(0, count).map(({ id, from, span }) => `${id} ${from}+${span}`);

for (const dir of ["ltr", "rtl"] as const) {
  test(`${dir}: a sideways scroll keeps names over their columns, and in view`, async ({
    page,
  }) => {
    await open(page, "", dir);
    await expectAligned(page);
    expect(await headers(page, 3)).toEqual(["bank 3+3", "ledger 6+2", "2025-Q1 8+3"]);
    const sign = dir === "rtl" ? -1 : 1;
    const start = await reads(page);
    for (const by of [150, 230, 777, 1_200, -400]) {
      await scrollBy(page, by * sign);
      await expectAligned(page);
      await expect(async () => {
        const { groups } = await measure(page);
        const cut = groups.filter(
          ({ left, right, pane }) =>
            Math.min(right, pane.right) - Math.max(left, pane.left) > 20 &&
            (dir === "ltr" ? left < pane.left - 1 : right > pane.right + 1),
        );
        for (const { label, pane, id } of cut) {
          // It starts where the view does, after the padding of the cell.
          const gap = dir === "ltr" ? label.left - pane.left : pane.right - label.right;
          expect(gap, id).toBeGreaterThan(4);
          expect(gap, id).toBeLessThan(12);
        }
        expect(cut.length).toBeLessThanOrEqual(1);
      }).toPass({ timeout: 5_000 });
    }
    expect(await reads(page), "a sideways scroll reads nothing").toBe(start);
  });
}

test("`dir=auto` goes by the text, and by its nearest element", async ({ page }) => {
  await open(page);
  const auto = (text: string) =>
    page.locator(".examples-shell").evaluate((shell, first) => {
      document.documentElement.dir = "rtl";
      shell.setAttribute("dir", "auto");
      shell.querySelector("h1")!.textContent = first;
    }, text);
  await auto("\u05e2\u05de\u05d5\u05d3\u05d5\u05ea");
  await scrollBy(page, -300);
  await expectAligned(page);
  await auto("Columns");
  await scrollBy(page, 300);
  await expectAligned(page);
});

test("a long name ends with an ellipsis inside of its group", async ({ page }) => {
  await open(page);
  const [cell] = await group(page, "2025-Q1").evaluateAll((all) =>
    all.map((element) => {
      const label = element.firstElementChild!;
      return {
        isCut: label.scrollWidth > label.clientWidth,
        overflow: getComputedStyle(label).textOverflow,
        inside: label.getBoundingClientRect().right <= element.getBoundingClientRect().right,
      };
    }),
  );
  expect(cell).toEqual({ isCut: true, overflow: "ellipsis", inside: true });
});

test("pinned columns have the header of their group on both sides", async ({ page }) => {
  await open(page, "&pinned");
  // Checkboxes and Date are at the start, Booked at the end.
  expect(await headers(page, 3)).toEqual(["bank 2+1", "bank 4+2", "ledger 6+1"]);
  expect((await headers(page, 99)).at(-1)).toBe("ledger 41+1");
  await expectAligned(page);
  await scrollBy(page, 900);
  await expectAligned(page);
  const { groups } = await measure(page);
  const last = groups.at(-1)!;
  expect(last.pane.right - last.right).toBeLessThan(1);
});

test("a column dragged over the border of a group splits it, and one dragged back joins it", async ({
  page,
}) => {
  await open(page);
  const drag = async (from: string, to: string, share: number) => {
    const a = (await column(page, from).boundingBox())!;
    const b = (await column(page, to).boundingBox())!;
    await page.mouse.move(a.x + 20, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(a.x + 40, a.y + a.height / 2, { steps: 3 });
    await page.mouse.move(b.x + b.width * share, b.y + b.height / 2, { steps: 5 });
    await page.mouse.up();
  };
  const start = await reads(page);
  await drag("ref", "account", 0.8);
  await expect
    .poll(() => headers(page, 4))
    .toEqual(["bank 3+2", "ledger 5+1", "bank 6+1", "ledger 7+1"]);
  await expectAligned(page);
  await drag("ref", "amount", 0.2);
  await expect.poll(() => headers(page, 2)).toEqual(["bank 3+3", "ledger 6+2"]);
  await expectAligned(page);
  expect(await reads(page)).toBe(start);
});

test("hidden columns narrow their group, and the last one takes the header along", async ({
  page,
}) => {
  await open(page);
  const hide = async (id: string) => {
    await column(page, id).hover();
    await column(page, id).locator("[data-bmesh-column-menu-trigger]").click();
    await page.getByRole("menuitem", { name: /^Hide/ }).click();
    await expect(column(page, id)).toHaveCount(0);
  };
  await hide("account");
  expect(await headers(page, 3)).toEqual(["bank 3+3", "ledger 6+1", "2025-Q1 7+3"]);
  await expectAligned(page);
  await hide("booked");
  await expect(group(page, "ledger")).toHaveCount(0);
  expect(await headers(page, 2)).toEqual(["bank 3+3", "2025-Q1 6+3"]);
  await expectAligned(page);
});

test("the handle at the end of a group resizes its last column, and the group with it", async ({
  page,
}) => {
  await open(page);
  const width = async () => (await group(page, "bank").boundingBox())!.width;
  const before = await width();
  const handle = (await column(page, "amount")
    .locator("[data-bmesh-resize-handle]")
    .boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + 64, handle.y + 4, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => Math.round((await width()) - before)).toBeGreaterThan(50);
  await expectAligned(page);
});

test("density and zoom keep both rows", async ({ page }) => {
  await open(page);
  for (const density of ["compact", "comfortable"]) {
    await page.getByLabel("Density").selectOption(density);
    await expectAligned(page);
    const { groups, columns } = await measure(page);
    expect(groups[0]!.bottom - groups[0]!.top).toBeGreaterThan(15);
    expect(columns[0]!.top).toBeGreaterThanOrEqual(groups[0]!.bottom - 1);
  }
  await page.locator(".examples-grid-frame").evaluate((frame) => {
    frame.style.zoom = "1.25";
  });
  await scrollBy(page, 333);
  await expectAligned(page);
});

test("taking the groups away and back reads nothing, and leaves one header row", async ({
  page,
}) => {
  await open(page);
  const grid = page.locator("[data-bmesh-root]");
  const start = await reads(page);
  await expect(grid).toHaveAttribute("aria-rowcount", "2002");
  await expect(page.locator('[data-bmesh-row-id="IT-0"]')).toHaveAttribute("aria-rowindex", "3");
  await page.getByLabel("Groups").uncheck();
  await expect(page.locator(".bmesh-header-group")).toHaveCount(0);
  await expect(grid).toHaveAttribute("aria-rowcount", "2001");
  await expect(page.locator('[data-bmesh-row-id="IT-0"]')).toHaveAttribute("aria-rowindex", "2");
  await page.getByLabel("Groups").check();
  await expect(page.locator('[data-bmesh-row-id="IT-0"]')).toHaveAttribute("aria-rowindex", "3");
  await expectAligned(page);
  expect(await reads(page)).toBe(start);
});

const active = (page: Page) =>
  page.evaluate(() => {
    const element = document.activeElement as HTMLElement;
    const root = document.querySelector("[data-bmesh-root]")!;
    const { left, right } = element.getBoundingClientRect();
    const pane = element.closest(".bmesh-pane, .bmesh-header-main, .bmesh-viewport");
    const box = pane?.getBoundingClientRect();
    return {
      id: element.dataset.bmeshColumnId?.replace("bmesh:group:", ""),
      isInGrid: root.contains(element),
      inView: box !== undefined && left < box.right - 5 && right > box.left + 5,
      stops: [...root.querySelectorAll<HTMLElement>("*")].filter((e) => e.tabIndex >= 0).length,
    };
  });

test("the keyboard goes between the two rows, with one tab stop (INV-12)", async ({ page }) => {
  await open(page);
  const press = async (key: string, id: string) => {
    await page.keyboard.press(key);
    await expect
      .poll(() => active(page), key)
      .toEqual({ id, isInGrid: true, inView: true, stops: 1 });
  };
  // From the control before the grid: the first stop is a column header, as without groups.
  await page.getByLabel("Groups").focus();
  await press("Tab", "bmesh:selection");
  await press("ArrowRight", "item");
  await press("ArrowUp", "item"); // no group
  await press("ArrowRight", "date");
  await press("ArrowRight", "ref");
  await press("ArrowUp", "bank:0");
  await press("ArrowRight", "ledger:0");
  await press("ArrowDown", "account");
  await press("ArrowDown", "account"); // the cell of the first row
  await press("ArrowUp", "account");
  await press("ArrowUp", "ledger:0");
  await press("End", "2027-Q4:0");
  await press("ArrowDown", "2027-10");
  await expectAligned(page);
  await press("ArrowUp", "2027-Q4:0");
  await press("Home", "bank:0");
  await expectAligned(page);
  // Tab leaves the grid from a group too, and comes back to it.
  await page.keyboard.press("Shift+Tab");
  expect((await active(page)).isInGrid).toBe(false);
  await press("Tab", "bank:0");
  // The first column of the group that is in view, when its start is not.
  await scrollBy(page, 160 - (await page.locator(".bmesh-viewport").evaluate((e) => e.scrollLeft)));
  await press("ArrowDown", "ref");
});

for (const [name, query] of [
  ["with groups", ""],
  ["without groups", "&groups=off"],
] as const) {
  test(`${name}: arrows along the column headers scroll the list, and the header with it`, async ({
    page,
  }) => {
    await open(page, query);
    await column(page, "date").focus();
    for (let i = 0; i < 14; i += 1) await page.keyboard.press("ArrowRight");
    await expect.poll(() => active(page)).toMatchObject({ id: "2025-10", inView: true, stops: 1 });
    await expectAligned(page);
    // Down is the cell under it.
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => active(page)).toMatchObject({ id: "2025-10", inView: true });
    await page.keyboard.press("ArrowUp");
    for (let i = 0; i < 12; i += 1) await page.keyboard.press("ArrowLeft");
    await expect.poll(() => active(page)).toMatchObject({ id: "amount", inView: true });
    await expectAligned(page);
  });

  for (const dir of ["ltr", "rtl"] as const) {
    test(`${name}, ${dir}: a key that scrolls the list before the browser tells of its own scroll`, async ({
      page,
    }) => {
      await open(page, query, dir);
      await expect(column(page, "2025-10")).toHaveCount(1);
      // In one task: the browser scrolls the clipped row to the header, and the grid the list to it.
      await column(page, "2025-10").evaluate(
        (header, sign) => {
          header.focus();
          const place = Number.parseFloat(header.style.insetInlineStart);
          document.querySelector(".bmesh-viewport")!.scrollLeft = place * sign;
        },
        dir === "rtl" ? -1 : 1,
      );
      await expect.poll(() => active(page)).toMatchObject({ id: "2025-10", inView: true });
      await expectAligned(page);
    });
  }
}

test("a click on a group sorts nothing and opens no menu", async ({ page }) => {
  await open(page);
  const start = await reads(page);
  await group(page, "bank").click();
  await expect.poll(async () => (await active(page)).id).toBe("bank:0");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.locator('[aria-sort="ascending"], [aria-sort="descending"]')).toHaveCount(0);
  expect(await reads(page)).toBe(start);
});

for (const [name, query, theme] of [
  ["light", "", "light"],
  ["dark with pinned columns", "&pinned", "dark"],
] as const) {
  test(`axe finds nothing: ${name}`, async ({ page }) => {
    await open(page, query);
    await page.getByLabel("Theme").selectOption(theme);
    await column(page, "ref").focus();
    await page.keyboard.press("ArrowUp");
    const { violations } = await new AxeBuilder({ page }).include("[data-bmesh-root]").analyze();
    expect(exemptBodyScroller(violations)).toEqual([]);
  });
}

test("forced colours and paper have the row and its lines", async ({ page }) => {
  await open(page);
  const line = () =>
    group(page, "bank").evaluate((cell) => {
      const { borderBottomStyle, borderBottomWidth, borderBottomColor } = getComputedStyle(cell);
      const own = getComputedStyle(cell.closest(".bmesh-header")!).backgroundColor;
      return { borderBottomStyle, borderBottomWidth, isSeen: borderBottomColor !== own };
    });
  const drawn = { borderBottomStyle: "solid", borderBottomWidth: "1px", isSeen: true };
  expect(await line()).toEqual(drawn);
  await page.emulateMedia({ forcedColors: "active" });
  expect(await line()).toEqual(drawn);
  await page.emulateMedia({ forcedColors: null, media: "print" });
  await expect(group(page, "bank")).toBeVisible();
  await expectAligned(page);
});

test("the sample of the docs", async ({ page }) => {
  await page.goto("/?example=sample-column-groups");
  await expect(page.getByRole("columnheader", { name: "Bank" })).toHaveAttribute(
    "aria-colspan",
    "3",
  );
  await expect(page.getByRole("columnheader", { name: "Ledger" })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Amount" })).toBeVisible();
});

// ─── A page of its own: groups that come later, a header that sticks to the page, a shadow root ───

type FixtureWindow = { groupsPage: GroupsPage };
const openFixture = async (page: Page, query = "") => {
  await page.setViewportSize({ width: 1000, height: 600 });
  await page.goto(`/tests/fixtures/column-groups.html${query}`);
  await expect(page.locator('[data-bmesh-row-id="r0"]')).toBeVisible();
};
const cell = (page: Page, row: string, id: string) =>
  page.locator(`[data-bmesh-row-id="${row}"] [data-bmesh-column-id="${id}"]`);
const bringGroups = async (page: Page) => {
  await page.evaluate(() => {
    const { groupsPage } = window as unknown as FixtureWindow;
    groupsPage.setGroups(groupsPage.allGroups);
  });
  await expect(page.locator(".bmesh-header-group").first()).toBeVisible();
};
const resizeLine = (page: Page) =>
  page.locator(".bmesh-root").evaluate((root) => root.style.getPropertyValue("--bmesh-resize-x"));

for (const [name, query] of [
  ["without groups", "&groups=off"],
  ["with groups", ""],
] as const) {
  test(`${name}: an editor that is behind the sticky header is not sent by a click elsewhere`, async ({
    page,
  }) => {
    await openFixture(page, `?auto${query}`);
    await cell(page, "r5", "c2").dblclick();
    await page.locator(".bmesh-edit-input").fill("typed");
    // The page scrolls until the cell ends 3 px above the end of the header.
    const box = (selector: string) =>
      page.locator(selector).evaluate((element) => element.getBoundingClientRect().toJSON());
    const cellBox = '[data-bmesh-row-id="r5"] [data-bmesh-column-id="c2"]';
    const by = (await box(cellBox)).bottom - (await box(".bmesh-header")).height + 3;
    await page.evaluate((y) => window.scrollBy(0, y), by);
    await expect(async () => {
      expect((await box(cellBox)).bottom).toBeLessThan((await box(".bmesh-header")).bottom);
    }).toPass();
    await cell(page, "r12", "c4").click();
    await page.waitForTimeout(300); // nothing tells that nothing is sent
    expect(await page.evaluate(() => (window as unknown as FixtureWindow).groupsPage.sent)).toEqual(
      [],
    );
  });
}

for (const [name, query] of [
  ["without groups", "&groups=off"],
  ["with groups", ""],
] as const) {
  test(`${name}: in a shadow root the header follows the \`dir\` of the page, and the nearest one`, async ({
    page,
  }) => {
    await openFixture(page, `?shadow${query}`);
    const inLine = async (left: number) => {
      await page
        .locator(".bmesh-viewport")
        .evaluate((element, x) => void (element.scrollLeft = x), left);
      await expect
        .poll(async () => {
          const [head, body] = [column(page, "c4"), cell(page, "r0", "c4")];
          return Math.abs((await head.boundingBox())!.x - (await body.boundingBox())!.x);
        })
        .toBeLessThan(1.5);
    };
    const inside = page.locator("section");
    await page.evaluate(() => (document.documentElement.dir = "rtl"));
    await inLine(-200);
    await inside.evaluate((element) => element.setAttribute("dir", "ltr"));
    await inLine(200);
    await inside.evaluate((element) => element.removeAttribute("dir"));
    await inLine(-100);
    await page.evaluate(() => (document.documentElement.dir = "ltr"));
    await inLine(100);
    await inside.evaluate((element) => element.setAttribute("dir", "rtl"));
    await inLine(-200);
  });
}

for (const [keys, sorts] of [
  [["End", "ArrowUp"], 0],
  [["End", "Enter", "ArrowUp"], 1],
] as const) {
  test(`${keys.join(", ")} before the last column is drawn: no key is lost`, async ({ page }) => {
    await openFixture(page, "?columns=200");
    await expect(column(page, "c199")).toHaveCount(0);
    await column(page, "c1").focus();
    // All keys in one task, as a page that is busy gets them.
    await page.evaluate((all) => {
      for (const key of all) {
        document.activeElement!.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
        );
      }
    }, keys);
    await expect(column(page, "c199")).toHaveCount(1);
    await page.waitForTimeout(300); // the move that waited has settled
    await expect(column(page, "bmesh:group:g66:0")).toBeFocused();
    await expect(page.locator('[aria-sort="ascending"]')).toHaveCount(sorts);
  });
}

test("groups that come later, into `columnGroups([])`: an open menu, the focus and a resize stay", async ({
  page,
}) => {
  await openFixture(page, "?groups=late");
  await expect(page.locator(".bmesh-header-groups")).toHaveCount(0);
  await expect(cell(page, "r0", "c1").locator("xpath=ancestor::*[@role='row']")).toHaveAttribute(
    "aria-rowindex",
    "2",
  );
  const late = async (act: () => Promise<void>) => {
    await page.reload();
    await expect(page.locator('[data-bmesh-row-id="r0"]')).toBeVisible();
    await act();
    await bringGroups(page);
    await page.waitForTimeout(300); // nothing tells that nothing closes
  };
  await late(() =>
    column(page, "c4").locator(".bmesh-header-cell-controls button").first().click(),
  );
  await expect(page.getByRole("menu")).toHaveCount(1);

  await late(() => column(page, "c4").focus());
  await expect(column(page, "c4")).toBeFocused();

  const width = async () => (await column(page, "c5").boundingBox())!.width;
  await late(async () => {
    const handle = (await column(page, "c5").locator("[data-bmesh-resize-handle]").boundingBox())!;
    await page.mouse.move(handle.x + 2, handle.y + 10);
    await page.mouse.down();
    await page.mouse.move(handle.x + 42, handle.y + 10, { steps: 4 });
  });
  expect(await resizeLine(page)).not.toBe("");
  await page.mouse.up();
  await expect.poll(width).toBe(160);
  expect(await resizeLine(page)).toBe("");
});

test("groups that come to a grid without the option during a resize leave no line over the rows", async ({
  page,
}) => {
  await openFixture(page, "?groups=off");
  const handle = (await column(page, "c5").locator("[data-bmesh-resize-handle]").boundingBox())!;
  await page.mouse.move(handle.x + 2, handle.y + 10);
  await page.mouse.down();
  await page.mouse.move(handle.x + 40, handle.y + 10, { steps: 4 });
  expect(await resizeLine(page)).not.toBe("");
  await bringGroups(page);
  await page.mouse.up();
  await expect.poll(() => resizeLine(page)).toBe("");
});

test("a density sets the height of both header rows, and the variable that of the upper one", async ({
  page,
}) => {
  await openFixture(page, "?density");
  const heights = () =>
    page.evaluate(() =>
      [".bmesh-header-groups", ".bmesh-header-row", ".bmesh-header-group"].map((selector) =>
        Math.round(document.querySelector(selector)!.getBoundingClientRect().height),
      ),
    );
  expect(await heights()).toEqual([40, 40, 40]);
  await page.locator(".bmesh-root").evaluate((root) => {
    root.style.setProperty("--bmesh-header-group-height", "24px");
  });
  expect(await heights()).toEqual([24, 40, 24]);
});
