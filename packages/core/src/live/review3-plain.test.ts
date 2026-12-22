/** Third review: grids without the `live` option over InMemoryAdapter; runs on feat/v2-execution too. */
import { describe, expect, it } from "vitest";
import { Clock, prng, ROW, VISIBLE } from "../fetch/soak.harness";
import { createGrid } from "../grid/create-grid";
import type { CreateGridOptions } from "../grid/grid-api";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";

interface R {
  id: string;
  n: number;
  v: number;
}
const make = (count: number, prefix = "r"): R[] =>
  Array.from({ length: count }, (_, i) => ({ id: `${prefix}${i}`, n: i, v: (i * 7919) % count }));
const adapterOf = (rows: readonly R[], cursor = false) =>
  new InMemoryAdapter<R>({
    rows,
    columns: [
      { id: "n", field: "n", type: "number" },
      { id: "v", field: "v", type: "number" },
    ],
    getRowId: (r) => r.id,
    ...(cursor ? { capabilities: { pagination: "cursor" as const } } : {}),
  });
const gridOn = (
  adapter: InMemoryAdapter<R>,
  clock: Clock,
  options: Partial<CreateGridOptions<R>> = {},
) =>
  createGrid<R>({
    adapter,
    getRowId: (r) => r.id,
    scheduler: clock,
    rowHeight: ROW,
    filterDebounceMs: 0,
    initialViewport: { containerHeight: ROW * VISIBLE, rowHeight: ROW },
    ...options,
  });
type Grid = ReturnType<typeof gridOn>;
const screen = (grid: Grid): string[] => {
  const { rows, rowsStartIndex, viewport } = grid.getSnapshot();
  const first = Math.floor(viewport.scrollTop / ROW) - rowsStartIndex;
  return rows
    .slice(first, first + VISIBLE)
    .map((r) => (r.kind === "placeholder" ? `(${r.state})` : r.rowId));
};
const top = (rows: readonly R[], from = 0): string[] =>
  rows.slice(from, from + VISIBLE).map((r) => r.id);

describe("many new rows at once", () => {
  for (const count of [70_000, 130_000, 200_000]) {
    it(`an empty grid gets ${count} rows`, async () => {
      const clock = new Clock();
      const adapter = adapterOf([]);
      const grid = gridOn(adapter, clock);
      await clock.run(500);
      const rows = make(count);
      adapter.setData(rows);
      await clock.run(1_000);
      expect(screen(grid)).toEqual(top(rows));
      grid.destroy();
    });
  }
  it("another file of 80,000 rows in place of the first", async () => {
    const clock = new Clock();
    const adapter = adapterOf(make(80_000));
    const grid = gridOn(adapter, clock);
    await clock.run(500);
    const rows = make(80_000, "s");
    adapter.setData(rows);
    await clock.run(1_000);
    expect(screen(grid)).toEqual(top(rows));
    grid.destroy();
  });
});

describe("duplicate ids", () => {
  const base = make(60);
  const dup = [...base.slice(0, 2), base[1]!, ...base.slice(2)];
  const cases: [string, R[], R[]][] = [
    ["a delete behind them", dup, dup.filter((r) => r.id !== "r5")],
    ["an insert behind them", dup, [...dup.slice(0, 6), { id: "x", n: 0, v: 0 }, ...dup.slice(6)]],
    ["they appear", base, dup],
    ["they go", dup, base],
  ];
  for (const [name, before, after] of cases) {
    it(name, async () => {
      const clock = new Clock();
      const adapter = adapterOf(before);
      const grid = gridOn(adapter, clock);
      await clock.run(500);
      adapter.setData(after);
      await clock.run(1_000);
      expect(screen(grid)).toEqual(top(after));
      grid.destroy();
    });
  }
});

describe("a change right after an undone sort", () => {
  for (const wait of [0, 500]) {
    it(`undone after ${wait} ms`, async () => {
      const clock = new Clock();
      const rows = make(300);
      const adapter = adapterOf(rows);
      const getRows = adapter.getRows.bind(adapter);
      let asked = 0;
      adapter.getRows = async (q, c) => {
        asked += 1;
        const answer = await getRows(q, c);
        await new Promise<void>((r) => clock.scheduleAfter(50, r));
        return answer;
      };
      const grid = gridOn(adapter, clock);
      await clock.run(500);
      grid.setSort([{ field: "v", direction: "asc" }]);
      await clock.run(20 + wait);
      const was = asked;
      grid.setSort([]);
      await clock.run(500);
      expect(screen(grid)).toEqual(top(rows));
      console.log("undone after", wait, "requests for the undo", asked - was);
      const next = [...rows.slice(0, 5), { id: "new", n: 5, v: -1 }, ...rows.slice(5)];
      adapter.setData(next);
      await clock.run(1_000);
      expect(screen(grid)).toEqual(top(next));
      grid.destroy();
    });
  }
});

describe("random changes: the screen is the adapter's, and what was asked", () => {
  for (const view of ["plain", "sorted", "filtered", "cursor", "two grids", "two cursor grids"]) {
    it(view, async () => {
      let failures = "";
      const totals = { requests: 0, tops: 0, errors: 0 };
      for (let seed = 1; seed <= 12; seed += 1) {
        const rand = prng(seed);
        const int = (n: number) => Math.floor(rand() * n);
        const clock = new Clock();
        let born = 0;
        let rows = make(300).map((r) => ({ ...r, v: rand() }));
        const adapter = adapterOf(rows, view.includes("cursor"));
        const getRows = adapter.getRows.bind(adapter);
        adapter.getRows = async (q, c) => {
          totals.requests += 1;
          const answer = await getRows(q, c);
          await new Promise<void>((r) => clock.scheduleAfter(30, r));
          return answer;
        };
        const options = { blockCache: { blockSize: 20 }, prefetchRows: 20, overscanRows: 5 };
        const grid = gridOn(adapter, clock, options);
        const other = view.startsWith("two") ? gridOn(adapter, clock, options) : undefined;
        if (view === "sorted") grid.setSort([{ field: "v", direction: "asc" }]);
        if (view === "filtered") {
          grid.setFilter({
            kind: "predicate",
            predicate: { field: "v", type: "number", op: "gt", value: 0.3 },
          } as never);
        }
        other?.setSort([{ field: "v", direction: "asc" }]);
        const list = () =>
          view === "sorted"
            ? [...rows].sort((a, b) => a.v - b.v)
            : view === "filtered"
              ? rows.filter((r) => r.v > 0.3)
              : rows;
        grid.subscribe(() => {
          if (screen(grid).includes("(error)")) totals.errors += 1;
        });
        await clock.run(1_000);
        for (let step = 0; step < 25; step += 1) {
          if (rand() < 0.4) {
            grid.setViewport({ scrollTop: int(Math.max(1, list().length - VISIBLE)) * ROW });
          } else {
            const next = [...rows];
            for (let k = 1 + int(3); k > 0; k -= 1) {
              const at = int(next.length);
              const what = rand();
              if (what < 0.3) next.splice(at, 0, { id: `x${(born += 1)}`, n: 0, v: rand() });
              else if (what < 0.55) next.splice(at, 1);
              else if (what < 0.8) next[at] = { ...next[at]!, v: rand() };
              else next.splice(int(next.length), 0, ...next.splice(at, 1));
            }
            rows = next;
            adapter.setData(rows);
          }
          await clock.run(1_500);
          const first = Math.floor(grid.getScroll().top / ROW);
          totals.tops += first;
          if (JSON.stringify(screen(grid)) !== JSON.stringify(top(list(), first))) {
            failures += `seed ${seed} step ${step}: ${screen(grid)} / ${top(list(), first)}\n`;
            break;
          }
        }
        grid.destroy();
        other?.destroy();
      }
      console.log(view, JSON.stringify(totals), "failed seeds", failures.split("\n").length - 1);
      expect(failures.slice(0, 600)).toBe("");
    });
  }
});
