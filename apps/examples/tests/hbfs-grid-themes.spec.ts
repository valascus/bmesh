import { expect, test, type Page } from "@playwright/test";

test.use({ colorScheme: "light" });

const waitForGrid = async (page: Page): Promise<void> => {
  await page.goto("/?example=basic");
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.waitForFunction(() => "gridApi" in window, undefined, { timeout: 10_000 });
  await expect(page.locator("[data-hbfs-grid-root]")).toBeVisible();
  await expect(page.locator('[data-hbfs-grid-row-id="0"]')).toBeVisible();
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
  await expect(page.locator("[data-hbfs-grid-root]")).toHaveScreenshot(["visual", name]);
};

test("unthemed fallback keeps currency metadata", async ({ page }) => {
  await waitForGrid(page);

  await page.evaluate(() => {
    const shell = document.querySelector(".examples-shell");
    if (!(shell instanceof HTMLElement)) throw new Error("examples shell not found");
    shell.removeAttribute("data-hbfs-grid-theme");
    shell.removeAttribute("data-hbfs-grid-density");
  });

  await expect(page.locator(".examples-shell")).not.toHaveAttribute("data-hbfs-grid-theme", /.+/);
  await expect(page.locator(".examples-shell")).not.toHaveAttribute("data-hbfs-grid-density", /.+/);
  await expect(
    page.locator('[role="columnheader"][data-hbfs-grid-column-id="amount"]'),
  ).toHaveAttribute("data-hbfs-grid-column-type", "currency");
  await expect(
    page.locator(
      '[data-hbfs-grid-row-id="0"] [role="gridcell"][data-hbfs-grid-column-id="amount"]',
    ),
  ).toHaveAttribute("data-hbfs-grid-column-type", "currency");
  await expect(page.locator("[data-hbfs-grid-root]")).toHaveScreenshot([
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
  const actionsHeader = page.locator('[role="columnheader"][data-hbfs-grid-column-id="actions"]');
  await expect(actionsHeader).toBeVisible();
  await page.emulateMedia({ media: "print" });
  await expect(actionsHeader).toBeHidden();
  await expect(page.locator("[data-hbfs-grid-root]")).toHaveScreenshot([
    "visual",
    "print-media.png",
  ]);
});
