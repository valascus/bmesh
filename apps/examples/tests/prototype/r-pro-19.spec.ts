/**
 * T-PX-19: sticky header and banner row (R-PRO-19), on the Items page skeleton, whose Body has a
 * banner.
 */
import { expect, test, type Page } from "@playwright/test";

const header = (page: Page) => page.locator(".bmesh-header");
const banner = (page: Page) => page.locator(".bmesh-banner-row");
const body = (page: Page) => page.locator(".bmesh-viewport");

const scrollBody = async (page: Page, left: number, top: number): Promise<void> => {
  await body(page).evaluate((el, to) => el.scrollTo(to.left, to.top), { left, top });
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
};

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.goto("/?example=items");
  await expect(page.locator('[data-bmesh-row-id="0"]')).toBeVisible();
});

test("T-PX-19 R-PRO-19: the header and the banner stay; the header is not rendered again", async ({
  page,
}) => {
  const box = async () => ({
    header: (await header(page).boundingBox())!,
    banner: (await banner(page).boundingBox())!,
    grid: (await page.locator('[data-bmesh-part="grid"]').boundingBox())!,
  });
  // The mount fills the columns after the first paint; observe from then on.
  await expect(header(page)).not.toHaveAttribute("data-bmesh-settling");
  const before = await box();
  // Under the header, as wide as the grid.
  expect(Math.abs(before.banner.y - (before.header.y + before.header.height))).toBeLessThanOrEqual(
    1,
  );
  expect(Math.abs(before.banner.width - before.grid.width)).toBeLessThanOrEqual(2);

  // Every DOM change in the header or the banner from here on.
  await page.evaluate(() => {
    const w = window as unknown as { chrome: string[] };
    w.chrome = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) w.chrome.push(`${record.type} ${record.attributeName ?? ""}`);
    });
    for (const element of document.querySelectorAll(".bmesh-header, .bmesh-banner-row")) {
      observer.observe(element, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
      });
    }
  });
  await scrollBody(page, 0, 4_000);
  await expect(page.locator('[data-bmesh-row-id="125"]')).toBeAttached();
  await scrollBody(page, 0, 8_000);
  await expect(page.locator('[data-bmesh-row-id="250"]')).toBeAttached();
  expect(await box()).toEqual(before);
  expect(await page.evaluate(() => (window as unknown as { chrome: string[] }).chrome)).toEqual([]);
});

test("T-PX-19 R-PRO-19: the banner does not scroll sideways", async ({ page }) => {
  const button = banner(page).getByRole("button", { name: "Refresh items" });
  const before = (await button.boundingBox())!;
  const width = (await banner(page).boundingBox())!;
  expect(
    await body(page).evaluate((el) => el.scrollWidth - el.clientWidth),
    "the fixture must overflow horizontally",
  ).toBeGreaterThan(300);
  await scrollBody(page, 300, 0);
  await expect.poll(() => body(page).evaluate((el) => el.scrollLeft)).toBe(300);
  expect(await button.boundingBox()).toEqual(before);
  expect(await banner(page).boundingBox()).toEqual(width);
});
