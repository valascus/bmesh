/**
 * What a grid does not bundle until the app uses it (R-NFR-07). Bundled from `src`, so it needs no
 * build; by `bun`, because `consumer-bundle.ts` uses `Bun.build`.
 */
import { spawnSync } from "node:child_process";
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
const CHECKBOXES = `${REACT}selection/selection-column.tsx`;
const COLUMN_GROUPS = `${REACT}columns/column-groups.tsx`;
/** Bundling takes 0.1 s, but reads every source file: 1 run in 98 waited 15 s for a busy disk. */
const BUNDLING_MS = 120_000;

describe("parts that a grid bundles only when it uses them", () => {
  it.each(["a-typical", "b-core-only"])(
    "%s has no editing, child rows, views, totals, block export, cell copy, checkbox column or column groups",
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
      expect(modules.get(CHECKBOXES) ?? 0).toBe(0);
      expect(modules.get(COLUMN_GROUPS) ?? 0).toBe(0);
      // What asks for them stays: one line (ADR-0029).
      expect(modules.get(`${CORE}columns/column-groups-model.ts`) ?? 0).toBeLessThan(100);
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

  it(
    "a page with the checkbox column has it",
    () => void expect(modulesOf("p-product-page").get(CHECKBOXES)).toBeGreaterThan(1_000),
    BUNDLING_MS,
  );

  it(
    "a page has column groups when it uses them, and not before",
    () => {
      expect(modulesOf("p-product-page").get(COLUMN_GROUPS) ?? 0).toBe(0);
      expect(modulesOf("o-column-groups").get(COLUMN_GROUPS)).toBeGreaterThan(1_000);
    },
    BUNDLING_MS,
  );
});

describe("@bmesh/editing: a page bundles only the mode that it uses (council r9, Y3)", () => {
  const EDITING = "packages/editing/src/";
  const CELLS = ["cell/cell-session.ts", "cell/row-ledger.ts", "cell/held-rows.ts"];
  const ITEMS = ["draft/draft-session.ts", "draft-store.ts", "paste.ts", "react/draft-host.ts"];
  it.each([
    ["u-editing-cells", CELLS, ITEMS],
    ["u-editing-items", ITEMS, CELLS],
  ] as const)(
    "%s",
    (scenario, own, others) => {
      const modules = modulesOf(scenario);
      for (const file of own) expect(modules.get(EDITING + file), file).toBeGreaterThan(1_000);
      // Both share how a failure is read, and the time limit.
      for (const file of others) expect(modules.get(EDITING + file) ?? 0, file).toBeLessThan(200);
      // The texts of its own mode, not the whole catalog (10 KB).
      const typical = modulesOf("a-typical").get(`${CORE}i18n/messages.ts`)!;
      expect(modules.get(`${CORE}i18n/messages.ts`)! - typical).toBeLessThan(3_200);
    },
    BUNDLING_MS,
  );
});

describe("rows in memory (docs/plans/api-plan.md, R3)", () => {
  const LOCAL = [
    `${CORE}in-memory-adapter/in-memory-adapter.ts`,
    `${REACT}hooks/use-local-rows.ts`,
  ];
  it(
    "a server grid does not have them, and one with `useLocalRows` does",
    () => {
      const server = modulesOf("v-server-grid");
      expect(server.get(`${CORE}grid/create-grid.ts`)).toBeGreaterThan(1_000);
      expect(server.get(`${REACT}columns/define-columns.ts`)).toBeGreaterThan(0);
      for (const file of LOCAL) expect(server.get(file) ?? 0, file).toBe(0);
      const local = modulesOf("v-local-rows");
      for (const file of LOCAL) expect(local.get(file) ?? 0, file).toBeGreaterThan(300);
      // Nor does a grid that makes its own `InMemoryAdapter` have the hook.
      expect(modulesOf("a-typical").get(LOCAL[2]!) ?? 0).toBe(0);
    },
    BUNDLING_MS,
  );
});

/** What council budgets r5 (V1) puts into the product page, each as soon as it has landed. */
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

describe("the product page (council r5, V1 and r8, Z3)", () => {
  it(
    "has every part that the council named",
    () => {
      const modules = modulesOf("p-product-page");
      const missing = Object.entries(PAGE_PARTS)
        .filter(([, file]) => (modules.get(file) ?? 0) < 500)
        .map(([part]) => part);
      expect(missing).toEqual([]);
    },
    BUNDLING_MS,
  );
});
