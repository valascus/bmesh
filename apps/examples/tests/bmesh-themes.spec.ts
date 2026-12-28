import { expect, test, type Page } from "@playwright/test";

test.use({ colorScheme: "light" });

const waitForGrid = async (page: Page): Promise<void> => {
  await page.goto("/?example=basic");
  // The list of the examples grows, and the grid gets the height that is left. The images need one size.
  await page.addStyleTag({
    content: ".examples-nav { block-size: 190.359375px; flex: none; overflow: hidden }",
  });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.waitForFunction(() => "gridApi" in window, undefined, { timeout: 10_000 });
  await expect(page.locator("[data-bmesh-root]")).toBeVisible();
  await expect(page.locator('[data-bmesh-row-id="0"]')).toBeVisible();
};

const selectTheme = async (
  page: Page,
  options: {
    theme: "light" | "dark";
    density: "normal" | "compact" | "comfortable";
    direction: "ltr" | "rtl";
  },
): Promise<void> => {
  await page.getByLabel("Theme").selectOption(options.theme);
  await page.getByLabel("Density").selectOption(options.density);
  await page.getByLabel("Direction").selectOption(options.direction);
};

const expectThemeScreenshot = async (
  page: Page,
  name: string,
  options: {
    theme: "light" | "dark";
    density: "normal" | "compact" | "comfortable";
    direction: "ltr" | "rtl";
  },
): Promise<void> => {
  await waitForGrid(page);
  await selectTheme(page, options);
  await expect(page.locator("[data-bmesh-root]")).toHaveScreenshot(["visual", name]);
};

test("unthemed fallback keeps currency metadata", async ({ page }) => {
  await waitForGrid(page);

  await page.evaluate(() => {
    const shell = document.querySelector(".examples-shell");
    if (!(shell instanceof HTMLElement)) throw new Error("examples shell not found");
    shell.removeAttribute("data-bmesh-theme");
    shell.removeAttribute("data-bmesh-density");
  });

  await expect(page.locator(".examples-shell")).not.toHaveAttribute("data-bmesh-theme", /.+/);
  await expect(page.locator(".examples-shell")).not.toHaveAttribute("data-bmesh-density", /.+/);
  await expect(
    page.locator('[role="columnheader"][data-bmesh-column-id="amount"]'),
  ).toHaveAttribute("data-bmesh-column-type", "currency");
  await expect(
    page.locator('[data-bmesh-row-id="0"] [role="gridcell"][data-bmesh-column-id="amount"]'),
  ).toHaveAttribute("data-bmesh-column-type", "currency");
  await expect(page.locator("[data-bmesh-root]")).toHaveScreenshot([
    "visual",
    "unthemed-fallback.png",
  ]);
});

test("light normal ltr theme screenshot", async ({ page }) => {
  await expectThemeScreenshot(page, "light-normal-ltr.png", {
    theme: "light",
    density: "normal",
    direction: "ltr",
  });
});

test("dark normal ltr theme screenshot", async ({ page }) => {
  await expectThemeScreenshot(page, "dark-normal-ltr.png", {
    theme: "dark",
    density: "normal",
    direction: "ltr",
  });
});

test("light compact ltr theme screenshot", async ({ page }) => {
  await expectThemeScreenshot(page, "light-compact-ltr.png", {
    theme: "light",
    density: "compact",
    direction: "ltr",
  });
});

test("dark comfortable ltr theme screenshot", async ({ page }) => {
  await expectThemeScreenshot(page, "dark-comfortable-ltr.png", {
    theme: "dark",
    density: "comfortable",
    direction: "ltr",
  });
});

test("light normal rtl theme screenshot", async ({ page }) => {
  await expectThemeScreenshot(page, "light-normal-rtl.png", {
    theme: "light",
    density: "normal",
    direction: "rtl",
  });
});

test("print media theme screenshot", async ({ page }) => {
  await waitForGrid(page);
  await selectTheme(page, { theme: "light", density: "normal", direction: "ltr" });
  const actionsHeader = page.locator('[role="columnheader"][data-bmesh-column-id="actions"]');
  await expect(actionsHeader).toBeVisible();
  await page.emulateMedia({ media: "print" });
  await expect(actionsHeader).toBeHidden();
  await expect(page.locator("[data-bmesh-root]")).toHaveScreenshot(["visual", "print-media.png"]);
});

// The themes are in `@layer bmesh` and the structural styles of the grid mostly are not, so a rule of those
// would win over the theme whatever its specificity. The pictures above show no selected row.
for (const theme of ["light", "dark"] as const) {
  test(`${theme} tints every pane of a selected row over the structural styles`, async ({
    page,
  }) => {
    await waitForGrid(page);
    await selectTheme(page, { theme, density: "normal", direction: "ltr" });
    const row = page.locator('[data-bmesh-row-id="0"]');
    await row.evaluate((element) => {
      element.classList.add("bmesh-row-selected");
    });
    for (const pane of [".bmesh-pane-start", ".bmesh-pane-end"]) {
      await expect(row.locator(pane)).toHaveCSS("background-image", /linear-gradient/);
    }
  });
}
