/**
 * Median of N browser-result JSON files, leaf by leaf (numbers only):
 *   bun perf/median.ts out.json run1.json run2.json run3.json
 */
import { readFileSync, writeFileSync } from "node:fs";

/** The middle value; of an even number of values the higher of the two. */
export const medianOf = (values: readonly number[]): number =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? Number.NaN;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * One result with the median of every number of `runs`; anything else comes from the first run. A number
 * that some runs do not have (a scenario that failed) is the median of the others.
 */
export const mergeRuns = (runs: readonly unknown[]): unknown => {
  const numbers = runs.filter((value) => typeof value === "number");
  if (numbers.length > 0) return medianOf(numbers);
  const records = runs.filter(isRecord);
  if (records.length === 0) return runs[0];
  const keys = new Set(records.flatMap((record) => Object.keys(record)));
  return Object.fromEntries(
    [...keys].map((key) => [key, mergeRuns(records.map((record) => record[key]))]),
  );
};

if (import.meta.main) {
  const [output, ...inputs] = process.argv.slice(2) as [string, ...string[]];
  const runs = inputs.map((file) => JSON.parse(readFileSync(file, "utf8")) as unknown);
  const merged = { ...(mergeRuns(runs) as object), runs: runs.length };
  writeFileSync(output, `${JSON.stringify(merged, null, 2)}\n`);
}
