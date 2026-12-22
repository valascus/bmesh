/** Third review of the deferred live mode: reproductions. */
import { describe, expect, it } from "vitest";
import { Clock, open, ROW, VISIBLE, type Item } from "../fetch/soak.harness";
import { createGrid } from "../grid/create-grid";
import type { CreateGridOptions } from "../grid/grid-api";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { materialiseSelection } from "../selection/materialise";
import { scopedSelection } from "../selection/selection-store";
import { deferredLive } from "./deferred-live";
import type { LivePatch } from "./patch";

interface R {
  id: string;
  n: number;
  v: number;
}
const make = (count: number): R[] =>
  Array.from({ length: count }, (_, i) => ({ id: `r${i}`, n: i, v: (i * 7919) % count }));
const adapterOf = (rows: R[], cursor = false) =>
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

describe("a sort that is undone shows kept rows", () => {
  for (const [name, options] of [
    ["deferred", { live: deferredLive() }],
    ["without the option", {}],
  ] as const) {
    it(`${name}: a change after it is at the place of the list on screen`, async () => {
      const clock = new Clock();
      const rows = make(300);
      const adapter = adapterOf(rows);
      const grid = gridOn(adapter, clock, options);
      await clock.run(500);
      grid.setSort([{ field: "v", direction: "asc" }]);
      await clock.run(500);
      grid.setSort([]);
      await clock.run(500);
      expect(screen(grid)).toEqual(top(rows));
      // First in the order of `v`, sixth as given.
      const next = [...rows.slice(0, 5), { id: "new", n: 5, v: -1 }, ...rows.slice(5)];
      adapter.setData(next);
      await clock.run(500);
      void grid.applyPending();
      await clock.run(1_000);
      expect(screen(grid)).toEqual(top(next));
      grid.destroy();
    });
  }
});

describe("cursor pages of InMemoryAdapter without the option", () => {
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

describe("duplicate ids", () => {
  it("InMemoryAdapter: the steps lead to the next list", async () => {
    const rows = make(10);
    const adapter = adapterOf([rows[0]!, rows[1]!, rows[1]!, rows[2]!, rows[3]!]);
    const steps = adapter.setData([rows[0]!, rows[1]!, rows[1]!, rows[3]!]);
    expect(steps).toMatchObject([{ kind: "row-delete", rowId: "r2", index: 3 }]);
  });
});

describe("size and time of setData, 100,000 rows", () => {
  const timed = (name: string, change: (rows: R[]) => R[], sort = false) =>
    it(name, async () => {
      const rows = make(100_000);
      const adapter = adapterOf(rows);
      let got = -1;
      adapter.subscribe({
        onPatches: (p) => void (got = p.length),
        onInvalidate: () => void (got = -2),
      });
      await adapter.getRows({
        range: { kind: "offset", offset: 0, limit: 100 },
        ...(sort && { sort: [{ field: "v", direction: "asc" }] }),
      });
      const next = change(rows);
      const at = performance.now();
      adapter.setData(next);
      console.log(name, Math.round(performance.now() - at), "ms", got, "patches");
    });
  timed("same", (r) => [...r]);
  timed("one cell", (r) => r.map((x, i) => (i === 5 ? { ...x, v: -5 } : x)));
  timed("1000 moves", (r) => r.map((x, i) => (i % 100 === 5 ? { ...x, v: -i } : x)), true);
  timed("990 moves out of order", (r) => {
    const out = r.filter((_, i) => i % 101 === 0);
    return [...r.filter((_, i) => i % 101 !== 0), ...out.reverse()];
  });
  timed("reversed", (r) => [...r].reverse());
  timed("all new", (r) => r.map((x) => ({ ...x, id: `y${x.id}` })));
  timed("50,000 deleted", (r) => r.filter((_, i) => i % 2 === 0));
});

// ─── The harness server ───────────────────────────────────────────────────────
type G = Awaited<ReturnType<typeof open>>;
const order = (g: G) => [...g.server.rows].sort((a, b) => a.pos - b.pos);
const insert = (g: G, id: string, pos: number, more: Partial<Item> = {}): LivePatch<Item> => {
  const row: Item = { id, region: "R0", account: "A0", desk: null, n: 0, v: 0, pos, ...more };
  g.server.rows.push(row);
  return { kind: "row-insert", rowId: id, row, index: order(g).indexOf(row) };
};
const remove = (g: G, id: string): LivePatch<Item> => {
  const index = order(g).findIndex((r) => r.id === id);
  const row = order(g)[index]!;
  g.server.rows = g.server.rows.filter((r) => r !== row);
  return { kind: "row-delete", rowId: id, row, index };
};
const set = (g: G, id: string, v: number): LivePatch<Item> => {
  const i = g.server.rows.findIndex((r) => r.id === id);
  const previousValue = g.server.rows[i]!.v;
  g.server.rows[i] = { ...g.server.rows[i]!, v };
  return { kind: "cell-update", rowId: id, field: "v", value: v, previousValue };
};
const paged = (count = 400, options: Partial<CreateGridOptions<Item>> = {}) =>
  open(
    Array.from({ length: count }, () => ({})),
    { maxPage: 20 },
    { live: deferredLive(), selection: scopedSelection(), ...options },
  );

describe("values", () => {
  it("a row that is deleted, comes back and changes: its old place has its old value", async () => {
    const g = await paged();
    g.server.emit([remove(g, "r205")]);
    g.server.emit([insert(g, "r205", 390.5, { v: 9 })]);
    g.server.emit([set(g, "r205", 10)]);
    await g.scroll(200);
    const { rows, rowsStartIndex } = g.grid.getSnapshot();
    expect(rows[205 - rowsStartIndex]!.rowId).toBe("r205");
    expect(g.grid.getCellValue("r205", "v")).toBe(0);
    g.grid.destroy();
  });
});

describe("a selection while changes wait", () => {
  it("select-all with exceptions, then an action: what the count says and what it gets", async () => {
    const g = await paged(100);
    g.grid.selectAllMatching();
    g.server.emit([insert(g, "a", 0.5), insert(g, "b", 0.6), remove(g, "r1")]);
    g.grid.deselectRows(["r5", "r1"]);
    await g.clock.run(1_000);
    const count = g.grid.getSelectionCount();
    const rows = materialiseSelection(g.grid, { limit: 1_000 });
    await g.clock.run(1_000);
    const result = await rows;
    console.log(count, result.status === "ready" && result.rows.length, g.grid.getSelectionCount());
    void g.grid.applyPending();
    await g.clock.run(2_000);
    console.log(g.grid.getSelectionCount(), order(g).length);
    g.grid.destroy();
  });
});
