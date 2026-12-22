/** Grids without the `live` option over `InMemoryAdapter`: what is on screen after its changes. */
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

describe("T-LV-42 many new rows at once", () => {
  for (const count of [70_000, 300_000]) {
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
  it("another file of 300,000 rows in place of the first", async () => {
    const clock = new Clock();
    const adapter = adapterOf(make(300_000));
    const grid = gridOn(adapter, clock);
    await clock.run(500);
    const rows = make(300_000, "s");
    adapter.setData(rows);
    await clock.run(1_000);
    expect(screen(grid)).toEqual(top(rows));
    grid.destroy();
  });
});

/** `getRowId` has to be unique. A grid shows an id once; the other place of it does not load. */
describe("T-LV-47 duplicate ids", () => {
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
      const once = (rows: readonly string[]) =>
        rows.map((id, i) => (rows.indexOf(id) === i ? id : "(loading)"));
      expect(screen(grid)).toEqual(once(top(after)));
      expect(grid._displayRows().size()).toBe(after.length);
      grid.destroy();
    });
  }
});

describe("T-LV-44 a change right after an undone sort", () => {
  for (const wait of [0, 500]) {
    it(`undone after ${wait} ms`, async () => {
      const clock = new Clock();
      const rows = make(300);
      const adapter = adapterOf(rows);
      const getRows = adapter.getRows.bind(adapter);
      adapter.getRows = async (q, c) => {
        const answer = await getRows(q, c);
        await new Promise<void>((r) => clock.scheduleAfter(50, r));
        return answer;
      };
      const grid = gridOn(adapter, clock);
      await clock.run(500);
      grid.setSort([{ field: "v", direction: "asc" }]);
      await clock.run(20 + wait);
      grid.setSort([]);
      await clock.run(500);
      expect(screen(grid)).toEqual(top(rows));
      const next = [...rows.slice(0, 5), { id: "new", n: 5, v: -1 }, ...rows.slice(5)];
      adapter.setData(next);
      await clock.run(1_000);
      expect(screen(grid)).toEqual(top(next));
      grid.destroy();
    });
  }
});

describe("T-LV-44 random changes: the screen is the adapter's, also with two grids on it", () => {
  for (const view of ["plain", "sorted", "filtered", "cursor", "two grids", "two cursor grids"]) {
    it(view, async () => {
      let failures = "";
      for (let seed = 1; seed <= 12; seed += 1) {
        const rand = prng(seed);
        const int = (n: number) => Math.floor(rand() * n);
        const clock = new Clock();
        let born = 0;
        let rows = make(300).map((r) => ({ ...r, v: rand() }));
        const adapter = adapterOf(rows, view.includes("cursor"));
        const getRows = adapter.getRows.bind(adapter);
        adapter.getRows = async (q, c) => {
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
          if (JSON.stringify(screen(grid)) !== JSON.stringify(top(list(), first))) {
            failures += `seed ${seed} step ${step}: ${screen(grid)} / ${top(list(), first)}\n`;
            break;
          }
        }
        grid.destroy();
        other?.destroy();
      }
      expect(failures.slice(0, 600)).toBe("");
    });
  }
});

describe("T-LV-38 cursor pages of InMemoryAdapter without the option", () => {
  it("two grids with other sorts on one adapter: a scroll after a change shows rows", async () => {
    const clock = new Clock();
    const rows = make(600);
    const adapter = adapterOf(rows, true);
    const small = { blockCache: { blockSize: 20 }, prefetchRows: 20, overscanRows: 5 };
    const a = gridOn(adapter, clock, small);
    const b = gridOn(adapter, clock, small);
    b.setSort([{ field: "v", direction: "asc" }]);
    await clock.run(1_000);
    const seen: string[] = [];
    a.subscribe(() => {
      const { kind } = a.getSnapshot().queryState;
      if (kind === "error" || screen(a).some((s) => s === "(error)")) seen.push(kind);
    });
    const next = rows.map((r) => (r.id === "r500" ? { ...r, n: -1 } : r));
    adapter.setData(next);
    await clock.run(500);
    for (let at = 10; at <= 200; at += 10) {
      a.setViewport({ scrollTop: at * ROW });
      await clock.run(200);
    }
    expect(seen).toEqual([]);
    expect(screen(a)).toEqual(top(next, 200));
    a.destroy();
    b.destroy();
  });
  it("after 10,000 inserts, a scroll goes on without an error", async () => {
    const clock = new Clock();
    let rows = make(600);
    const adapter = adapterOf(rows, true);
    const small = { blockCache: { blockSize: 20 }, prefetchRows: 20, overscanRows: 5 };
    const a = gridOn(adapter, clock, small);
    await clock.run(1_000);
    const seen: string[] = [];
    a.subscribe(() => {
      if (screen(a).some((s) => s === "(error)")) seen.push("error");
    });
    for (let i = 0; i < 3; i += 1) {
      rows = [...rows, ...make(4_000).map((r) => ({ ...r, id: `x${i}-${r.id}` }))];
      adapter.setData(rows);
      await clock.run(200);
    }
    for (let at = 10; at <= 200; at += 10) {
      a.setViewport({ scrollTop: at * ROW });
      await clock.run(200);
    }
    expect(seen).toEqual([]);
    expect(screen(a)).toEqual(top(rows, 200));
    a.destroy();
  });
});
