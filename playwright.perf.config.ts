import { defineConfig, devices } from "@playwright/test";

// PERF_PORT lets two checkouts run the harness side by side (the preview server is not shared).
const port = Number(process.env.PERF_PORT ?? 48318);

// Browser perf harness. The viewport is the §10.1 one, 1440x900 (council v2-budgets r2). Serves the BUILT perf pages (vite preview), one worker.
// Build first: `bun --cwd apps/examples x vite build --config vite.perf.config.ts` (bun run test:perf:browser does both).
export default defineConfig({
  testDir: "perf/browser",
  testMatch: /\.perf\.spec\.ts$/,
  fullyParallel: false,
  workers: 1,
  reporter: "list",
  timeout: 600_000,
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    viewport: { width: 1440, height: 900 },
  },
  webServer: {
    command: "cd apps/examples && bun x vite preview --config vite.perf.config.ts",
    url: `http://127.0.0.1:${port}/bmesh.html`,
    reuseExistingServer: false,
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
    },
  ],
});
