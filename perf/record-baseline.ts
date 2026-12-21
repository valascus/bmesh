/**
 * Writes perf/baseline.json from a harness results directory (default perf/results).
 *
 *   bun perf/record-baseline.ts [--current perf/results] [--out perf/baseline.json] [--runner local-windows]
 *
 * Baseline updates are explicit PRs touching only perf/baseline.json (master plan §10.5(4)).
 */
import { execSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { extractMetrics, type PerfSnapshot } from "./metrics.ts";

const arg = (name: string, fallback: string): string => {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1]! : fallback;
};

const dir = arg("--current", "perf/results");
const out = arg("--out", "perf/baseline.json");
const runner = arg("--runner", process.env.CI ? "github-actions" : "local-windows");

const browserFile = join(dir, "browser-bmesh.json");
const browser = existsSync(browserFile)
  ? (JSON.parse(readFileSync(browserFile, "utf8")) as { cpuThrottle?: number; date?: string })
  : undefined;

const metrics = extractMetrics(dir);
const notes = [
  "Baseline of today's code (master plan 10.5(1)): a record, not a gate, until the phase that owns each metric.",
  "Metrics come from the existing harness (100k flat synthetic rows, zero-latency adapter), not yet from the perf-finance-split fixture.",
  "Timings come from one laptop (see cpu); expect +-10-15% run to run. Commit counts are exact.",
  "Browser run was limited to PERF_HOSTS=bmesh.",
];
const mount = metrics["PF-MOUNT"];
if (mount?.status === "measured" && mount.flags?.length) {
  notes.push(
    `PF-MOUNT is ${mount.values.ms} ms at ${browser?.cpuThrottle ?? 4}x throttle, above the 60 ms budget: reopen the budget with the council (D-31, 10.5(2)).`,
  );
}

const snapshot: PerfSnapshot = {
  schema: 1,
  commit: execSync("git rev-parse HEAD", { encoding: "utf8" }).trim(),
  runner,
  cpu: cpus()[0]?.model.trim() ?? "unknown",
  date: browser?.date ?? new Date().toISOString(),
  ...(browser?.cpuThrottle !== undefined ? { cpuThrottle: browser.cpuThrottle } : {}),
  notes,
  metrics,
};
writeFileSync(out, `${JSON.stringify(snapshot, null, 2)}\n`);
process.stdout.write(`wrote ${out}\n`);
