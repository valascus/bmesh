import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "apps/examples/tests",
  testIgnore: /bmesh-dist\.spec\.ts/,
  fullyParallel: true,
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:48317",
    trace: "on-first-retry",
  },
  webServer: {
    // --strictPort: without it vite moves to the next port when another checkout holds this one, and
    // the suite runs against that checkout's server.
    command: "cd apps/examples && bun run dev -- --host 127.0.0.1 --port 48317 --strictPort",
    url: "http://127.0.0.1:48317",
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
