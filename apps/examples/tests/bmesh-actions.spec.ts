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
