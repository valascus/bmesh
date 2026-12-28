/** The looks that the themes give the parts of `@bmesh/base-ui` around the grid. */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";

const cell = (page: Page, rowId: string, columnId: string) =>
  page.locator(`[data-bmesh-row-id="${rowId}"] [data-bmesh-column-id="${columnId}"]`);
const bar = (page: Page) => page.locator(".bmesh-bulk-toolbar");
const banner = (page: Page) => page.locator(".bmesh-select-all-banner");
const dialog = (page: Page) => page.locator("[data-bmesh-confirm-dialog]");
const popover = (page: Page) => page.locator("[data-bmesh-column-filter-popover]");
/** By its id: behind the dialog the bar has no roles. */
const archive = (page: Page) => bar(page).locator('[data-bmesh-action-id="archive"]');
const css = (part: Locator, name: string) =>
  part.evaluate((element, key) => getComputedStyle(element).getPropertyValue(key), name);

/** The theme on `<html>`, where what opens in `<body>` takes it too. */
const open = async (page: Page, theme: "light" | "dark" = "light") => {
  await page.goto("/?example=batteries-basic");
  await expect(cell(page, "1", "account")).toBeVisible();
  await page.getByLabel("Theme").selectOption(theme);
  await page.evaluate((name) => {
    document.documentElement.dataset["bmeshTheme"] = name;
  }, theme);
};
const tick = (page: Page, rowId: string) => cell(page, rowId, "bmesh:selection").click();

const expectNoViolations = async (page: Page, part: string) => {
  const { violations, passes } = await new AxeBuilder({ page }).include(part).analyze();
  expect(violations.map(({ id, nodes }) => [id, nodes.map(({ html }) => html)])).toEqual([]);
  expect(passes.map(({ id }) => id)).toContain("color-contrast");
};

for (const [theme, surface] of [
  ["light", "rgb(255, 255, 255)"],
  ["dark", "rgb(23, 27, 32)"],
] as const) {
  test(`${theme}: bar, dialog, chips, popover and export menu have a face and enough contrast`, async ({
    page,
  }) => {
    await open(page, theme);
    await tick(page, "1");
    await expectNoViolations(page, ".bmesh-selection-room");

    await archive(page).click();
    await expect(dialog(page)).toHaveCSS("background-color", surface);
    await expect(dialog(page)).toHaveCSS("font-size", "13px");
    await expectNoViolations(page, "[data-bmesh-confirm-dialog]");
    const [no, yes] = [
      dialog(page).getByRole("button", { name: "Cancel" }),
      dialog(page).getByRole("button", { name: "Confirm" }),
    ];
    await expect(no).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    expect(await css(yes, "background-color")).toBe(await css(archive(page), "background-color"));
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "Export", exact: true }).click();
    await expect(page.locator("[data-bmesh-export-menu]")).toHaveCSS("background-color", surface);
    await expectNoViolations(page, "[data-bmesh-export-menu]");
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "Filter: Account" }).click();
    await expect(popover(page)).toHaveCSS("background-color", surface);
    await expect(popover(page)).toHaveCSS("color-scheme", theme);
    await expectNoViolations(page, "[data-bmesh-column-filter-popover]");
    await popover(page).getByRole("textbox").fill("Account 000007");
    await expect(page.locator(".bmesh-filter-chip")).toBeVisible();
    await expectNoViolations(page, ".bmesh-filter-chip-bar");
  });
}

test("the bar and the banner are one line: one colour, one font, as high as their room", async ({
  page,
}) => {
  await open(page);
  await tick(page, "1");
  const room = (await page.locator(".bmesh-selection-room").boundingBox())!;
  for (const part of [bar(page), banner(page)]) {
    const box = (await part.boundingBox())!;
    expect([box.y, box.height]).toEqual([room.y, room.height]);
  }
  for (const name of ["background-color", "font-family", "font-size"]) {
    expect(await css(banner(page), name)).toBe(await css(bar(page), name));
  }
  expect(await css(bar(page), "font-family")).toBe(
    await css(page.locator(".bmesh").first(), "font-family"),
  );
});

test("a button with the focus of the keyboard has a ring", async ({ page }) => {
  await open(page);
  await tick(page, "1");
  await bar(page).locator(".bmesh-bulk-clear").focus();
  await page.keyboard.press("Shift+Tab");
  await expect(archive(page)).toBeFocused();
  await expect(archive(page)).toHaveCSS("outline", "2px solid rgb(24, 32, 42)");
  await page.keyboard.press("Enter");
  const no = dialog(page).getByRole("button", { name: "Cancel" });
  await expect(no).toBeFocused();
  await expect(no).toHaveCSS("outline", "2px solid rgb(24, 32, 42)");
});

test("a class of the app wins", async ({ page }) => {
  await open(page);
  await page.addStyleTag({
    content: `.bmesh-bulk-toolbar, .bmesh-bulk-clear, [data-bmesh-confirm-dialog] { background: pink }
.bmesh-cell-tone-danger { background: gold }`,
  });
  await tick(page, "1");
  await expect(bar(page)).toHaveCSS("background-color", "rgb(255, 192, 203)");
  await expect(bar(page).locator(".bmesh-bulk-clear")).toHaveCSS(
    "background-color",
    "rgb(255, 192, 203)",
  );
  await expect(archive(page)).toHaveCSS("background-color", "rgb(255, 215, 0)");
  await archive(page).click();
  await expect(dialog(page)).toHaveCSS("background-color", "rgb(255, 192, 203)");
});

test("the dialog fits a small window at 200% and keeps both buttons in reach", async ({ page }) => {
  await open(page);
  await tick(page, "1");
  await archive(page).click();
  await expect(dialog(page)).toBeVisible();
  await page.setViewportSize({ width: 320, height: 256 });
  const box = (await dialog(page).boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(320);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(256);
  await dialog(page).getByRole("button", { name: "Confirm" }).click();
  await expect(dialog(page)).toHaveCount(0);
});

test("without the attribute of a theme the bar has no face", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    for (const element of document.querySelectorAll("[data-bmesh-theme]")) {
      element.removeAttribute("data-bmesh-theme");
    }
  });
  await tick(page, "1");
  await expect(bar(page)).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(bar(page)).toHaveCSS("display", "block");
});

/** As the samples have it: the theme on a `<div>` around the grid, and none on `<html>`. */
const openInDiv = async (page: Page) => {
  await page.goto("/?example=batteries-basic");
  await expect(cell(page, "1", "account")).toBeVisible();
  await page.getByLabel("Theme").selectOption("dark");
};
const DARK = "rgb(23, 27, 32)";
const DANGER = "rgb(53, 29, 32)";

test("a dark `<div>` around the grid: dialog, menus and popover are dark, and danger has its colour", async ({
  page,
}) => {
  await openInDiv(page);
  await page.getByLabel("Density").selectOption("compact");
  await tick(page, "1");
  await archive(page).click();
  await expect(dialog(page)).toHaveCSS("background-color", DARK);
  await expect(dialog(page)).toHaveCSS("font-size", "12px");
  const yes = dialog(page).getByRole("button", { name: "Confirm" });
  await expect(yes).toHaveCSS("background-color", DANGER);
  await expect(yes).toHaveCSS("color", "rgb(255, 184, 178)");
  await expect(page.locator("[data-bmesh-confirm-backdrop]")).toHaveCSS(
    "background-color",
    "rgba(0, 0, 0, 0.55)",
  );
  await expectNoViolations(page, "[data-bmesh-confirm-dialog]");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Column menu: Account" }).click();
  const menu = page.locator("[data-bmesh-column-menu]");
  await expect(menu).toHaveCSS("background-color", DARK);
  await menu.getByRole("menuitem", { name: /^Add a column/ }).click();
  await expect(menu).toHaveCount(2);
  await expect(menu.nth(1)).toHaveCSS("background-color", DARK);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  await cell(page, "2", "account").click({ button: "right" });
  await expect(page.locator("[data-bmesh-context-menu]")).toHaveCSS("background-color", DARK);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await expect(page.locator("[data-bmesh-export-menu]")).toHaveCSS("background-color", DARK);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Filter: Account" }).click();
  await expect(popover(page)).toHaveCSS("background-color", DARK);
});

test("the dialog takes the theme also while no row matches", async ({ page }) => {
  await openInDiv(page);
  await tick(page, "1");
  await page.getByRole("button", { name: "Filter: Account" }).click();
  await popover(page).getByRole("textbox").fill("nothing");
  const clear = page.getByRole("button", { name: "Clear filters" });
  await expect(clear).toHaveCSS("background-color", DARK);
  await page.keyboard.press("Escape");
  await archive(page).click();
  await expect(dialog(page)).toHaveCSS("background-color", DARK);
});

test("a menu that is open keeps its theme; the next one has the new theme", async ({ page }) => {
  await openInDiv(page);
  const trigger = page.getByRole("button", { name: "Column menu: Account" });
  const menu = page.locator("[data-bmesh-column-menu]");
  await trigger.click();
  await expect(menu).toHaveCSS("background-color", DARK);
  await page.locator(".examples-shell").evaluate((element) => {
    element.setAttribute("data-bmesh-theme", "light");
  });
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await trigger.click();
  await expect(menu).toHaveCSS("background-color", "rgb(255, 255, 255)");
});

test("a theme of one's own reaches the popups by the attribute, not by a class", async ({
  page,
}) => {
  await openInDiv(page);
  await page.addStyleTag({
    content: `[data-bmesh-theme="mine"] { --bmesh-color-surface: rgb(1, 2, 3); --bmesh-color-text: white }
.brand { --bmesh-color-border: rgb(4, 5, 6) }`,
  });
  await page.locator(".examples-shell").evaluate((element) => {
    element.setAttribute("data-bmesh-theme", "mine");
    element.classList.add("brand");
  });
  await expect(page.locator(".bmesh").first()).toHaveCSS("border-top-color", "rgb(4, 5, 6)");
  await tick(page, "1");
  await archive(page).click();
  await expect(dialog(page)).toHaveCSS("background-color", "rgb(1, 2, 3)");
  // What theming.md says of a class.
  await expect(dialog(page)).not.toHaveCSS("border-top-color", "rgb(4, 5, 6)");
});

test("the export menu opens in the direction of its button", async ({ page }) => {
  await openInDiv(page);
  await page.getByLabel("Direction").selectOption("rtl");
  const button = page.getByRole("button", { name: "Export", exact: true });
  await button.click();
  const menu = page.locator("[data-bmesh-export-menu]");
  await expect(menu).toHaveCSS("direction", "rtl");
  await expect
    .poll(async () => {
      const [own, list] = [(await button.boundingBox())!, (await menu.boundingBox())!];
      return Math.abs(own.x + own.width - list.x - list.width);
    })
    .toBeLessThan(2);
});
