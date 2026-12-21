/**
 * `bun run test:perf:browser`: build the perf pages, run the Playwright perf spec (bmesh and, when
 * OTHER_GRID_ROOT has deps installed, other-grid), then record bundle sizes.
 */
import { spawnSync } from "node:child_process";

const run = (command: string, args: string[], cwd = process.cwd()): void => {
  const result = spawnSync(command, args, { cwd, stdio: "inherit", shell: true });
  if (result.status !== 0) process.exit(result.status ?? 1);
};

run("bun", ["x", "vite", "build", "--config", "vite.perf.config.ts"], "apps/examples");
run("bun", ["x", "playwright", "test", "--config", "playwright.perf.config.ts"]);
run("bun", ["perf/bundle-size.ts"]);
