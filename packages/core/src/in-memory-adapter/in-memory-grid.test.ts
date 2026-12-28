/** Grids without the `live` option over `InMemoryAdapter`: what is on screen after its changes. */
import { describe, expect, it } from "vitest";
import { Clock, prng, ROW, VISIBLE } from "../fetch/soak.harness";
import { createGrid } from "../grid/create-grid";
import type { GridError } from "../adapter/errors";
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

/**
 * Rows need an id of their own. Rows that have none are refused before anything changes, and the next
 * good ones work. (Before 2026-12-28 an id that was there twice left a row that never loaded.)
 */
describe("T-LV-47 local rows without an id of their own", () => {
  const base = make(60);
  const dup = [...base.slice(0, 2), base[1]!, ...base.slice(2)];
  const bad: [string, unknown, string][] = [
    ["one id twice", dup, '"r1"'],
    ["no id", [...base, { n: 1, v: 1 }], "undefined"],
    ["an id that is a number", base.map((r, id) => ({ ...r, id })), "String(id)"],
    ["an empty id", [{ ...base[0]!, id: "" }], 'not ""'],
    ["a row that is null", [null], "null"],
    ["no list", undefined, "a list of rows"],
  ];
  const next = [...base.slice(0, 1), { id: "x", n: 0, v: 0 }, ...base.slice(1)];

  for (const [name, rows, says] of bad) {
    it(`setData refuses ${name}, and nothing changes`, async () => {
      const clock = new Clock();
      const adapter = adapterOf(base);
      const grid = gridOn(adapter, clock);
      await clock.run(500);
      const heard: string[] = [];
      adapter.subscribe({
        onPatches: () => void heard.push("patches"),
        onInvalidate: () => void heard.push("invalidate"),
      });
      const before = grid.getSnapshot();
      let thrown: unknown;
      try {
        adapter.setData(rows as R[]);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect((thrown as GridError).kind).toBe("validation");
      expect((thrown as GridError).message).toContain(says);
      await clock.run(1_000);
      expect(heard).toEqual([]);
      expect(grid.getSnapshot()).toBe(before);
      expect(screen(grid)).toEqual(top(base));
      // The next good rows are told as steps from the ones that are there.
      expect(adapter.setData(next)).toMatchObject([{ kind: "row-insert", rowId: "x", index: 1 }]);
      await clock.run(1_000);
      expect(screen(grid)).toEqual(top(next));
      grid.destroy();
    });

    for (const groupBy of [undefined, [{ field: "v" as const }]]) {
      it(`an adapter made with ${name} answers with the error until good rows come (${groupBy ? "grouped" : "flat"})`, async () => {
        const clock = new Clock();
        const adapter = adapterOf(rows as R[]);
        const grid = gridOn(adapter, clock);
        if (groupBy) grid.setGroupBy(groupBy);
        await clock.run(500);
        const { queryState } = grid.getSnapshot();
        expect(queryState).toMatchObject({ kind: "error", error: { kind: "validation" } });
        expect(queryState.kind === "error" && queryState.error.message).toContain(says);
        adapter.setData(next);
        await clock.run(1_000);
        expect(grid.getSnapshot().queryState.kind).toBe("success");
        expect(screen(grid)).toHaveLength(VISIBLE);
        if (!groupBy) expect(screen(grid)).toEqual(top(next));
        grid.destroy();
      });
    }
  }

  it("the check costs no extra pass: making an adapter reads no id, and setData each one once", async () => {
    let reads = 0;
    const adapter = new InMemoryAdapter<R>({
      rows: base,
      columns: [{ id: "n", field: "n", type: "number" }],
      getRowId: (r) => ((reads += 1), r.id),
    });
    expect(reads).toBe(0);
    const range = { kind: "offset", offset: 0, limit: 10 } as const;
    await adapter.getRows({ range });
    await adapter.getRows({ range });
    expect(reads).toBe(base.length);
    reads = 0;
    expect(adapter.setData(next)).toHaveLength(1);
    expect(reads).toBe(next.length);
  });

  it("new values for the same rows, a swap of two rows and other rows are all taken", () => {
    const adapter = adapterOf(base);
    expect(adapter.setData(base.map((r) => ({ ...r })))).toEqual([]);
    expect(adapter.setData([base[1]!, base[0]!, ...base.slice(2)])).toHaveLength(1);
    // The id of a row that goes, on a row that comes.
    expect(() => adapter.setData([{ ...base[5]! }, ...base.slice(0, 5)])).not.toThrow();
    // Only values changed, but one of the rows took the id of another.
    expect(() => adapter.setData([base[5]!, base[0]!, base[0]!])).toThrow(/"r0"/);
  });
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
