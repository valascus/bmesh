/** Sums and counts of a selection while changes wait: what is exact is what an action gets. */
import { describe, expect, it } from "vitest";
import { Clock, open, ROW, VISIBLE } from "../fetch/soak.harness";
import { createGrid } from "../grid/create-grid";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { materialiseSelection } from "../selection/materialise";
import { selectRange, type RangeResult } from "../selection/range-resolver";
import { scopedSelection } from "../selection/selection-store";
import { getSelectionSummary } from "../selection/selection-summary";
import { deferredLive } from "./deferred-live";

interface R {
  id: string;
  amount: number;
}
const setup = async (deferred: boolean, count = 40) => {
  const clock = new Clock();
  const s = { rows: Array.from({ length: count }, (_, i): R => ({ id: `r${i}`, amount: 100 })) };
  const adapter = new InMemoryAdapter<R>({
    rows: s.rows,
    columns: [{ id: "amount", field: "amount", type: "number" }],
    getRowId: (r) => r.id,
  });
  const grid = createGrid<R>({
    adapter,
    getRowId: (r) => r.id,
    scheduler: clock,
    rowHeight: ROW,
    blockCache: { blockSize: 20 },
    prefetchRows: 0,
    overscanRows: 0,
    initialViewport: { containerHeight: ROW * VISIBLE, rowHeight: ROW },
    selection: scopedSelection(),
    ...(deferred && { live: deferredLive() }),
  });
  await clock.run(1_000);
  const set = (id: string, amount: number) => {
    s.rows = s.rows.map((r) => (r.id === id ? { ...r, amount } : r));
    adapter.setData(s.rows);
  };
  const during = async <T>(p: Promise<T>): Promise<T> => {
    await clock.run(1_000);
    return p;
  };
  const sum = async () => {
    const result = await during(
      getSelectionSummary(grid, {
        aggregations: [{ field: "amount", function: "sum", as: "amount" }] as never,
      }),
    );
    if (!result.ok) throw new Error(result.error.message);
    return `${Number(result.value.byDimension[0]!.value)} ${result.value.precision}`;
  };
  const action = async () => {
    const result = await during(materialiseSelection(grid, { limit: 1_000 }));
    return result.status === "ready" ? result.rows.reduce((n, r) => n + r.amount, 0) : -1;
  };
  return { clock, grid, adapter, s, set, sum, action };
};

describe("T-LV-43 the sum of the ticked rows", () => {
  for (const deferred of [true, false]) {
    for (const how of ["ticked", "select-all"] as const) {
      it(`${how}, ${deferred ? "while a change waits" : "without the option"}: not "exact" with another amount than the action gets`, async () => {
        const g = await setup(deferred);
        if (how === "ticked") g.grid.selectRows(["r1", "r2"]);
        else g.grid.selectAllMatching();
        await g.clock.run(1_000);
        const before = await g.sum();
        g.set("r1", 5_000);
        await g.clock.run(1_000);
        const after = await g.sum();
        const got = await g.action();
        expect(after).not.toBe(before);
        if (after.endsWith("exact")) expect(after).toBe(`${got} exact`);
        g.grid.destroy();
      });
    }
  }
});

describe("T-LV-43 the count of a select-all", () => {
  for (const deferred of [true, false]) {
    it(`${deferred ? "while inserts wait" : "without the option"}: not "exact" with another number than the action gets`, async () => {
      const g = await setup(deferred);
      g.grid.selectAllMatching();
      await g.clock.run(1_000);
      g.s.rows = [{ id: "new1", amount: 7 }, { id: "new2", amount: 7 }, ...g.s.rows];
      g.adapter.setData(g.s.rows);
      await g.clock.run(1_000);
      const count = g.grid.getSelectionCount();
      const pending = materialiseSelection(g.grid, { limit: 1_000 });
      await g.clock.run(1_000);
      const result = await pending;
      const got = result.status === "ready" ? result.rows.length : -1;
      if (count.precision === "exact") expect(count.value).toBe(got);
      g.grid.destroy();
    });
  }
});

describe("T-LV-43 the sum when it is asked for the first time while the change waits", () => {
  it("ticked rows: it is the one the action gets, or approximate", async () => {
    const g = await setup(true);
    g.grid.selectRows(["r1", "r2"]);
    await g.clock.run(1_000);
    g.set("r1", 5_000);
    await g.clock.run(1_000);
    const sum = await g.sum();
    expect([sum, await g.action()]).toEqual(["5100 exact", 5_100]);
    g.grid.destroy();
  });
});

describe("T-LV-49 rules that have a test of their own", () => {
  it("a row that moves to the place of a cursor is on the next page", async () => {
    const adapter = new InMemoryAdapter<R>({
      rows: [..."abcdefg"].map((id) => ({ id, amount: 0 })),
      columns: [{ id: "amount", field: "amount", type: "number" }],
      getRowId: (r) => r.id,
      capabilities: { pagination: "cursor" },
    });
    const ask = async (cursor?: string) => {
      const r = await adapter.getRows({
        range: { kind: "cursor", ...(cursor && { cursor }), direction: "next", limit: 3 },
      });
      if (!r.ok || r.value.kind !== "flat") throw new Error("no rows");
      return { ids: r.value.rows.map(({ id }) => id).join(""), next: r.value.nextCursor };
    };
    const { next } = await ask();
    adapter.setData([..."abcgdef"].map((id) => ({ id, amount: 0 })));
    expect((await ask(next)).ids).toBe("gde");
  });

  it("a ticked row that is not loaded has the value that waited, after a refresh (take)", async () => {
    const g = await setup(true, 400);
    g.grid.selectRows(["r1"]);
    g.grid.setViewport({ scrollTop: 0 });
    await g.clock.run(500);
    g.grid.setViewport({ scrollTop: 300 * ROW });
    await g.clock.run(1_000);
    g.set("r1", 5_000);
    g.grid.refresh();
    await g.clock.run(1_000);
    expect(g.grid.getSelectedRows().rows).toEqual([{ id: "r1", amount: 5_000 }]);
    expect(await g.sum()).toBe("5000 exact");
    g.grid.destroy();
  });

  it("a Shift-range whose rows are being read when the app shows what waits: it says so, ticks nothing, and can be made again", async () => {
    const g = await open(
      Array.from({ length: 200 }, () => ({})),
      { maxPage: 20 },
      { live: deferredLive(), selection: scopedSelection() },
    );
    const { grid, clock } = g;
    const said: RangeResult["status"][] = [];
    grid.events.rangeSelect.subscribe(({ result }) => said.push(result.status));
    grid.selectRows(["r2"]);
    await g.scroll(150);
    grid.markStale();
    let result: RangeResult | undefined;
    void selectRange(grid, "r155").then((answer) => (result = answer));
    expect(grid.getSnapshot().rangeResolving).toBe(true);
    await clock.run(50);
    grid.setLiveMode("apply");
    await clock.run(3_000);
    expect(result).toMatchObject({
      status: "error",
      error: { kind: "adapter", message: "The rows changed meanwhile." },
    });
    expect(said).toEqual(["error"]);
    expect([...grid.getSelection().include.keys()]).toEqual(["r2"]);
    expect(grid.getSnapshot()).toMatchObject({ selectionAnchorId: "r2" });
    expect(grid.getSnapshot().rangeResolving).toBeUndefined();
    void selectRange(grid, "r155").then((answer) => (result = answer));
    await clock.run(3_000);
    expect(result).toMatchObject({ status: "ok", count: 154, capped: false });
    expect(grid.getSelectionCount()).toEqual({ value: 154, precision: "exact" });
    grid.destroy();
  });
});
