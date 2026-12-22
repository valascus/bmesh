import { defineConfig, devices } from "@playwright/test";

/** `BMESH_BROWSER_PORT` lets several checkouts run their browser tests at the same time. */
const port = process.env.BMESH_BROWSER_PORT ?? "48317";
const url = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "apps/examples/tests",
  globalSetup: "./apps/examples/tests/warm-up.ts",
  testIgnore: /bmesh-dist\.spec\.ts/,
  fullyParallel: true,
  reporter: "list",
  use: {
    baseURL: url,
    trace: "on-first-retry",
  },
  webServer: {
    // --strictPort: without it vite moves to the next port when another checkout holds this one, and
    // the suite runs against that checkout's server.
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
    // PF-MAXROWS is a browser limit: scaled scroll is checked in Firefox too (R-NFR-14).
    {
      name: "firefox",
      testMatch: /render-gates\.perf\.spec\.ts/,
      grep: /T-PF-08/,
      use: {
        ...devices["Desktop Firefox"],
      },
    },
  ],
});
