import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("renders row actions and runs a bulk action with no axe violations", async ({ page }) => {
  await page.goto("/?example=actions");

  const firstRow = page.locator("[data-hbfs-grid-row-id]").first();
  await firstRow.locator("[data-hbfs-grid-action-id]").first().waitFor();

  // Select the row by clicking its first (always-visible) cell — clicking the row's geometric
  // centre is unreliable on a wide grid whose centre falls in the horizontally-scrolled region.
  await firstRow.locator('[role="gridcell"]').first().click();
  await expect(page.locator(".hbfs-grid-toolbar-selection")).toContainText(/selected/i);
  await page.locator('[data-hbfs-grid-action-id="writeOff"]').first().click();

  const results = await new AxeBuilder({ page }).include(".hbfs-grid").analyze();
  expect(results.violations).toEqual([]);
});

test("right-click opens the context menu and selects the row", async ({ page }) => {
  await page.goto("/?example=actions");
  const firstRow = page.locator("[data-hbfs-grid-row-id]").first();
  await firstRow.locator('[role="gridcell"]').first().click({ button: "right" });
  await expect(page.locator("[data-hbfs-grid-context-menu]")).toBeVisible();
  await expect(firstRow).toHaveAttribute("aria-selected", "true");
});

test("Shift+F10 opens the context menu from the keyboard", async ({ page }) => {
  await page.goto("/?example=actions");
  const firstRow = page.locator("[data-hbfs-grid-row-id]").first();
  await firstRow.locator('[role="gridcell"]').first().click();
  await page.keyboard.press("Shift+F10");
  await expect(page.locator("[data-hbfs-grid-context-menu]")).toBeVisible();
});

test("a requiresConfirm row action opens the confirm dialog and only runs after confirming", async ({
  page,
}) => {
  await page.goto("/?example=actions");
  const firstRow = page.locator("[data-hbfs-grid-row-id]").first();
  await firstRow.locator('[data-hbfs-grid-action-id="escalate"]').first().waitFor();

  const messages: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "info") messages.push(msg.text());
  });

  // Clicking the escalate (requiresConfirm) action must NOT run immediately — it opens the dialog.
  await firstRow.locator('[data-hbfs-grid-action-id="escalate"]').first().click();
  await expect(page.locator("[data-hbfs-grid-confirm-dialog]")).toBeVisible();
  expect(messages.some((m) => /Escalating account/i.test(m))).toBe(false);

  // Confirming runs the action and closes the dialog.
  await page
    .locator("[data-hbfs-grid-confirm-dialog]")
    .getByRole("button", { name: /confirm/i })
    .click();
  await expect(page.locator("[data-hbfs-grid-confirm-dialog]")).toBeHidden();
  await expect.poll(() => messages.some((m) => /Escalating account/i.test(m))).toBe(true);
});

test("cancelling a requiresConfirm action does not run it", async ({ page }) => {
  await page.goto("/?example=actions");
  const firstRow = page.locator("[data-hbfs-grid-row-id]").first();
  await firstRow.locator('[data-hbfs-grid-action-id="escalate"]').first().waitFor();

  const messages: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "info") messages.push(msg.text());
  });

  await firstRow.locator('[data-hbfs-grid-action-id="escalate"]').first().click();
  await expect(page.locator("[data-hbfs-grid-confirm-dialog]")).toBeVisible();
  await page
    .locator("[data-hbfs-grid-confirm-dialog]")
    .getByRole("button", { name: /cancel/i })
    .click();
  await expect(page.locator("[data-hbfs-grid-confirm-dialog]")).toBeHidden();
  expect(messages.some((m) => /Escalating account/i.test(m))).toBe(false);
});

test("right-clicking a header does not show an empty hbfs-grid context menu (native menu fallback)", async ({
  page,
}) => {
  await page.goto("/?example=actions");
  const header = page.locator('[role="columnheader"][data-hbfs-grid-column-id]').first();
  await header.waitFor();
  await header.click({ button: "right" });
  // The headless context menu renders nothing for header targets; the native menu is left intact,
  // so the hbfs-grid context-menu surface must NOT appear (rather than appearing empty).
  await expect(page.locator("[data-hbfs-grid-context-menu]")).toHaveCount(0);
});
