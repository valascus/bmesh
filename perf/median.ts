/**
 * Median of N browser-result JSON files, leaf by leaf (numbers only):
 *   bun perf/median.ts out.json run1.json run2.json run3.json
 */
import { readFileSync, writeFileSync } from "node:fs";

const [output, ...inputs] = process.argv.slice(2) as [string, ...string[]];
const runs = inputs.map((file) => JSON.parse(readFileSync(file, "utf8")) as unknown);

const merge = (values: unknown[]): unknown => {
  const first = values[0];
  if (typeof first === "number") {
    const numbers = values.filter((v): v is number => typeof v === "number").sort((a, b) => a - b);
    return numbers[Math.floor(numbers.length / 2)];
  }
  if (first && typeof first === "object" && !Array.isArray(first)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(first)) {
      out[key] = merge(values.map((v) => (v as Record<string, unknown> | null)?.[key]));
    }
    return out;
  }
  return first;
};

writeFileSync(
  output,
  `${JSON.stringify({ ...(merge(runs) as object), runs: runs.length }, null, 2)}\n`,
);
