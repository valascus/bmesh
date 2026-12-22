/** Third review: a search that is typed and cleared, and the answer of an aborted page. */
import { describe, expect, it } from "vitest";
import { Clock, ROW, VISIBLE } from "../fetch/soak.harness";
import { createGrid } from "../grid/create-grid";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { querySurface } from "../query/query-surface";
import { deferredLive } from "./deferred-live";

interface R {
  id: string;
  name: string;
}
const setup = async (deferred: boolean) => {
  const clock = new Clock();
  const net = { ms: 100 };
  const rows = Array.from(
    { length: 400 },
    (_, i): R => ({ id: `r${i}`, name: i % 2 ? "ab" : "cd" }),
  );
  const adapter = new InMemoryAdapter<R>({
    rows,
    columns: [{ id: "name", field: "name", type: "string" }],
    getRowId: (r) => r.id,
  });
  // It looks at the signal when it is asked, as InMemoryAdapter does, not when it answers.
  const getRows = adapter.getRows.bind(adapter);
  adapter.getRows = async (q, c) => {
    const answer = await getRows(q, c);
    await new Promise<void>((r) => clock.scheduleAfter(net.ms, r));
    return answer;
  };
  const grid = createGrid<R>({
    adapter,
    getRowId: (r) => r.id,
    scheduler: clock,
    rowHeight: ROW,
    filterDebounceMs: 0,
    querySurface: querySurface(),
    initialViewport: { containerHeight: ROW * VISIBLE, rowHeight: ROW },
    blockCache: { blockSize: 20 },
    prefetchRows: 20,
    overscanRows: 5,
    ...(deferred && { live: deferredLive() }),
  });
  await clock.run(1_000);
  const screen = () => {
    const { rows: own, rowsStartIndex, viewport } = grid.getSnapshot();
    const first = Math.floor(viewport.scrollTop / ROW) - rowsStartIndex;
    return own.slice(first, first + VISIBLE).map((r) => r.rowId);
  };
  return { clock, net, rows, adapter, grid, screen };
};

describe("a search that is typed and cleared before its answer, then a change", () => {
  for (const deferred of [true, false]) {
    it(deferred ? "deferred: after the apply" : "without the option", async () => {
      const g = await setup(deferred);
      g.grid.setSearch("ab");
      await g.clock.run(40);
      g.grid.setSearch("");
      await g.clock.run(1_000);
      expect(g.screen()).toEqual(g.rows.slice(0, VISIBLE).map((r) => r.id));
      // Two rows come: one that the search would find, one that it would not.
      const next = [
        ...g.rows.slice(0, 5),
        { id: "new-cd", name: "cd" },
        { id: "new-ab", name: "ab" },
        ...g.rows.slice(5),
      ];
      g.adapter.setData(next);
      await g.clock.run(1_000);
      const { live } = g.grid.getSnapshot();
      if (deferred) void g.grid.applyPending();
      await g.clock.run(3_000);
      const after = g.grid.getSnapshot().live;
      console.log({
        deferred,
        waiting: live?.pendingCount,
        stale: after?.stale,
        size: g.grid._displayRows().size(),
        server: next.length,
      });
      expect(g.screen()).toEqual(next.slice(0, VISIBLE).map((r) => r.id));
      expect(g.grid._displayRows().size()).toBe(next.length);
      g.grid.destroy();
    });
  }
});

describe("a new search, a scroll that drops its first page, and a change that waits", () => {
  for (const deferred of [true, false]) {
    it(`${deferred ? "deferred" : "without the option"}: the list has its size`, async () => {
      const g = await setup(deferred);
      g.grid.setViewport({ scrollTop: 150 * ROW });
      await g.clock.run(1_000);
      g.grid.setSearch("ab");
      await g.clock.run(50);
      g.grid.setViewport({ scrollTop: 10 * ROW });
      await g.clock.run(80);
      const next = g.rows.filter((r) => r.id !== "r101");
      g.adapter.setData(next);
      await g.clock.run(1_000);
      const found = next.filter((r) => r.name === "ab").length;
      const waiting = g.grid._displayRows().size();
      if (deferred) void g.grid.applyPending();
      await g.clock.run(3_000);
      const size = g.grid._displayRows().size();
      console.log({ deferred, waiting, size, found, live: g.grid.getSnapshot().live?.stale });
      expect(waiting).toBeGreaterThanOrEqual(found);
      expect(size).toBe(found);
      g.grid.destroy();
    });
  }
});
