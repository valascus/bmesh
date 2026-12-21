/** Reduce vitest's bench JSON to {group: {bench: {meanMs, p99Ms, hz}}} for committing. */
import { readFileSync, writeFileSync } from "node:fs";

const [input, output] = process.argv.slice(2) as [string, string];
const data = JSON.parse(readFileSync(input, "utf8")) as {
  files: {
    groups: {
      fullName: string;
      benchmarks: { name: string; mean: number; p99: number; hz: number }[];
    }[];
  }[];
};
const out: Record<string, Record<string, { meanMs: number; p99Ms: number; hz: number }>> = {};
for (const file of data.files) {
  for (const group of file.groups) {
    const key = group.fullName.split(" > ").slice(1).join(" > ") || group.fullName;
    out[key] = {};
    for (const bench of group.benchmarks) {
      out[key][bench.name] = {
        meanMs: Number(bench.mean.toPrecision(4)),
        p99Ms: Number(bench.p99.toPrecision(4)),
        hz: Math.round(bench.hz),
      };
    }
  }
}
writeFileSync(output, `${JSON.stringify(out, null, 2)}\n`);
