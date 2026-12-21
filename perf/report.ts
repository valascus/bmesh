/**
 * Prints the before/after table for docs/benchmarks/report.md:
 *   bun perf/report.ts [baselineDir=docs/benchmarks/baseline] [afterDir=docs/benchmarks/after]
 * Columns: bmesh before, bmesh after, ×, other-grid (same run as "after").
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const [baselineDir = "docs/benchmarks/baseline", afterDir = "docs/benchmarks/after"] =
  process.argv.slice(2);
const load = (dir: string, file: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(dir, file), "utf8")) as Record<string, unknown>;

const get = (object: unknown, path: string): number | undefined => {
  let current: unknown = object;
  for (const part of path.split(".")) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return typeof current === "number" ? current : undefined;
};

const fmt = (value: number | undefined, unit: string): string =>
  value === undefined ? "n/a" : `${Math.round(value * 10) / 10}${unit}`;
const ratio = (before: number | undefined, after: number | undefined): string => {
  if (before === undefined || after === undefined) return "";
  if (after === 0) return before === 0 ? "=" : "∞";
  const r = before / after;
  return r >= 1
    ? `**${(Math.round(r * 10) / 10).toString()}×**`
    : `${(Math.round(r * 100) / 100).toString()}× (slower)`;
};

const beforeBmesh = load(baselineDir, "browser-bmesh.json");
const afterBmesh = load(afterDir, "browser-bmesh.json");
const othergrid = load(afterDir, "browser-othergrid.json");
const beforeBundle = load(baselineDir, "bundle.json");
const afterBundle = load(afterDir, "bundle.json");

const rows: [string, string, string][] = [
  ["Mount 1k → first rows", "mountMs.flat 1k", " ms"],
  ["Mount 100k → first rows", "mountMs.flat 100k", " ms"],
  ["Mount 1M → first rows", "mountMs.flat 1M", " ms"],
  ["Mount grouped 10k × 500", "mountMs.grouped 10k x 500", " ms"],
  ["V-scroll 1 row/frame, busy p50", "scroll.vertical 1 row/frame.p50", " ms"],
  ["V-scroll 1 row/frame, busy p95", "scroll.vertical 1 row/frame.p95", " ms"],
  ["V-scroll 1 row/frame, busy p99", "scroll.vertical 1 row/frame.p99", " ms"],
  ["V-scroll 1 row/frame, long tasks", "scroll.vertical 1 row/frame.longTasks", ""],
  ["V-scroll 1 row/frame, React commits/frame", "scroll.vertical 1 row/frame.commitsPerFrame", ""],
  ["V-scroll 10 rows/frame, busy p50", "scroll.vertical 10 rows/frame.p50", " ms"],
  ["V-scroll 10 rows/frame, busy p95", "scroll.vertical 10 rows/frame.p95", " ms"],
  ["V-scroll 10 rows/frame, busy p99", "scroll.vertical 10 rows/frame.p99", " ms"],
  ["H-scroll 12 px/frame, busy p50", "scroll.horizontal 12 px/frame.p50", " ms"],
  ["H-scroll 12 px/frame, busy p95", "scroll.horizontal 12 px/frame.p95", " ms"],
  ["H-scroll 12 px/frame, busy p99", "scroll.horizontal 12 px/frame.p99", " ms"],
  ["Focus move (ArrowDown) → paint", "interactions.focusMove.medianMs", " ms"],
  ["Row selection toggle → paint", "interactions.toggleRowSelection.medianMs", " ms"],
  ["Select all → paint", "interactions.selectAll.medianMs", " ms"],
  ["Group expand/collapse → paint", "interactions.toggleGroup.medianMs", " ms"],
  ["Column resize drag → paint", "interactions.resizeColumn.medianMs", " ms"],
  ["Sort change → repaint", "interactions.sortChange.medianMs", " ms"],
  ["Filter change → repaint", "interactions.filterChange.medianMs", " ms"],
  ["1,000 cell patches/frame, ms per frame", "patchMsPerBurst", " ms"],
  ["Heap after scrolling ~5k rows (Δ)", "memory.heapDeltaMB", " MB"],
  ["DOM nodes while scrolling", "memory.nodesLoaded", ""],
  ["Listeners left after unmount (Δ)", "memory.listenersAfterUnmount", ""],
  ["Nodes left after unmount", "memory.nodesAfterUnmount", ""],
  ["Requests, ~1,000-row scroll @100 ms", "latency100ms.requestsFor1000RowScroll", ""],
];

console.log("| Scenario | bmesh before | bmesh after | bmesh × | other-grid |");
console.log("|---|---:|---:|---:|---:|");
for (const [label, path, unit] of rows) {
  const before = get(beforeBmesh, path);
  const after = get(afterBmesh, path);
  const listenerBase = path === "memory.listenersAfterUnmount";
  const b =
    listenerBase && before !== undefined
      ? before - (get(beforeBmesh, "memory.listenersBefore") ?? 0)
      : before;
  const a =
    listenerBase && after !== undefined
      ? after - (get(afterBmesh, "memory.listenersBefore") ?? 0)
      : after;
  const u = listenerBase
    ? (get(othergrid, path) ?? 0) - (get(othergrid, "memory.listenersBefore") ?? 0)
    : get(othergrid, path);
  console.log(
    `| ${label} | ${fmt(b, unit)} | ${fmt(a, unit)} | ${ratio(b, a)} | ${fmt(u, unit)} |`,
  );
}
console.log(
  `| Grid JS, gzip (page chunk) | ${fmt(get(beforeBundle, "bmesh.gridJsGzipKB"), " KB")} | ${fmt(get(afterBundle, "bmesh.gridJsGzipKB"), " KB")} | ${ratio(get(beforeBundle, "bmesh.gridJsGzipKB"), get(afterBundle, "bmesh.gridJsGzipKB"))} | ${fmt(get(afterBundle, "othergrid.gridJsGzipKB"), " KB")} |`,
);
