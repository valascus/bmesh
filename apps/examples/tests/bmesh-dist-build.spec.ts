/**
 * The built packages in a Vite production build. Its CSS minifier rewrites what its target (Chrome 111 by
 * default) does not know, such as `:dir(rtl)`, which becomes a list of languages: then a grid that runs right to
 * left moved its header the wrong way, and no test on a dev server saw it.
 */
import { expect, test, type Page } from "@playwright/test";

const open = async (page: Page, query: string) => {
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.goto(`/?example=${query}`);
  await expect(page.locator(".bmesh-row").first()).toBeVisible();
};
const direction = (page: Page, dir: "ltr" | "rtl") =>
  page.getByLabel("Direction").selectOption(dir);
const scrollTo = (page: Page, left: number) =>
  page.locator(".bmesh-viewport").evaluate((element, x) => void (element.scrollLeft = x), left);

/** How far, at most, a column header stands from the cells of its column. */
const expectHeaderOverCells = async (page: Page, drawn = 5): Promise<void> => {
  await expect(async () => {
    const apart = await page.evaluate(() => {
      const row = document.querySelector(".bmesh-row")!;
      return [...document.querySelectorAll<HTMLElement>("[data-bmesh-reorder-zone]")].flatMap(
        (header) => {
          const id = CSS.escape(header.dataset.bmeshColumnId!);
          const cell = row.querySelector(`[data-bmesh-column-id="${id}"]`);
          if (cell === null) return [];
          return Math.abs(header.getBoundingClientRect().left - cell.getBoundingClientRect().left);
        },
      );
    });
    expect(apart.length).toBeGreaterThanOrEqual(drawn);
    expect(Math.max(...apart)).toBeLessThan(1.5);
  }).toPass({ timeout: 5_000 });
};

for (const [name, query] of [
  ["without groups", "column-groups&groups=off"],
  ["with groups", "column-groups"],
  ["with groups and pinned columns", "column-groups&pinned"],
] as const) {
  test(`right to left, ${name}: the header goes with the body`, async ({ page }) => {
    await open(page, query);
    await direction(page, "rtl");
    for (const left of [-200, -900, -40]) {
      await scrollTo(page, left);
      await expectHeaderOverCells(page);
    }
    if (query.endsWith("off")) return;
    // The name of a group that starts out of view stands where the view starts, which is on the right.
    await scrollTo(page, -900);
    await expect(async () => {
      const gaps = await page.evaluate(() => {
        const pane = document.querySelector(".bmesh-header-main")!.getBoundingClientRect();
        return [...document.querySelectorAll(".bmesh-header-main .bmesh-header-group")].flatMap(
          (cell) => {
            const { left, right } = cell.getBoundingClientRect();
            if (right <= pane.right + 1 || left > pane.right - 20) return [];
            return pane.right - cell.firstElementChild!.getBoundingClientRect().right;
          },
        );
      });
      expect(gaps).toHaveLength(1);
      expect(gaps[0]).toBeGreaterThan(4);
      expect(gaps[0]).toBeLessThan(12);
    }).toPass({ timeout: 5_000 });
  });
}

test("the direction changes after a scroll, on any element above the grid", async ({ page }) => {
  await open(page, "column-groups");
  await scrollTo(page, 300);
  await expectHeaderOverCells(page);
  await direction(page, "rtl");
  await scrollTo(page, -300);
  await expectHeaderOverCells(page);
  // The nearest `dir` counts: left to right in a page that runs right to left, and then none of its own.
  await page.evaluate(() => (document.documentElement.dir = "rtl"));
  await direction(page, "ltr");
  await scrollTo(page, 300);
  await expectHeaderOverCells(page);
  await page.locator(".examples-shell").evaluate((shell) => shell.removeAttribute("dir"));
  await scrollTo(page, -300);
  await expectHeaderOverCells(page);
  await page.evaluate(() => (document.documentElement.dir = ""));
  await scrollTo(page, 300);
  await expectHeaderOverCells(page);
});

test("right to left: pinned rows, the edge of a pinned pane and a closed chevron", async ({
  page,
}) => {
  await open(page, "sticky-pinned");
  await page.setViewportSize({ width: 420, height: 900 });
  await direction(page, "rtl");
  await scrollTo(page, -60);
  await expect(async () => {
    const lefts = await page.evaluate(() => {
      const strips = [".bmesh-row", ".bmesh-pinned-top", ".bmesh-pinned-bottom"];
      const id = document
        .querySelector(".bmesh-row .bmesh-row-inner [data-bmesh-column-id]")!
        .getAttribute("data-bmesh-column-id");
      return strips.map((strip) =>
        Math.round(
          document
            .querySelector(`${strip} .bmesh-row-inner [data-bmesh-column-id="${id}"]`)!
            .getBoundingClientRect().left,
        ),
      );
    });
    expect(new Set(lefts).size).toBe(1);
  }).toPass({ timeout: 5_000 });

  // The line stands where the scrolled columns go under the pane.
  await open(page, "column-groups&pinned");
  const edge = page.locator(".bmesh-row .bmesh-pane-end").first();
  await page.locator(".bmesh-root").evaluate((root) => {
    root.setAttribute("data-look-lines", "horizontal");
  });
  await expect(edge).toHaveCSS("box-shadow", /-1px 0px 0px 0px/);
  await direction(page, "rtl");
  await expect(edge).toHaveCSS("box-shadow", /[^-]1px 0px 0px 0px/);

  await page.goto("/?example=sample-grouped");
  const chevron = page
    .locator('[data-bmesh-group-toggle][aria-expanded="false"] > [aria-hidden]')
    .first();
  await expect(chevron).toHaveCSS("transform", "none");
  await page.evaluate(() => (document.documentElement.dir = "rtl"));
  await expect(chevron).toHaveCSS("transform", "matrix(-1, 0, 0, 1, 0, 0)");
});

test("the menu of a row stands at the edge of its button that the text starts from", async ({
  page,
}) => {
  await open(page, "items");
  for (const dir of ["ltr", "rtl"] as const) {
    await page.evaluate((to) => {
      for (const element of document.querySelectorAll("[dir]")) element.removeAttribute("dir");
      document.documentElement.dir = to;
    }, dir);
    const button = page.locator(".bmesh-row .bmesh-actions-kebab").first();
    await button.scrollIntoViewIfNeeded();
    await button.click();
    const menu = page.locator(".bmesh-actions-kebab-menu");
    await expect(menu.getByRole("menuitem").first()).toHaveCSS("direction", dir);
    await expect(async () => {
      const [own, at] = [(await menu.boundingBox())!, (await button.boundingBox())!];
      // One of its sides is that of the button: which one, the room decides (`flip-inline`).
      const sides = [own.x - at.x, own.x + own.width - at.x - at.width].map(Math.abs);
      expect(Math.min(...sides)).toBeLessThan(2);
      expect(own.x).toBeGreaterThanOrEqual(0);
      expect(own.x + own.width).toBeLessThanOrEqual(1100);
    }).toPass({ timeout: 5_000 });
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
  }
});

for (const [name, query] of [
  ["without groups", "column-groups&groups=off"],
  ["with groups", "column-groups"],
] as const) {
  test(`right to left from outside of a shadow root, ${name}`, async ({ page }) => {
    await open(page, query);
    // The page as it is, with its built styles, moves into a shadow root.
    await page.evaluate(async () => {
      const host = document.createElement("div");
      document.body.append(host);
      const root = host.attachShadow({ mode: "open" });
      const css = await Promise.all(
        [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].map(
          async (link) => (await fetch(link.href)).text(),
        ),
      );
      if (css.length === 0) throw new Error("no built styles");
      const style = document.createElement("style");
      style.textContent = css.join("\n");
      root.append(style, document.getElementById("app")!);
      for (const link of document.querySelectorAll('link[rel="stylesheet"]')) link.remove();
      root.querySelector(".examples-shell")!.removeAttribute("dir");
      document.documentElement.dir = "rtl";
    });
    const apart = () =>
      page.locator(".bmesh-root").evaluate((grid) => {
        const [header, cell] = [".bmesh-header", '[data-bmesh-row-id="IT-0"]'].map((row) =>
          grid.querySelector(`${row} [data-bmesh-column-id="account"]`)!.getBoundingClientRect(),
        );
        return Math.abs(header!.left - cell!.left);
      });
    await expect(page.locator(".bmesh-viewport")).toHaveCSS("direction", "rtl");
    await scrollTo(page, -200);
    await expect.poll(apart).toBeLessThan(1.5);
    // The nearest one counts.
    await page.locator(".examples-shell").evaluate((shell) => shell.setAttribute("dir", "ltr"));
    await scrollTo(page, 200);
    await expect.poll(apart).toBeLessThan(1.5);
  });
}

test("forced colours keep the lines of the groups", async ({ page }) => {
  await open(page, "column-groups");
  await page.emulateMedia({ forcedColors: "active" });
  const line = await page
    .locator(".bmesh-header-group")
    .first()
    .evaluate((cell) => {
      const { borderBottomStyle, borderBottomWidth, borderBottomColor } = getComputedStyle(cell);
      const { backgroundColor } = getComputedStyle(cell.closest(".bmesh")!);
      return [borderBottomStyle, borderBottomWidth, borderBottomColor !== backgroundColor];
    });
  expect(line).toEqual(["solid", "1px", true]);
});
