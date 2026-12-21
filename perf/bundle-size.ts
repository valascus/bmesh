/**
 * Gzip sizes of the perf pages' JavaScript (bmesh vs other-grid), from apps/examples/dist-perf.
 * Shared chunks (React + the driver) are reported separately so the grid-specific cost is visible.
 * Run after building the perf pages. Writes perf/results/bundle.json.
 */
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const dir = join(process.cwd(), "apps/examples/dist-perf/assets");
const files = readdirSync(dir).filter((file) => file.endsWith(".js") || file.endsWith(".css"));
const size = (file: string) => {
  const content = readFileSync(join(dir, file));
  return { raw: content.length, gzip: gzipSync(content, { level: 9 }).length };
};
const kb = (bytes: number) => Math.round((bytes / 1024) * 10) / 10;
const pick = (prefix: string, ext: string) =>
  files.filter((f) => f.startsWith(prefix) && f.endsWith(ext));
const total = (list: string[]) =>
  list.reduce(
    (acc, f) => {
      const s = size(f);
      return { raw: acc.raw + s.raw, gzip: acc.gzip + s.gzip };
    },
    { raw: 0, gzip: 0 },
  );

const shared = total(pick("driver", ".js"));
const result = {
  sharedReactAndDriverJs: { rawKB: kb(shared.raw), gzipKB: kb(shared.gzip) },
  bmesh: { js: total(pick("bmesh", ".js")), css: total(pick("bmesh", ".css")) },
  othergrid: { js: total(pick("othergrid", ".js")), css: total(pick("othergrid", ".css")) },
};
const out = {
  sharedReactAndDriverJs: result.sharedReactAndDriverJs,
  bmesh: {
    gridJsGzipKB: kb(result.bmesh.js.gzip),
    gridJsRawKB: kb(result.bmesh.js.raw),
    cssGzipKB: kb(result.bmesh.css.gzip),
  },
  othergrid: {
    gridJsGzipKB: kb(result.othergrid.js.gzip),
    gridJsRawKB: kb(result.othergrid.js.raw),
    cssGzipKB: kb(result.othergrid.css.gzip),
  },
};
mkdirSync(join(process.cwd(), "perf/results"), { recursive: true });
writeFileSync(join(process.cwd(), "perf/results/bundle.json"), `${JSON.stringify(out, null, 2)}\n`);
console.log(JSON.stringify(out, null, 2));
