/**
 * What a grid does not bundle until the app uses it (R-NFR-07). Bundled from `src`, so it needs no
 * build; by `bun`, because `consumer-bundle.ts` uses `Bun.build`.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ModuleSize } from "./consumer-bundle.ts";

/** Minified bytes per source file of a size scenario. */
const modulesOf = (scenario: string): ReadonlyMap<string, number> => {
  const input = `import { measureBreakdown } from "./perf/consumer-bundle.ts";
    console.log(JSON.stringify(await measureBreakdown(process.cwd(), "${scenario}", true)));`;
  // On Windows `bun` can be a script, which only a shell starts.
  const run = spawnSync("bun run -", { encoding: "utf8", input, shell: true });
  if (run.status !== 0) throw new Error(`no breakdown of ${scenario}: ${run.stderr}`);
  return new Map(
    (JSON.parse(run.stdout) as ModuleSize[]).map((entry) => [entry.module, entry.minBytes]),
  );
};
const CORE = "packages/core/src/";
const REACT = "packages/react/src/";
/** Bundling takes 0.1 s, but reads every source file: 1 run in 98 waited 15 s for a busy disk. */
const BUNDLING_MS = 120_000;

describe("parts that a grid bundles only when it uses them", () => {
  it.each(["a-typical", "b-core-only"])(
    "%s has no editing, child rows, views, totals, block export or cell copy",
    (scenario) => {
      const modules = modulesOf(scenario);
      expect(modules.get(`${CORE}grid/create-grid.ts`)).toBeGreaterThan(1_000);
      // The lookup of what an editing package attached stays; the runtime is over 2,000 bytes.
      expect(modules.get(`${CORE}editing/edit-seams.ts`)).toBeLessThan(200);
      expect(modules.get(`${CORE}rows/child-rows.ts`) ?? 0).toBe(0);
      expect(modules.get(`${CORE}view-state/view-state-controller.ts`) ?? 0).toBe(0);
      expect(modules.get(`${CORE}totals/totals.ts`) ?? 0).toBe(0);
      expect(modules.get(`${CORE}interaction/track-open-row.ts`) ?? 0).toBe(0);
      expect(modules.get(`${CORE}totals/format-total.ts`) ?? 0).toBe(0);
      expect(modules.get("packages/react/src/components/totals-footer.tsx") ?? 0).toBe(0);
      expect(modules.get(`${CORE}export/block-export.ts`) ?? 0).toBe(0);
      expect(modules.get(`${CORE}export/read-cells.ts`) ?? 0).toBe(0);
      expect(modules.get(`${CORE}selection/row-reader.ts`) ?? 0).toBe(0);
    },
    BUNDLING_MS,
  );

  it(
    "a grid with the options has them",
    () => {
      const modules = modulesOf("g-core-features");
      expect(modules.get(`${CORE}rows/child-rows.ts`)).toBeGreaterThan(1_000);
      expect(modules.get(`${CORE}view-state/view-state-controller.ts`)).toBeGreaterThan(1_000);
    },
    BUNDLING_MS,
  );
});

/** What council v2-budgets r5 (V1) puts into the product page, each as soon as it has landed. */
const PAGE_PARTS: Readonly<Record<string, string>> = {
  grid: `${REACT}components/bmesh.tsx`,
  "row selection": `${CORE}selection/selection-store.ts`,
  "saved views": `${CORE}view-state/view-state-controller.ts`,
  "child rows": `${CORE}rows/child-rows.ts`,
  "column filters": `${CORE}filtering/column-filter-model.ts`,
  search: `${CORE}query/query-surface.ts`,
  "deferred live updates": `${CORE}live/deferred-live.ts`,
  "the checkbox column": `${REACT}selection/selection-column.tsx`,
  totals: `${CORE}totals/totals.ts`,
};
/** On their way. Take the name out here when it lands, and set the ceiling of r8 (Z3) in budgets.ts. */
const NOT_LANDED = ["the checkbox column"];
/**
 * Landed, and joins the page together with the checkbox column: r8 (Z3) raises the ceiling for the two at
 * once. Until then it has a page of its own, and its size as a part is reported.
 */
const WAITS = ["totals"];

describe("the product page (council r5, V1 and r8, Z3)", () => {
  it(
    "has every part that the council named and that has landed",
    () => {
      const modules = modulesOf("p-product-page");
      const missing = Object.entries(PAGE_PARTS)
        .filter(([, file]) => (modules.get(file) ?? 0) < 500)
        .map(([part]) => part);
      expect(missing).toEqual([...NOT_LANDED, ...WAITS]);
      expect(modulesOf("r-product-totals").get(PAGE_PARTS["totals"]!) ?? 0).toBeGreaterThan(500);
    },
    BUNDLING_MS,
  );

  it("knows a part by a file that exists as soon as it has landed", () => {
    const absent = Object.entries(PAGE_PARTS)
      .filter(([, file]) => !existsSync(file))
      .map(([part]) => part);
    expect(absent).toEqual(NOT_LANDED);
  });
});
