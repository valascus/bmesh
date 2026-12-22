/** Third review: a page that is queued when an apply begins; changes in the order of another query. */
import { describe, expect, it } from "vitest";
import { Clock, open, prng, ROW, VISIBLE, type Item } from "../fetch/soak.harness";
import { createGrid } from "../grid/create-grid";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { deferredLive } from "./deferred-live";
import type { LivePatch } from "./patch";

type G = Awaited<ReturnType<typeof open>>;
const order = (g: G) => [...g.server.rows].sort((a, b) => a.pos - b.pos);
const insert = (g: G, id: string, pos: number): LivePatch<Item> => {
  const row: Item = { id, region: "R0", account: "A0", desk: null, n: 0, v: 0, pos };
  g.server.rows.push(row);
  return { kind: "row-insert", rowId: id, row, index: order(g).indexOf(row) };
};

describe("an apply soon after an apply, with a scroll between them", () => {
  for (const honours of [true, false]) {
    it(`the mark goes off, the adapter ${honours ? "honours" : "ignores"} the signal`, async () => {
      const marked: string[] = [];
      const wrong: string[] = [];
      for (let seed = 1; seed <= 200; seed += 1) {
        const rand = prng(seed);
        const int = (n: number) => Math.floor(rand() * n);
        const g = await open(
          Array.from({ length: 1_000 }, () => ({})),
          { maxPage: [10, 20, 40][int(3)]! },
          { live: deferredLive(), prefetchRows: 20 + int(3) * 40 },
        );
        g.net.honours = honours;
        await g.scroll(300);
        g.server.emit([insert(g, "a", 2.5)]);
        g.net.ms = 50 + int(250);
        void g.grid.applyPending();
        await g.clock.run(int(100));
        g.net.ms = 20 + int(200);
        g.server.emit([insert(g, "b", 2.6)]);
        g.grid.setViewport({ scrollTop: (270 + int(60)) * ROW });
        await g.clock.run(int(40));
        g.grid.setViewport({ scrollTop: int(900) * ROW });
        await g.clock.run(int(60));
        g.net.ms = 20 + int(200);
        let ok: boolean | undefined;
        void g.grid.applyPending().then((r) => (ok = r.ok));
        await g.clock.run(5_000);
        const { live, rows, rowsStartIndex, viewport } = g.grid.getSnapshot();
        const first = Math.floor(viewport.scrollTop / ROW);
        const got = rows
          .slice(first - rowsStartIndex)
          .slice(0, VISIBLE)
          .map((r) => r.rowId);
        const want = order(g)
          .slice(first, first + VISIBLE)
          .map((r) => r.id);
        if (live!.stale)
          marked.push(`seed ${seed}: ok ${ok}, ${live!.reason}, ${live!.pendingCount} wait`);
        if (got.join() !== want.join()) wrong.push(`seed ${seed}: ${got.join()} / ${want.join()}`);
        g.grid.destroy();
      }
      console.log({ honours, marked: marked.length, wrong: wrong.length });
      expect(wrong.slice(0, 2)).toEqual([]);
      expect(marked.slice(0, 3)).toEqual([]);
    });
  }
});

describe("a sort undone before its answer, then a row that comes far away in that order", () => {
  for (const deferred of [true, false]) {
    it(deferred ? "deferred" : "without the option", async () => {
      interface R {
        id: string;
        v: number;
      }
      const clock = new Clock();
      const rows: R[] = Array.from({ length: 1_000 }, (_, i) => ({
        id: `r${i}`,
        v: (i * 7919) % 1_000,
      }));
      const adapter = new InMemoryAdapter<R>({
        rows,
        columns: [{ id: "v", field: "v", type: "number" }],
        getRowId: (r) => r.id,
      });
      const getRows = adapter.getRows.bind(adapter);
      adapter.getRows = async (q, c) => {
        const answer = await getRows(q, c);
        await new Promise<void>((r) => clock.scheduleAfter(200, r));
        return answer;
      };
      const grid = createGrid<R>({
        adapter,
        getRowId: (r) => r.id,
        scheduler: clock,
        rowHeight: ROW,
        blockCache: { blockSize: 50 },
        initialViewport: { containerHeight: ROW * VISIBLE, rowHeight: ROW },
        ...(deferred && { live: deferredLive() }),
      });
      await clock.run(1_000);
      grid.setSort([{ field: "v", direction: "asc" }]);
      await clock.run(20);
      grid.setSort([]);
      await clock.run(1_000);
      const next = [...rows.slice(0, 5), { id: "new", v: 5_000 }, ...rows.slice(5)];
      adapter.setData(next);
      await clock.run(500);
      if (deferred) void grid.applyPending();
      await clock.run(3_000);
      const screen = grid
        .getSnapshot()
        .rows.slice(0, VISIBLE)
        .map((r) => r.rowId);
      console.log({ deferred, live: grid.getSnapshot().live, screen: screen.join() });
      expect(screen).toEqual(next.slice(0, VISIBLE).map((r) => r.id));
      grid.destroy();
    });
  }
});
