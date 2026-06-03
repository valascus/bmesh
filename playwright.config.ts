import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "apps/examples/tests",
  testIgnore: /hbfs-grid-dist\.spec\.ts/,
  fullyParallel: true,
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:48317",
    trace: "on-first-retry",
  },
  webServer: {
    command: "cd apps/examples && bun run dev -- --host 127.0.0.1 --port 48317",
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
  ],
});
