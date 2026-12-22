import { expect, test, type Page } from "@playwright/test";
import type { ClipPage } from "./fixtures/cell-clip";

declare global {
  interface Window {
    clip: ClipPage;
  }
}

const FITS = "[data-bmesh-fits]";

const open = async (
  page: Page,
  options: { red: string; text: string; dir?: "ltr" | "rtl" },
): Promise<void> => {
  const query = new URLSearchParams({ dir: "ltr", ...options });
  await page.goto(`/tests/fixtures/cell-clip.html?${query.toString()}`);
  await expect(page.locator('.bmesh-viewport [data-bmesh-column-id="start"]').first()).toHaveText(
    options.text,
  );
  // The first decision waits for an idle moment; the short "gap" columns always end up unclipped.
  await expect(page.locator(`[data-bmesh-column-id="gap1"]${FITS}`).first()).toBeAttached();
};

/** Runs `change`, waits for the next painted frame and lists unclipped cells whose text escapes. */
const escapingAfter = (page: Page, change: string): Promise<string[]> =>
  page.evaluate(async (source) => {
    const run = new Function("clip", `return (${source})(clip)`) as (clip: ClipPage) => unknown;
    await run(window.clip);
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => resolve();
        channel.port2.postMessage(0);
      });
    });
    const out: string[] = [];
    for (const cell of document.querySelectorAll<HTMLElement>(
      ".bmesh-viewport [data-bmesh-host-text]",
    )) {
      if (getComputedStyle(cell).overflowX !== "visible") continue;
      const range = document.createRange();
      range.selectNodeContents(cell);
      const text = range.getBoundingClientRect();
      const box = cell.getBoundingClientRect();
      if (
        text.left < box.left ||
        text.right > box.right ||
        text.top < box.top ||
        text.bottom > box.bottom
      ) {
        out.push(`${cell.dataset.bmeshColumnId}: ${cell.textContent}`);
      }
    }
    return out;
  }, change);

/** Independent review of P4 (2026-12-22): failing reproductions. */
test("REVIEW-40 a theme rule for one column re-decides its cells", async ({ page }) => {
  await open(page, { red: "start", text: "medium text" });
  await expect(
    page.locator(`.bmesh-viewport [data-bmesh-column-id="start"]${FITS}`).first(),
  ).toBeAttached();
  await page.addStyleTag({
    content: '[data-dark] .bmesh-cell[data-bmesh-column-id="start"] { font-size: 24px }',
  });
  expect(
    await escapingAfter(page, '() => { document.documentElement.dataset.dark = ""; }'),
  ).toEqual([]);
});

test("REVIEW-41 a selected-row rule of the app re-decides its cells", async ({ page }) => {
  await open(page, { red: "start", text: "medium text" });
  await page.addStyleTag({
    content: ".bmesh-row-selected .bmesh-cell { font-size: 24px }",
  });
  expect(
    await escapingAfter(
      page,
      '(clip) => clip.api.setSelection({ kind: "explicit", rowIds: new Set(["1"]) })',
    ),
  ).toEqual([]);
});
