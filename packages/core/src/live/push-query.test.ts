/** Which pushes of an adapter a grid takes for its own, and which cost a request (T-LV-55 to 57). */
import { describe, expect, it } from "vitest";
import type { Adapter } from "../adapter/adapter";
import type { FilterExpr } from "../adapter/query";
import { Clock, ROW, VISIBLE } from "../fetch/soak.harness";
import { createGrid } from "../grid/create-grid";
import type { CreateGridOptions } from "../grid/grid-api";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { deferredLive } from "./deferred-live";
import type { PatchObserver } from "./patch";

interface Row {
  id: string;
  n: number;
  v: number;
}
const make = (
  wrap: (inner: InMemoryAdapter<Row>) => Adapter<Row>,
  options: Partial<CreateGridOptions<Row>> = {},
) => {
  const clock = new Clock();
  let rows: Row[] = Array.from({ length: 300 }, (_, i) => ({ id: `r${i}`, n: i, v: 0 }));
  const inner = new InMemoryAdapter<Row>({
    rows,
    columns: [
      { id: "n", field: "n", type: "number" },
      { id: "v", field: "v", type: "number" },
    ],
    getRowId: (r) => r.id,
  });
  let requests = 0;
  const observers: PatchObserver<Row>[] = [];
  const wrapped = wrap(inner);
  const adapter: Adapter<Row> = {
    capabilities: wrapped.capabilities,
    columns: wrapped.columns!,
    subscribe: (o) => {
      observers.push(o);
      return wrapped.subscribe!(o);
    },
    async getRows(query, ctx) {
      requests += 1;
      await new Promise<void>((r) => clock.scheduleAfter(20, r));
      return wrapped.getRows(query, ctx);
    },
  };
  const grid = createGrid<Row>({
    adapter,
    getRowId: (r) => r.id,
    scheduler: clock,
    rowHeight: ROW,
    initialViewport: { containerHeight: ROW * VISIBLE, rowHeight: ROW },
    ...options,
  });
  const tick = (i: number): void => {
    rows = rows.map((r) => (r.id === "r3" ? { ...r, v: i } : r));
    inner.setData(rows);
  };
  return {
    clock,
    grid,
    tick,
    inner,
    requests: () => requests,
    rows: () => rows,
    observers: () => observers,
  };
};

describe("T-LV-55 a wrapper that adds its own filter and passes `subscribe` on", () => {
  const own: FilterExpr<Row> = {
    kind: "predicate",
    predicate: { field: "n", op: "gte", value: 0 },
  };
  for (const filtered of [false, true])
    it(`20 value changes of a loaded row ask for nothing (${filtered ? "own filter" : "plain"})`, async () => {
      const g = make((inner) => ({
        capabilities: inner.capabilities,
        columns: inner.columns,
        subscribe: (o) => inner.subscribe(o),
        getRows: (query, ctx) => inner.getRows(filtered ? { ...query, filter: own } : query, ctx),
      }));
      await g.clock.run(1_000);
      const before = g.requests();
      for (let i = 1; i <= 20; i += 1) {
        g.tick(i);
        await g.clock.run(100);
      }
      expect(g.grid.getCellValue("r3", "v")).toBe(20);
      expect(g.requests() - before).toBe(0);
      g.grid.destroy();
    });
});

describe("T-LV-55 two grids with other sorts on one InMemoryAdapter", () => {
  it("20 value changes of a loaded row ask for nothing", async () => {
    const g = make((inner) => inner);
    await g.clock.run(1_000);
    const second = createGrid<Row>({
      adapter: g.inner,
      getRowId: (r) => r.id,
      scheduler: g.clock,
      rowHeight: ROW,
      initialViewport: { containerHeight: ROW * VISIBLE, rowHeight: ROW },
    });
    second.setSort([{ field: "n", direction: "desc" }]);
    await g.clock.run(1_000);
    const before = g.requests();
    for (let i = 1; i <= 20; i += 1) {
      g.tick(i);
      await g.clock.run(100);
    }
    expect(g.grid.getCellValue("r3", "v")).toBe(20);
    expect(g.requests() - before).toBe(0);
    g.grid.destroy();
    second.destroy();
  });
});

describe("T-LV-56 clearHighlight takes the class name alone", () => {
  it("works as the callback of forEach", async () => {
    const g = make((inner) => inner);
    await g.clock.run(1_000);
    g.grid.highlight(["r1"], "x");
    ["x"].forEach(g.grid.clearHighlight);
    expect(g.grid.getSnapshot().highlights?.size ?? 0).toBe(0);
    g.grid.destroy();
  });
});

describe("T-LV-55 a push about another query", () => {
  /** Two grids on one adapter; the second one is asked last, so pushes are about its query. */
  const pair = async (deferred: boolean, filter: FilterExpr<Row> | undefined) => {
    const g = make((inner) => inner, deferred ? { live: deferredLive() } : {});
    await g.clock.run(1_000);
    const second = createGrid<Row>({
      adapter: g.inner,
      getRowId: (r) => r.id,
      scheduler: g.clock,
      rowHeight: ROW,
      initialViewport: { containerHeight: ROW * VISIBLE, rowHeight: ROW },
    });
    if (filter) second.setFilter(filter);
    else second.setSort([{ field: "n", direction: "desc" }]);
    await g.clock.run(1_000);
    return { ...g, second, before: g.requests() };
  };
  const few: FilterExpr<Row> = {
    kind: "predicate",
    predicate: { field: "n", op: "gte", value: 290 },
  };
  const first = (g: Awaited<ReturnType<typeof pair>>): string[] =>
    g.grid
      .getSnapshot()
      .rows.slice(0, 6)
      .map((r) => r.rowId);

  it("reads again for the new value of a row that the other query does not show", async () => {
    const g = await pair(false, few);
    g.tick(7);
    await g.clock.run(1_000);
    expect(g.grid.getCellValue("r3", "v")).toBe(7);
  });

  it("with the option nothing waits for a change that the filter of the grid hides", async () => {
    const g = make((inner) => inner, { live: deferredLive() });
    g.grid.setFilter(few);
    await g.clock.run(1_000);
    const before = g.requests();
    g.tick(7);
    g.inner.setData([{ id: "new", n: 5, v: 0 }, ...g.rows()]);
    await g.clock.run(1_000);
    expect(g.grid.getSnapshot().live).toMatchObject({ stale: false, pendingCount: 0 });
    expect(g.requests()).toBe(before);
    g.grid.destroy();
  });

  it("reads again when the value can change this view: its sort names the field", async () => {
    const g = await pair(false, few);
    g.grid.setSort([{ field: "v", direction: "desc" }]);
    await g.clock.run(1_000);
    g.second.refresh();
    await g.clock.run(1_000);
    g.tick(7);
    await g.clock.run(1_000);
    expect(first(g)[0]).toBe("r3");
  });

  for (const [name, change] of Object.entries({
    "a row comes": (rows: Row[]) => [{ id: "new", n: 5, v: 0 }, ...rows],
    "a row goes": (rows: Row[]) => rows.filter((r) => r.id !== "r2"),
    "a row moves": (rows: Row[]) => [rows[3]!, ...rows.filter((r) => r.id !== "r3")],
  })) {
    it(`reads again when ${name} that the other query does not show`, async () => {
      const g = await pair(false, few);
      const next = change(g.rows());
      g.inner.setData(next);
      await g.clock.run(1_000);
      expect(first(g)).toEqual(next.slice(0, 6).map((r) => r.id));
    });
  }

  it("with the option such a value waits like any other", async () => {
    const g = await pair(true, undefined);
    g.tick(7);
    await g.clock.run(1_000);
    expect(g.grid.getCellValue("r3", "v")).toBe(0);
    expect(g.grid.getSnapshot().live).toMatchObject({ pendingCount: 1, reason: "patches" });
    expect((await g.grid.applyPending()).ok).toBe(true);
    expect(g.grid.getCellValue("r3", "v")).toBe(7);
    expect(g.requests()).toBe(g.before);
  });
});

describe("T-LV-57 ids that a Shift-range reads", () => {
  it("do not change the query that live patches are about", async () => {
    const g = make((inner) => inner);
    const pushes: unknown[] = [];
    g.inner.subscribe({ onPatches: (_, query) => pushes.push(query?.sort) });
    await g.inner.getRows({ range: { kind: "offset", offset: 0, limit: 10 } });
    await g.inner.getRowIds({
      query: {
        range: { kind: "offset", offset: 0, limit: 5 },
        sort: [{ field: "n", direction: "desc" }],
      },
      range: { kind: "offset", offset: 0, limit: 5 },
      signal: new AbortController().signal,
    });
    g.tick(1);
    expect(pushes).toEqual([undefined]);
    g.grid.destroy();
  });
});

describe("T-LV-124 a filter with 5,000 ids", () => {
  it("is not read again for each push: an adapter names the same query with all of them", async () => {
    const ids = Array.from({ length: 5_000 }, (_, i) => `r${i}`);
    let reads = 0;
    const filter: FilterExpr<Row> = {
      kind: "id-in",
      get ids() {
        reads += 1;
        return ids;
      },
    };
    const g = make((inner) => inner);
    g.grid.setFilter(filter);
    await g.clock.run(1_000);
    g.tick(1);
    await g.clock.run(100);
    // `setData` evaluates the filter by itself: the pushes are made by hand.
    const query = { range: { kind: "offset" as const, offset: 0, limit: 50 }, filter };
    const observers = g.observers();
    const push = (value: number): void => {
      for (const o of observers) {
        o.onPatches!(
          [{ kind: "cell-update", rowId: "r3", field: "v", value, previousValue: value - 1 }],
          query,
        );
      }
    };
    push(2);
    const before = reads;
    for (let v = 3; v < 100; v += 1) push(v);
    expect(reads).toBe(before);
    await g.clock.run(100);
    expect(g.grid.getCellValue("r3", "v")).toBe(99);
    g.grid.destroy();
  });
});
