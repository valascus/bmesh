/** Fourth review of P8-c: which pushes a grid without the option takes for its own. */
import { describe, expect, it } from "vitest";
import type { Adapter } from "../adapter/adapter";
import type { FilterExpr } from "../adapter/query";
import { Clock, ROW, VISIBLE } from "../fetch/soak.harness";
import { createGrid } from "../grid/create-grid";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";

interface Row {
  id: string;
  n: number;
  v: number;
}
const make = (wrap: (inner: InMemoryAdapter<Row>) => Adapter<Row>) => {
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
  const wrapped = wrap(inner);
  const adapter: Adapter<Row> = {
    capabilities: wrapped.capabilities,
    columns: wrapped.columns!,
    subscribe: (o) => wrapped.subscribe!(o),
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
  });
  const tick = (i: number): void => {
    rows = rows.map((r) => (r.id === "r3" ? { ...r, v: i } : r));
    inner.setData(rows);
  };
  return { clock, grid, tick, inner, requests: () => requests };
};

describe("R4-2 a wrapper that adds its own filter and passes `subscribe` on", () => {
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

describe("R4-2 two grids with other sorts on one InMemoryAdapter", () => {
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

describe("R4-4 clearHighlight has a second parameter that its type does not name", () => {
  it("works as the callback of forEach", async () => {
    const g = make((inner) => inner);
    await g.clock.run(1_000);
    g.grid.highlight(["r1"], "x");
    ["x"].forEach(g.grid.clearHighlight);
    expect(g.grid.getSnapshot().highlights?.size ?? 0).toBe(0);
    g.grid.destroy();
  });
});
