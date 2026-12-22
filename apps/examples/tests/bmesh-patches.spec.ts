import { expect, test } from "@playwright/test";

test("a cell-update patch mutates exactly one DOM text node", async ({ page }) => {
  await page.goto("/?example=live");
  await page.waitForFunction(() => "patchRow" in window, undefined, { timeout: 10_000 });
  await expect(page.locator('[role="row"]').first()).toBeVisible();
  // Off-screen cells fill in a deferred commit after mount (visible-first, DV-02-4). Count only what
  // the patch does: start once the grid has been still for 400 ms.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const root = document.querySelector("[data-bmesh-root]")!;
        const done = (): void => {
          observer.disconnect();
          resolve();
        };
        let timer = setTimeout(done, 400);
        const observer = new MutationObserver(() => {
          clearTimeout(timer);
          timer = setTimeout(done, 400);
        });
        observer.observe(root, { characterData: true, childList: true, subtree: true });
      }),
  );

  await page.evaluate(() => {
    const w = window as unknown as {
      __textMutations: number;
      __subtreeMutations: number;
      __observer: MutationObserver;
    };
    w.__textMutations = 0;
    w.__subtreeMutations = 0;
    const root = document.querySelector("[data-bmesh-root]");
    if (!root) throw new Error("grid root not found");
    w.__observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "characterData") w.__textMutations += 1;
        if (record.type === "childList") w.__subtreeMutations += 1;
      }
    });
    w.__observer.observe(root, { characterData: true, childList: true, subtree: true });
  });

  const cell = page.locator('[role="row"][aria-rowindex="2"] [data-bmesh-column-id="amount"]');
  const before = await cell.textContent();

  await page.evaluate(() => {
    (
      window as unknown as {
        patchRow: (id: string, fieldUpdates: Record<string, unknown>) => void;
      }
    ).patchRow("0", { amount: 9876.54 });
  });

  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );

  await expect(cell).not.toHaveText(before ?? "");
  const counts = await page.evaluate(() => {
    const w = window as unknown as { __textMutations: number; __subtreeMutations: number };
    return { textMutations: w.__textMutations, subtreeMutations: w.__subtreeMutations };
  });
  expect(counts).toEqual({ textMutations: 1, subtreeMutations: 0 });
});

test("patch random cell button remains responsive on the 100k row demo", async ({ page }) => {
  await page.goto("/?example=live");
  await page.waitForFunction(() => "patchRow" in window, undefined, { timeout: 10_000 });
  await expect(page.locator("[data-bmesh-root]")).toBeVisible();

  const before = await page
    .locator('[role="gridcell"][data-bmesh-column-id="amount"]')
    .allTextContents();
  const start = Date.now();
  await page.getByRole("button", { name: "Patch random cell" }).click({ timeout: 2_000 });
  const elapsed = Date.now() - start;

  await expect(page.locator("[data-bmesh-root]")).toBeVisible();
  await expect
    .poll(() => page.locator('[role="gridcell"][data-bmesh-column-id="amount"]').allTextContents())
    .not.toEqual(before);
  expect(elapsed).toBeLessThan(2_000);
});
