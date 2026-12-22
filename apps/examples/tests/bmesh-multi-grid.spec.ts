import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { exemptBodyScroller } from "./axe-exemption";

const panes = (page: Page) => ({
  bank: page.getByRole("region", { name: "Bank statement" }),
  ledger: page.getByRole("region", { name: "Ledger" }),
});

const open = async (page: Page): Promise<void> => {
  // React calls this hook on every commit of any root, in development and production builds.
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    w.commits = 0;
    w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true,
      renderers: new Map(),
      inject: () => 1,
      onCommitFiberRoot: () => {
        w.commits = (w.commits as number) + 1;
      },
      onCommitFiberUnmount: () => {},
      onPostCommitFiberRoot: () => {},
    };
  });
  await page.setViewportSize({ width: 1200, height: 760 });
  await page.goto("/?example=multi-grid");
  await page.waitForFunction(() => "bankApi" in window && "ledgerApi" in window, undefined, {
    timeout: 10_000,
  });
  await expect(page.locator('[data-bmesh-row-id="B0"]')).toBeVisible();
  await expect(page.locator('[data-bmesh-row-id="G0"]')).toBeVisible();
};

const viewportOf = (pane: Locator): Locator => pane.locator(".bmesh-viewport");
const leftOf = (pane: Locator): Promise<number> => viewportOf(pane).evaluate((el) => el.scrollLeft);
const scrollTo = (pane: Locator, left: number): Promise<void> =>
  viewportOf(pane).evaluate((el, px) => {
    el.scrollLeft = px;
  }, left);
const frames = (page: Page, count: number): Promise<void> =>
  page.evaluate(async (n) => {
    for (let i = 0; i < n; i += 1) await new Promise((resolve) => requestAnimationFrame(resolve));
  }, count);

test("T-LK-05 horizontal scroll follows in both directions, header and body aligned", async ({
  page,
}) => {
  await open(page);
  const { bank, ledger } = panes(page);
  await scrollTo(bank, 180);
  await expect.poll(() => leftOf(ledger)).toBe(180);
  await scrollTo(ledger, 60);
  await expect.poll(() => leftOf(bank)).toBe(60);

  // Within the frame of the link write, the follower's header is already at the new offset.
  const offsets = await page.evaluate(async () => {
    const [bankView, ledgerView] = Array.from(
      document.querySelectorAll<HTMLElement>(".bmesh-viewport"),
    );
    const root = ledgerView!.closest(".bmesh-root")!;
    const edge = (selector: string) => root.querySelector(selector)!.getBoundingClientRect().left;
    const out: number[] = [];
    for (let i = 1; i <= 20; i += 1) {
      bankView!.scrollLeft = 60 + i * 5;
      await new Promise((resolve) => requestAnimationFrame(resolve));
      out.push(
        edge('[role="columnheader"][data-bmesh-column-id="currency"]') -
          edge('[data-bmesh-row-id="G0"] [data-bmesh-column-id="currency"]'),
      );
    }
    return out;
  });
  expect(offsets.filter((delta) => Math.abs(delta) > 1)).toEqual([]);
});

test("T-LK-05 a linked scroll costs no React commit, no cell style write and no fetch", async ({
  page,
}) => {
  await open(page);
  const { ledger } = panes(page);
  // Let the first-load fill and announcements finish.
  await page.waitForTimeout(1_500);
  const cost = await page.evaluate(async () => {
    const w = window as unknown as { commits: number };
    const [bankView, ledgerView] = Array.from(
      document.querySelectorAll<HTMLElement>(".bmesh-viewport"),
    );
    let requests = 0;
    const stop = window.ledgerApi!.diagnostics.subscribe(() => {
      requests += 1;
    });
    const rowWrites: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) rowWrites.push((record.target as HTMLElement).className);
    });
    observer.observe(ledgerView!, { subtree: true, attributes: true, attributeFilter: ["style"] });
    const before = w.commits;
    for (let i = 1; i <= 30; i += 1) {
      bankView!.scrollLeft = i;
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    observer.disconnect();
    stop();
    return {
      commits: w.commits - before,
      requests,
      rowWrites: rowWrites.filter((name) => /bmesh-(row|cell)\b/.test(name)),
    };
  });
  // The counter works: mounting the page committed.
  expect(await page.evaluate(() => (window as unknown as { commits: number }).commits)).not.toBe(0);
  expect(cost).toEqual({ commits: 0, requests: 0, rowWrites: [] });
  expect(await leftOf(ledger)).toBe(30);
});

test("T-LK-06 the clamped side does not pull the other back; vertical scroll is independent", async ({
  page,
}) => {
  await open(page);
  const { bank, ledger } = panes(page);
  // Only the bank grid gets wider: a side-only column is not linked.
  await page.evaluate(() => window.bankApi!.setColumnWidth("ref", 900));
  await frames(page, 3);
  const max = (pane: Locator): Promise<number> =>
    viewportOf(pane).evaluate((el) => el.scrollWidth - el.clientWidth);
  const [bankMax, ledgerMax] = [await max(bank), await max(ledger)];
  expect(bankMax).toBeGreaterThan(ledgerMax + 300);

  await scrollTo(bank, bankMax);
  await frames(page, 10);
  expect(await leftOf(bank)).toBe(bankMax);
  expect(await leftOf(ledger)).toBe(ledgerMax);

  await viewportOf(bank).evaluate((el) => {
    el.scrollTop = 600;
  });
  await frames(page, 5);
  expect(await viewportOf(ledger).evaluate((el) => el.scrollTop)).toBe(0);
  expect(await leftOf(bank)).toBe(bankMax);
});

test("T-LK-05 right-to-left grids follow too", async ({ page }) => {
  await open(page);
  await page.getByLabel("Direction").selectOption("rtl");
  const { bank, ledger } = panes(page);
  await scrollTo(bank, -120);
  await expect.poll(() => leftOf(ledger)).toBe(-120);
});

test("T-LK-03 a resize reaches the other grid on release, and unlinking stops the sync", async ({
  page,
}) => {
  await open(page);
  const { bank, ledger } = panes(page);
  const header = (pane: Locator) =>
    pane.locator('[role="columnheader"][data-bmesh-column-id="amount"]');
  const widthOf = async (pane: Locator): Promise<number> =>
    Math.round((await header(pane).boundingBox())!.width);
  const start = await widthOf(ledger);

  const handle = header(bank).getByRole("separator");
  // `hover` waits for the layout to settle.
  await handle.hover();
  const box = (await handle.boundingBox())!;
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2, { steps: 5 });
  expect(await widthOf(ledger)).toBe(start);
  await page.mouse.up();
  await expect.poll(() => widthOf(ledger)).toBeGreaterThan(start + 40);
  expect(await widthOf(ledger)).toBe(await widthOf(bank));

  const linkedWidth = await widthOf(ledger);
  await page.getByLabel("Linked tables").uncheck();
  await page.evaluate(() => window.bankApi!.setColumnWidth("amount", 90));
  await expect.poll(() => widthOf(bank)).toBe(90);
  expect(await widthOf(ledger)).toBe(linkedWidth);
});

test("multi-grid example has no accessibility violations", async ({ page }) => {
  await open(page);
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(exemptBodyScroller(results.violations)).toEqual([]);
});
