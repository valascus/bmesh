import { expect, test } from "@playwright/test";

// The dev server of Vite puts the value in place of `process.env.NODE_ENV` and defines no `process`:
// only a real browser shows whether a warning of development arrives there.
test("the console names a grid without a height, in the dev server too", async ({ page }) => {
  const said: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes("no-size")) said.push(message.text());
  });
  await page.addInitScript(() => {
    addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style");
      style.textContent = ".bmesh-viewport { block-size: 0 !important; flex: none !important; }";
      document.head.append(style);
    });
  });
  await page.goto("/?example=basic");
  await expect.poll(() => said.length).toBe(1);
});
