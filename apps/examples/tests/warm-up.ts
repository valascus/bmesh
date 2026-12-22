import { chromium, type FullConfig } from "@playwright/test";

/**
 * Opens one page before the first test. The dev server compiles on request, and every example is in
 * one module graph: without this the first test of each worker waits for that compilation, and on a
 * busy machine it runs into its own timeout.
 */
const warmUp = async (config: FullConfig): Promise<void> => {
  const baseURL = config.projects[0]?.use.baseURL;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`${baseURL}/?example=items`, { timeout: 120_000 });
    await page.locator('[data-bmesh-row-id="0"]').waitFor({ timeout: 120_000 });
  } finally {
    await browser.close();
  }
};

export default warmUp;
