/**
 * `bun run test:perf:browser`: build the perf pages, run the Playwright perf spec (bmesh and, when
 * OTHER_GRID_ROOT has deps installed, other-grid), then record bundle sizes.
 */
import { spawnSync } from "node:child_process";

const run = (command: string, args: string[], cwd = process.cwd()): void => {
  const result = spawnSync(command, args, { cwd, stdio: "inherit", shell: true });
  if (result.status !== 0) process.exit(result.status ?? 1);
};

// Production React for timing (dist-perf/), then the profiling React for commit counts only
// (dist-perf/profiling/; phase v2-02 §4). The second build must not empty the first.
run("bun", ["x", "vite", "build", "--config", "vite.perf.config.ts"], "apps/examples");
process.env.PERF_REACT = "profiling";
run("bun", ["x", "vite", "build", "--config", "vite.perf.config.ts"], "apps/examples");
delete process.env.PERF_REACT;
run("bun", ["x", "playwright", "test", "--config", "playwright.perf.config.ts"]);
run("bun", ["perf/bundle-size.ts"]);
