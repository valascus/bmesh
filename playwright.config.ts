import { defineConfig, devices } from "@playwright/test";

/** `BMESH_BROWSER_PORT` lets several checkouts run their browser tests at the same time. */
const port = process.env.BMESH_BROWSER_PORT ?? "48317";
const url = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "apps/examples/tests",
  globalSetup: "./apps/examples/tests/warm-up.ts",
  testIgnore: /bmesh-dist.*\.spec\.ts/,
  fullyParallel: true,
  reporter: "list",
  use: {
    baseURL: url,
    trace: "on-first-retry",
  },
  webServer: {
    // --strictPort: without it vite moves to the next port when another checkout holds this one, and
    // the suite runs against that checkout's server. --bypass-lock: the parts of the suite run side by side,
    // each with a server on a port of its own.
    command: `cd apps/examples && bun run dev -- --host 127.0.0.1 --port ${port} --strictPort --bypass-lock`,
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
    // Scaled scroll (PF-MAXROWS, a browser limit), the tab stops (R-NFR-14) and editing are checked in
    // Firefox too, and so are the checkbox column, the Close summary, the row menu, the
    // timer of live grouped views, Back and Forward, the headers of column groups, and a shadow root.
    {
      name: "firefox",
      testMatch:
        /(render-gates\.perf|keyboard|bmesh-columns|bmesh-column-groups|bmesh-editing.*|bmesh-grouped-live|bmesh-selection-column.*|close-summary.*|bmesh-range-drag.*|bmesh-row-menu|bmesh-shadow-root|bmesh-url-state|bmesh-filtering|bmesh-flat-anchor|bmesh-grouped-anchor|items-workbench[\\/].*)\.spec\.ts/,
      grep: /T-PF-08|in Firefox|bmesh-editing|bmesh-grouped-live|bmesh-shadow-root|bmesh-url-state|bmesh-flat-anchor|bmesh-grouped-anchor|bmesh-column-groups/,
      use: {
        ...devices["Desktop Firefox"],
      },
    },
  ],
});
