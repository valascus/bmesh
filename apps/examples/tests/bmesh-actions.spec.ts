import AxeBuilder from "@axe-core/playwright";
import { exemptBodyScroller } from "./axe-exemption";
import { expect, test } from "@playwright/test";

test("renders row actions and runs a bulk action with no axe violations", async ({ page }) => {
  await page.goto("/?example=actions");

  const firstRow = page.locator("[data-bmesh-row-id]").first();
  await firstRow.locator("[data-bmesh-action-id]").first().waitFor();

  // Select the row by clicking its first (always-visible) cell — clicking the row's geometric
  // centre is unreliable on a wide grid whose centre falls in the horizontally-scrolled region.
  await firstRow.locator('[role="gridcell"]').first().click();
  await expect(page.locator(".bmesh-toolbar-selection")).toContainText(/selected/i);
  await page.locator('[data-bmesh-action-id="writeOff"]').first().click();

  const results = await new AxeBuilder({ page }).include(".bmesh").analyze();
  expect(exemptBodyScroller(results.violations)).toEqual([]);
});

test("T-CP-39 the active cell gets the focus when the bulk bar goes away with it", async ({
  page,
}) => {
  await page.goto("/?example=actions");
  const cell = page.locator("[data-bmesh-row-id]").nth(2).locator('[role="gridcell"]').first();
  await cell.click();
  const clear = page.locator(".bmesh-bulk-clear");
  await clear.focus();
  await page.keyboard.press("Enter");
  await expect(clear).toHaveCount(0);
  await expect(cell).toBeFocused();
  // The keys act there at once.
  await page.keyboard.press("ArrowDown");
  await expect(
    page.locator("[data-bmesh-row-id]").nth(3).locator('[role="gridcell"]').first(),
  ).toBeFocused();
});

// D-22 / §8.17.5: `contextMenuSelection: "preserve"` is the default, so a right-click opens the
// row menu and never changes the selection (E-69: it must not wipe a selection).
test("right-click opens the context menu and preserves the selection", async ({ page }) => {
  await page.goto("/?example=actions");
  const rows = page.locator("[data-bmesh-row-id]");
  const firstRow = rows.first();
  const selectedRow = rows.nth(2);
  await selectedRow.locator('[role="gridcell"]').first().click();
  await expect(selectedRow).toHaveAttribute("aria-selected", "true");

  await firstRow.locator('[role="gridcell"]').first().click({ button: "right" });
  await expect(page.locator("[data-bmesh-context-menu]")).toBeVisible();
  // The right-clicked row is not selected, and the existing selection is untouched.
  await expect(firstRow).not.toHaveAttribute("aria-selected", "true");
  await expect(selectedRow).toHaveAttribute("aria-selected", "true");
});

test("Shift+F10 opens the context menu from the keyboard", async ({ page }) => {
  await page.goto("/?example=actions");
  const firstRow = page.locator("[data-bmesh-row-id]").first();
  await firstRow.locator('[role="gridcell"]').first().click();
  await page.keyboard.press("Shift+F10");
  await expect(page.locator("[data-bmesh-context-menu]")).toBeVisible();
});

test("a requiresConfirm row action opens the confirm dialog and only runs after confirming", async ({
  page,
}) => {
  await page.goto("/?example=actions");
  const firstRow = page.locator("[data-bmesh-row-id]").first();
  await firstRow.locator('[data-bmesh-action-id="escalate"]').first().waitFor();

  const messages: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "info") messages.push(msg.text());
  });

  // Clicking the escalate (requiresConfirm) action must NOT run immediately — it opens the dialog.
  await firstRow.locator('[data-bmesh-action-id="escalate"]').first().click();
  await expect(page.locator("[data-bmesh-confirm-dialog]")).toBeVisible();
  expect(messages.some((m) => /Escalating account/i.test(m))).toBe(false);

  // Confirming runs the action and closes the dialog.
  await page
    .locator("[data-bmesh-confirm-dialog]")
    .getByRole("button", { name: /confirm/i })
    .click();
  await expect(page.locator("[data-bmesh-confirm-dialog]")).toBeHidden();
  await expect.poll(() => messages.some((m) => /Escalating account/i.test(m))).toBe(true);
});

test("cancelling a requiresConfirm action does not run it", async ({ page }) => {
  await page.goto("/?example=actions");
  const firstRow = page.locator("[data-bmesh-row-id]").first();
  await firstRow.locator('[data-bmesh-action-id="escalate"]').first().waitFor();

  const messages: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "info") messages.push(msg.text());
  });

  await firstRow.locator('[data-bmesh-action-id="escalate"]').first().click();
  await expect(page.locator("[data-bmesh-confirm-dialog]")).toBeVisible();
  await page
    .locator("[data-bmesh-confirm-dialog]")
    .getByRole("button", { name: /cancel/i })
    .click();
  await expect(page.locator("[data-bmesh-confirm-dialog]")).toBeHidden();
  expect(messages.some((m) => /Escalating account/i.test(m))).toBe(false);
});

test("a requiresConfirm bulk action asks, says how many rows, and runs only after confirming", async ({
  page,
}) => {
  await page.goto("/?example=actions");
  const messages: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "info") messages.push(msg.text());
  });
  const rows = page.locator("[data-bmesh-row-id]");
  await rows.nth(0).locator('[role="gridcell"]').first().click();
  await rows
    .nth(1)
    .locator('[role="gridcell"]')
    .first()
    .click({ modifiers: ["ControlOrMeta"] });
  const archive = page.locator('[data-bmesh-action-id="archive"]');
  const dialog = page.locator("[data-bmesh-confirm-dialog]");

  await archive.click();
  await expect(dialog).toContainText("Archive: 2 rows selected");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(archive).toBeFocused();
  expect(messages.filter((text) => text.startsWith("Archiving"))).toEqual([]);

  await page.keyboard.press("Enter");
  await expect(dialog).toBeVisible();
  const results = await new AxeBuilder({ page }).include("[data-bmesh-confirm-dialog]").analyze();
  expect(results.violations).toEqual([]);
  await dialog.getByRole("button", { name: "Confirm" }).click();
  await expect(dialog).toBeHidden();
  await expect
    .poll(() => messages.filter((text) => text.startsWith("Archiving")))
    .toEqual(["Archiving 2 rows"]);
});

test("right-clicking a header does not show an empty bmesh context menu (native menu fallback)", async ({
  page,
}) => {
  await page.goto("/?example=actions");
  const header = page.locator('[role="columnheader"][data-bmesh-column-id]').first();
  await header.waitFor();
  await header.click({ button: "right" });
  // The headless context menu renders nothing for header targets; the native menu is left intact,
  // so the bmesh context-menu surface must NOT appear (rather than appearing empty).
  await expect(page.locator("[data-bmesh-context-menu]")).toHaveCount(0);
});

for (const theme of ["light", "dark", "none"] as const) {
  test(`an action that says why it is not available can be read, theme ${theme}`, async ({
    page,
  }) => {
    await page.goto("/?example=actions");
    const button = page.locator(".bmesh-actions-cell button").first();
    await button.waitFor();
    // As `renderRowActions` draws it: not `disabled`, so its words must reach 4.5:1 (WCAG 1.4.3).
    const contrast = await button.evaluate((element, name) => {
      const host = element.closest("[data-bmesh-theme]")!;
      if (name === "none") host.removeAttribute("data-bmesh-theme");
      else host.setAttribute("data-bmesh-theme", name);
      element.setAttribute("aria-disabled", "true");
      const context = document.createElement("canvas").getContext("2d", {
        willReadFrequently: true,
      })!;
      context.fillStyle = "white";
      context.fillRect(0, 0, 1, 1);
      const luminance = (): number => {
        const [r, g, b] = Array.from(context.getImageData(0, 0, 1, 1).data, (byte) => {
          const part = byte / 255;
          return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
      };
      const paint = (color: string): void => {
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
      };
      const around: Element[] = [];
      for (let at: Element | null = element; at !== null; at = at.parentElement) around.unshift(at);
      for (const each of around) paint(getComputedStyle(each).backgroundColor);
      const behind = luminance();
      paint(getComputedStyle(element).color);
      const words = luminance();
      return (Math.max(behind, words) + 0.05) / (Math.min(behind, words) + 0.05);
    }, theme);
    expect(contrast).toBeGreaterThanOrEqual(4.5);
  });
}
