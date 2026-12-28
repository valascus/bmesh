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
