/**
 * Median of N browser-result JSON files, leaf by leaf (numbers only; the largest of a count that may
 * not happen at all):
 *   bun perf/median.ts out.json run1.json run2.json run3.json
 */
import { readFileSync, writeFileSync } from "node:fs";
import { PERF_BUDGETS } from "./budgets.ts";

/** The middle value; of an even number of values the higher of the two. */
export const medianOf = (values: readonly number[]): number =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? Number.NaN;

/**
 * The counts that a limit holds at 0, by the name they have in the results too (`forcedLayouts`,
 * `longTasks`). One of them in one round of five is one too many, and a median would not show it.
 */
const NEVER: ReadonlySet<string> = new Set(
  PERF_BUDGETS.flatMap(({ limits }) =>
    Object.entries(limits).flatMap(([name, limit]) => (limit === 0 ? [name] : [])),
  ),
);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * One result with the median of every number of `runs`, or the largest where the limit is 0 (`NEVER`);
 * anything else comes from the first run. A number that some runs do not have (a scenario that failed) is
 * that of the others.
 */
export const mergeRuns = (runs: readonly unknown[], name = ""): unknown => {
  const numbers = runs.filter((value) => typeof value === "number");
  if (numbers.length > 0) return NEVER.has(name) ? Math.max(...numbers) : medianOf(numbers);
  const records = runs.filter(isRecord);
  if (records.length === 0) return runs[0];
  const keys = new Set(records.flatMap((record) => Object.keys(record)));
  return Object.fromEntries(
    [...keys].map((key) => [
      key,
      mergeRuns(
        records.map((record) => record[key]),
        key,
      ),
    ]),
  );
};

if (import.meta.main) {
  const [output, ...inputs] = process.argv.slice(2) as [string, ...string[]];
  const runs = inputs.map((file) => JSON.parse(readFileSync(file, "utf8")) as unknown);
  const merged = { ...(mergeRuns(runs) as object), runs: runs.length };
  writeFileSync(output, `${JSON.stringify(merged, null, 2)}\n`);
}
