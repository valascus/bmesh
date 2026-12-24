import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  testMatch: /docs-axe\.spec\.ts/,
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:4321",
    trace: "on-first-retry",
  },
  webServer: {
    // --ignore-lock: without it astro puts the server into the background when an agent runs the tests.
    command:
      "bun run build:api && bun run build && bun run preview -- --host 127.0.0.1 --port 4321 --ignore-lock",
    cwd: ".",
    url: "http://127.0.0.1:4321/bmesh/",
    reuseExistingServer: false,
    timeout: 180_000,
  },
  projects: [{ name: "docs-chromium", use: { ...devices["Desktop Chrome"] } }],
});
