/**
 * Bundle size gate (R-NFR-07, PF-BUNDLE, T-BN-07): gzip size of the `@bmesh/core` and
 * `@bmesh/react` dist entry points (the entry file plus every chunk it statically imports)
 * against `perf/bundle-baseline.json`.
 *
 *   bun perf/check-bundle.ts            # check; fails when core > baseline + 15% or react > baseline + 10%
 *   bun perf/check-bundle.ts --record   # (re)write perf/bundle-baseline.json from the current dist
 *
 * Always writes perf/results/bundle-gzip.json so `compare-perf.ts` can report PF-BUNDLE.
 * Build first: `bun run build:packages`. The page-level bundle numbers of perf/bundle-size.ts
 * (dist-perf, bmesh vs other-grid) are a different measurement and are left alone.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { gzipSync } from "node:zlib";

export interface BundleSizes {
  readonly coreGzipBytes: number;
  readonly reactGzipBytes: number;
}

export const BUNDLE_LIMITS = { coreGzipBytes: 0.15, reactGzipBytes: 0.1 } as const;

const IMPORT_RE = /(?:from|import)\s*["'](\.{1,2}\/[^"']+\.js)["']/g;

/** Gzip bytes of `entry` plus every relative `.js` chunk it imports, transitively. */
export const entryGzipBytes = (entry: string): number => {
  const seen = new Set<string>();
  const queue = [resolve(entry)];
  let total = 0;
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const source = readFileSync(file);
    total += gzipSync(source, { level: 9 }).length;
    for (const match of source.toString("utf8").matchAll(IMPORT_RE)) {
      const next = resolve(dirname(file), match[1]!);
      if (existsSync(next)) queue.push(next);
    }
  }
  return total;
};

export const measureBundles = (root = process.cwd()): BundleSizes => ({
  coreGzipBytes: entryGzipBytes(join(root, "packages/core/dist/index.js")),
  reactGzipBytes: entryGzipBytes(join(root, "packages/react/dist/index.js")),
});

export const checkBundles = (
  current: BundleSizes,
  baseline: BundleSizes,
  limits: Readonly<Record<keyof BundleSizes, number>> = BUNDLE_LIMITS,
): readonly string[] => {
  const problems: string[] = [];
  for (const key of ["coreGzipBytes", "reactGzipBytes"] as const) {
    const allowed = Math.floor(baseline[key] * (1 + limits[key]));
    if (current[key] > allowed) {
      problems.push(
        `${key}: ${current[key]} B exceeds baseline ${baseline[key]} B + ${limits[key] * 100}% (${allowed} B)`,
      );
    }
  }
  return problems;
};

const BASELINE_FILE = "perf/bundle-baseline.json";

const main = (): number => {
  const current = measureBundles();
  mkdirSync("perf/results", { recursive: true });
  writeFileSync("perf/results/bundle-gzip.json", `${JSON.stringify(current, null, 2)}\n`);

  if (process.argv.includes("--record")) {
    const out = {
      note: "Gzip (level 9) bytes of the dist entry plus statically imported chunks. Limits: core +15%, react +10% (R-NFR-07).",
      ...current,
    };
    writeFileSync(BASELINE_FILE, `${JSON.stringify(out, null, 2)}\n`);
    process.stdout.write(`recorded ${BASELINE_FILE}: ${JSON.stringify(current)}\n`);
    return 0;
  }

  const baseline = JSON.parse(readFileSync(BASELINE_FILE, "utf8")) as BundleSizes;
  const problems = checkBundles(current, baseline);
  process.stdout.write(
    `core ${current.coreGzipBytes} B (baseline ${baseline.coreGzipBytes}), react ${current.reactGzipBytes} B (baseline ${baseline.reactGzipBytes})\n`,
  );
  for (const problem of problems) process.stderr.write(`FAIL  ${problem}\n`);
  return problems.length === 0 ? 0 : 1;
};

if (import.meta.main) process.exit(main());
