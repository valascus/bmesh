import { defineConfig, devices } from "@playwright/test";

/** `BMESH_BROWSER_PORT` lets several checkouts run their browser tests at the same time. */
const port = process.env.BMESH_BROWSER_PORT ?? "48317";
const url = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "apps/examples/tests",
  testIgnore: /bmesh-dist\.spec\.ts/,
  fullyParallel: true,
  reporter: "list",
  use: {
    baseURL: url,
    trace: "on-first-retry",
  },
  webServer: {
    command: `cd apps/examples && bun run dev -- --host 127.0.0.1 --port ${port} --strictPort`,
    url,
    reuseExistingServer: false,
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
      },
    },
  ],
});
