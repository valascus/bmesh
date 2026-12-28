/** The themes beside the CSS that many apps have (review of item 15): a theme keeps its looks there. */
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";

const read = (path: string): string =>
  readFileSync(new URL(`../../../packages/${path}`, import.meta.url), "utf8");
const theme = (file: string): string =>
  read(`themes/src/${file}`).replace('@import "./rules.css";', () => read("themes/src/rules.css"));
const structural = read("react/src/styles.css");
const themes = ["tokens.css", "light.css", "dark.css"].map(theme).join("\n");
const bmesh = `${structural}\n${themes}`;

const reset = "* { margin: 0; padding: 0; box-sizing: border-box }";
/** The lines of Tailwind 3's preflight that touch a grid; its build puts them outside a layer. */
const tailwind3 = `*, ::before, ::after { box-sizing: border-box; border-width: 0; border-style: solid; border-color: #e5e7eb }
button { font-family: inherit; font-size: 100%; color: inherit; margin: 0; padding: 0; background-color: transparent; background-image: none }`;
/** The same of Tailwind 4, which has it in \`base\`. */
const tailwind4 = `@layer theme, base, components, utilities;
@layer base {
  *, ::after, ::before { box-sizing: border-box; margin: 0; padding: 0; border: 0 solid }
  button { font: inherit; color: inherit; background-color: transparent; border-radius: 0 }
}`;

/** The page with these stylesheets only, in this order. */
const open = async (page: Page, sheets: readonly string[]): Promise<void> => {
  await page.goto("/?example=sticky-pinned");
  await expect(page.locator('[data-bmesh-row-id="1"]')).toBeVisible();
  await page.evaluate((list) => {
    for (const old of document.querySelectorAll("style, link[rel=stylesheet]")) old.remove();
    for (const text of [...list, "* { transition: none !important }"]) {
      const style = document.createElement("style");
      style.textContent = text;
      document.head.append(style);
    }
  }, sheets);
};

const expectLooks = async (page: Page): Promise<void> => {
  const cell = page.locator('[data-bmesh-row-id="1"] [data-bmesh-column-id="account"]');
  await expect.soft(cell).toHaveCSS("padding", "4px 8px");
  await expect.soft(cell).toHaveCSS("border-right", "1px solid rgb(237, 240, 243)");
  await expect
    .soft(page.locator('[data-bmesh-row-id="1"]'))
    .toHaveCSS("border-bottom", "1px solid rgb(229, 233, 238)");
  await expect.soft(page.locator(".bmesh").first()).toHaveCSS("border-top-width", "1px");
};

for (const [name, sheets] of [
  ["no CSS of the app", [bmesh]],
  ["a reset for `*` before the themes", [reset, bmesh]],
  ["the preflight of Tailwind 3 before the themes", [tailwind3, bmesh]],
  ["Tailwind 4 before the themes", [tailwind4, bmesh]],
  ["Tailwind 4 after the themes, imported from JS", [bmesh, tailwind4]],
  [
    "the recipe of the docs for Tailwind 4, with the structural styles from JS",
    [structural, `@layer theme, base, bmesh, components, utilities;\n${tailwind4}\n${themes}`],
  ],
] as const) {
  test(`cells keep padding and lines beside ${name}`, async ({ page }) => {
    await open(page, sheets);
    await expectLooks(page);
  });
}

test("a background of the app for rows leaves the hovered and the selected row their colours", async ({
  page,
}) => {
  await open(page, [bmesh, ".bmesh-row { background: pink }"]);
  const row = page.locator('[data-bmesh-row-id="1"]');
  await expect.soft(row).toHaveCSS("background-color", "rgb(255, 192, 203)");
  await row.hover();
  await expect.soft(row).toHaveCSS("background-color", "rgb(242, 248, 249)");
  await row.evaluate((element) => element.classList.add("bmesh-row-selected"));
  await page.mouse.move(0, 0);
  await expect.soft(row).toHaveCSS("background-color", "rgb(220, 239, 242)");
});

/** The theming page's recipe: the themes in the layer `bmesh`, below the utilities of Tailwind. */
const recipe = `@layer theme, base, bmesh-structural-fallback, bmesh, components, utilities;
@import url("/bmesh-css/tokens.css") layer(bmesh);
@import url("/bmesh-css/light.css") layer(bmesh);
@layer base {
  *, ::after, ::before { box-sizing: border-box; margin: 0; padding: 0; border: 0 solid }
}
@layer utilities { .bmesh-row { background-color: pink } }`;

for (const [name, sheets] of [
  ["from JS before the app's CSS", [structural, recipe]],
  ["after the app's CSS", [recipe, structural]],
] as const) {
  test(`utilities win over themes in the layer, with the structural styles ${name}`, async ({
    page,
  }) => {
    await page.route("**/bmesh-css/*", (route) =>
      route.fulfill({
        contentType: "text/css",
        body: read(`themes/src/${route.request().url().split("/").pop()!}`),
      }),
    );
    await open(page, sheets);
    await expectLooks(page);
    const row = page.locator('[data-bmesh-row-id="1"]');
    await expect.soft(row).toHaveCSS("background-color", "rgb(255, 192, 203)");
    await row.evaluate((element) => element.classList.add("bmesh-row-selected"));
    for (const pane of [".bmesh-pane-start", ".bmesh-pane-end"]) {
      await expect.soft(row.locator(pane)).toHaveCSS("background-image", /linear-gradient/);
      await expect.soft(row.locator(pane)).toHaveCSS("background-color", "rgb(255, 192, 203)");
    }
  });
}

test("a reset of the app that clears backgrounds leaves the pinned panes opaque", async ({
  page,
}) => {
  await open(page, ["* { background-color: transparent }", bmesh]);
  const row = page.locator('[data-bmesh-row-id="1"]');
  // The colour of the row, which is an odd one with a stripe.
  await expect(row.locator(".bmesh-pane-start")).toHaveCSS(
    "background-color",
    "rgb(247, 249, 251)",
  );
});
