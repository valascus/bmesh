/** T-ST-10 the colours of what is pending (second review of P7-c/d). */
import { expect, test, type Page } from "@playwright/test";
const open = async (page: Page): Promise<void> => {
  await page.goto("/?example=totals");
  await expect(page.getByLabel("Status", { exact: true })).toHaveText(
    "ready, 1 requests for totals",
  );
};
/** The contrast of a text with the backgrounds behind it, blended. */
const contrast = (page: Page, selector: string) =>
  page.evaluate((s) => {
    const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    canvas.canvas.width = canvas.canvas.height = 1;
    const element = document.querySelector(s)!;
    const chain: Element[] = [];
    for (let e: Element | null = element; e; e = e.parentElement) chain.unshift(e);
    canvas.fillStyle = "white";
    canvas.fillRect(0, 0, 1, 1);
    for (const e of chain) {
      canvas.fillStyle = getComputedStyle(e).backgroundColor;
      canvas.fillRect(0, 0, 1, 1);
    }
    const lum = () => {
      const [r, g, b] = [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3).map((v) => {
        const c = v / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const back = lum();
    canvas.fillStyle = getComputedStyle(element).color;
    canvas.fillRect(0, 0, 1, 1);
    const front = lum();
    return {
      ratio: (Math.max(back, front) + 0.05) / (Math.min(back, front) + 0.05),
      color: getComputedStyle(element).color,
      bg: getComputedStyle(element).backgroundColor,
    };
  }, selector);
const setStale = (page: Page, on: boolean) =>
  page.evaluate(async (isOn) => {
    for (const part of document.querySelectorAll(".bmesh, .bmesh-totals"))
      part.toggleAttribute("data-bmesh-stale", isOn);
    await new Promise((r) => setTimeout(r, 300));
  }, on);

test("T-ST-10 dimmed text: contrast in every row state, light and dark", async ({ page }) => {
  await open(page);
  const low: string[] = [];
  for (const theme of ["Light", "Dark"]) {
    await page.getByLabel("Theme").selectOption({ label: theme });
    for (const state of ["plain", "hover", "focus", "selected"]) {
      if (state === "hover") await page.locator('[data-bmesh-row-id="1"]').hover();
      if (state === "focus")
        await page.locator('[data-bmesh-row-id="1"] [data-bmesh-column-id="amount"]').click();
      if (state === "selected")
        await page.locator('[data-bmesh-row-id="1"]').evaluate((e) => {
          e.setAttribute("aria-selected", "true");
          e.setAttribute("data-bmesh-selected", "");
          e.setAttribute("data-selected", "");
        });
      await setStale(page, true);
      const cell = await contrast(page, '[data-bmesh-row-id="1"] [data-bmesh-column-id="amount"]');
      const total = await contrast(page, '[data-bmesh-total="amount"]');
      if (cell.ratio < 4.5 || total.ratio < 4.5)
        low.push(`${theme} ${state} ${cell.ratio} ${total.ratio}`);
      await setStale(page, false);
    }
  }
  expect(low).toEqual([]);
});

const looksTheSame = async (page: Page, theme: string): Promise<boolean> => {
  await page.getByLabel("Theme").selectOption({ label: theme });
  await page.mouse.move(0, 0);
  const footer = page.locator(".bmesh-totals");
  const ready = await footer.screenshot();
  expect(ready.equals(await footer.screenshot())).toBe(true);
  await setStale(page, true);
  return ready.equals(await footer.screenshot());
};

for (const theme of ["Light", "Dark"]) {
  test(`T-ST-10 control: pending totals look other than ready ones (${theme})`, async ({
    page,
  }) => {
    await open(page);
    expect(await looksTheSame(page, theme)).toBe(false);
  });
  test.describe("forced colours", () => {
    test.use({ contextOptions: { forcedColors: "active" } });
    test(`T-ST-10 pending totals look other than ready ones (${theme})`, async ({ page }) => {
      await open(page);
      expect(await page.evaluate(() => matchMedia("(forced-colors: active)").matches)).toBe(true);
      expect(await looksTheSame(page, theme)).toBe(false);
    });
  });
}

test("the default colours of muted text and of an edit that waits pass WCAG AA; forced colors keep GrayText", async ({
  page,
}) => {
  await open(page);
  // Outside of a theme, on the surface of the page.
  await page.evaluate(() => {
    for (const token of ["color-muted", "editing-pending-color"]) {
      const text = document.body.appendChild(document.createElement("p"));
      text.id = token;
      text.textContent = "12.50";
      text.style.cssText = `background: Canvas; color: var(--bmesh-${token}); color-scheme: light`;
    }
  });
  for (const token of ["color-muted", "editing-pending-color"]) {
    const { ratio, color } = await contrast(page, `#${token}`);
    test.info().annotations.push({ type: token, description: `${color} ${ratio.toFixed(2)}` });
    expect(ratio, `${token} ${color}`).toBeGreaterThanOrEqual(4.5);
  }
  await page.emulateMedia({ forcedColors: "active" });
  const forced = await page.evaluate(() =>
    ["color-muted", "editing-pending-color"].map((token) =>
      getComputedStyle(document.documentElement).getPropertyValue(`--bmesh-${token}`).trim(),
    ),
  );
  expect(forced).toEqual(["GrayText", "GrayText"]);
});
