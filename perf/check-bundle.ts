/**
 * Whole-dist bundle report (R-NFR-07). REPORT ONLY since 2026-12-21 (council v2-budgets r2): gzip
 * size of the `@bmesh/core` and `@bmesh/react` dist entry points (the entry file plus every chunk it
 * statically imports), unminified and with every export alive, against the legacy "P0 + 15% / + 10%"
 * limits. It prices code a consumer never ships, so it no longer gates and always exits 0. The
 * PF-BUNDLE gate is the consumer bundle of `perf/consumer-bundle.ts`, compared by `compare-perf.ts`.
 *
 *   bun perf/check-bundle.ts            # report the whole-dist figures; never fails
 *
 * Writes perf/results/bundle-gzip.json (shown by `compare-perf.ts` as a note on PF-BUNDLE).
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

/** The legacy whole-dist figures at the P0 baseline (recorded in `e84ad02`), kept for the report only. */
export const LEGACY_P0_BASELINE: BundleSizes = { coreGzipBytes: 40524, reactGzipBytes: 30786 };

const main = (): number => {
  const current = measureBundles();
  mkdirSync("perf/results", { recursive: true });
  writeFileSync("perf/results/bundle-gzip.json", `${JSON.stringify(current, null, 2)}\n`);
  process.stdout.write(
    `whole-dist (report only, not gating): core ${current.coreGzipBytes} B (P0 ${LEGACY_P0_BASELINE.coreGzipBytes}), react ${current.reactGzipBytes} B (P0 ${LEGACY_P0_BASELINE.reactGzipBytes})\n`,
  );
  for (const problem of checkBundles(current, LEGACY_P0_BASELINE)) {
    process.stdout.write(`INFO  ${problem} (legacy limit, no longer gating)\n`);
  }
  return 0;
};

if (import.meta.main) process.exit(main());
