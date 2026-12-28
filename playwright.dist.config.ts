import { defineConfig, devices } from "@playwright/test";

/** `BMESH_BROWSER_PORT` lets several checkouts run their browser tests at the same time; the next port is used too. */
const port = Number(process.env.BMESH_BROWSER_PORT ?? 48318);
const url = `http://127.0.0.1:${port}`;
/** The examples as a Vite production build, whose CSS goes through its minifier with the default target. */
const buildUrl = `http://127.0.0.1:${port + 1}`;

export default defineConfig({
  testDir: "apps/examples/tests",
  testMatch: /bmesh-dist.*\.spec\.ts/,
  reporter: "list",
  use: {
    baseURL: url,
    trace: "on-first-retry",
  },
  webServer: {
    // One command, because both servers need the packages. The build is ready before either of them starts.
    command: [
      "bun run build:packages",
      "cd apps/examples",
      "bun run build:dist",
      `(bun run preview -- --host 127.0.0.1 --port ${port + 1} --strictPort & bun run dev:dist -- --port ${port} --strictPort)`,
    ].join(" && "),
    url,
    timeout: 180_000,
    reuseExistingServer: false,
  },
  projects: [
    { name: "chromium-dist", testMatch: /bmesh-dist\.spec\.ts/, use: devices["Desktop Chrome"] },
    ...(["Chrome", "Firefox"] as const).map((browser) => ({
      name: `${browser.toLowerCase()}-build`,
      testMatch: /bmesh-dist-build\.spec\.ts/,
      use: { ...devices[`Desktop ${browser}`], baseURL: buildUrl },
    })),
  ],
});
