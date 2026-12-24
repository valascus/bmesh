/** Reduce vitest's bench JSON to {group: {bench: {meanMs, p99Ms, hz}}} for committing. */
import { readFileSync, writeFileSync } from "node:fs";

interface Stat {
  readonly mean: number;
  readonly p99: number;
}

const [input, output] = process.argv.slice(2) as [string, string];
const data = JSON.parse(readFileSync(input, "utf8")) as {
  testResults: {
    assertionResults: {
      ancestorTitles: string[];
      benchmarks?: { tasks: { name: string; latency: Stat; throughput: Stat }[] }[];
    }[];
  }[];
};
const out: Record<string, Record<string, { meanMs: number; p99Ms: number; hz: number }>> = {};
for (const { ancestorTitles, benchmarks = [] } of data.testResults.flatMap(
  (file) => file.assertionResults,
)) {
  const group = (out[ancestorTitles.join(" > ")] ??= {});
  for (const { name, latency, throughput } of benchmarks.flatMap((bench) => bench.tasks)) {
    group[name] = {
      meanMs: Number(latency.mean.toPrecision(4)),
      p99Ms: Number(latency.p99.toPrecision(4)),
      hz: Math.round(throughput.mean),
    };
  }
}
writeFileSync(output, `${JSON.stringify(out, null, 2)}\n`);
