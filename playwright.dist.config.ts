import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "apps/examples/tests",
  testMatch: /hbfs-grid-dist\.spec\.ts/,
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:48318",
    trace: "on-first-retry",
  },
  webServer: {
    command: "bun run build:packages && cd apps/examples && bun run dev:dist",
    url: "http://127.0.0.1:48318",
    reuseExistingServer: false,
  },
  projects: [
    {
      name: "chromium-dist",
      use: {
        ...devices["Desktop Chrome"],
      },
    },
  ],
});
