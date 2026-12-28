/** An answer is judged by the list it was asked for, and a push belongs to the query it was made for. */
import { describe, expect, it } from "vitest";
import { Clock, open, prng, ROW, VISIBLE, type Item } from "../fetch/soak.harness";
import { createGrid } from "../grid/create-grid";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { querySurface } from "../query/query-surface";
import { deferredLive } from "./deferred-live";
import type { LivePatch } from "./patch";
import { internalOf } from "../grid/internal-grid-api";

type G = Awaited<ReturnType<typeof open>>;
const order = (g: G) => [...g.server.rows].sort((a, b) => a.pos - b.pos);
const insert = (g: G, id: string, pos: number): LivePatch<Item> => {
  const row: Item = { id, region: "R0", account: "A0", desk: null, n: 0, v: 0, pos };
  g.server.rows.push(row);
  return { kind: "row-insert", rowId: id, row, index: order(g).indexOf(row) };
};

describe("T-LV-45 an apply soon after an apply, with a scroll between them", () => {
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
      expect(wrong.slice(0, 2)).toEqual([]);
      expect(marked.slice(0, 3)).toEqual([]);
    });
  }
});

describe("T-LV-44 a sort undone before its answer, then a row that comes far away in that order", () => {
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
      expect(screen).toEqual(next.slice(0, VISIBLE).map((r) => r.id));
      grid.destroy();
    });
  }
});

interface R {
  id: string;
  name: string;
}
const setup = async (deferred: boolean) => {
  const clock = new Clock();
  const net = { ms: 100 };
  const rows = Array.from({ length: 400 }, (_, i): R => ({
    id: `r${i}`,
    name: i % 2 ? "ab" : "cd",
  }));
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

describe("T-LV-44 a search that is typed and cleared before its answer, then a change", () => {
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
      if (deferred) void g.grid.applyPending();
      await g.clock.run(3_000);
      expect(g.screen()).toEqual(next.slice(0, VISIBLE).map((r) => r.id));
      expect(internalOf(g.grid)._displayRows().size()).toBe(next.length);
      g.grid.destroy();
    });
  }
});

describe("T-LV-45 a new search, a scroll that drops its first page, and a change that waits", () => {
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
      const waiting = internalOf(g.grid)._displayRows().size();
      if (deferred) void g.grid.applyPending();
      await g.clock.run(3_000);
      const size = internalOf(g.grid)._displayRows().size();
      expect(waiting).toBeGreaterThanOrEqual(found);
      expect(size).toBe(found);
      g.grid.destroy();
    });
  }
});
interface Sorted {
  id: string;
  v: number;
}
const undoneSort = async (
  live: { live: ReturnType<typeof deferredLive> } | undefined,
  how: "insert" | "delete" | "move",
  after = 20,
) => {
  const clock = new Clock();
  let rows: Sorted[] = Array.from({ length: 300 }, (_, i) => ({
    id: `r${i}`,
    v: (i * 7919) % 300,
  }));
  const adapter = new InMemoryAdapter<Sorted>({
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
  const grid = createGrid<Sorted>({
    adapter,
    getRowId: (r) => r.id,
    scheduler: clock,
    rowHeight: ROW,
    filterDebounceMs: 0,
    initialViewport: { containerHeight: ROW * VISIBLE, rowHeight: ROW },
    ...live,
  });
  await clock.run(1_000);
  grid.setSort([{ field: "v", direction: "asc" }]);
  await clock.run(after);
  grid.setSort([]);
  await clock.run(1_000);
  if (how === "insert") rows = [...rows.slice(0, 5), { id: "new", v: -1 }, ...rows.slice(5)];
  if (how === "delete") rows = rows.filter((r) => r.id !== "r4");
  if (how === "move") rows = [...rows.slice(0, 2), ...rows.slice(3, 9), rows[2]!, ...rows.slice(9)];
  adapter.setData(rows);
  await clock.run(500);
  const state = () => {
    const snap = grid.getSnapshot() as { live?: { stale: boolean; pendingCount: number } };
    return snap.live && `${snap.live.stale}/${snap.live.pendingCount}`;
  };
  const api = grid as { applyPending?: () => Promise<{ ok: boolean }> };
  const got: unknown[] = [];
  for (let i = 0; live && i < 3; i += 1) {
    void api.applyPending!();
    await clock.run(2_000);
    got.push(state());
  }
  const { rows: own, rowsStartIndex } = grid.getSnapshot();
  const screen = own.slice(0 - rowsStartIndex, VISIBLE).map((r) => r.rowId);
  grid.destroy();
  return { screen, want: rows.slice(0, VISIBLE).map((r) => r.id), state: got[0] };
};

describe("T-LV-44 a sort that is undone, then a change", () => {
  for (const after of [20, 1_000]) {
    for (const how of ["insert", "delete", "move"] as const) {
      it(`without the option: ${how}, undone after ${after} ms`, async () => {
        const { screen, want } = await undoneSort(undefined, how, after);
        expect(screen).toEqual(want);
      });
      it(`deferred: ${how}, undone after ${after} ms`, async () => {
        const { screen, want, state } = await undoneSort({ live: deferredLive() }, how, after);
        expect(screen).toEqual(want);
        expect(state).toBe("false/0");
      });
    }
  }
});

describe("T-LV-44 an adapter that does not name the query of its patches", () => {
  for (const deferred of [true, false]) {
    it(`${deferred ? "deferred" : "without the option"}: they are about the last one it was asked for`, async () => {
      const g = await open(
        Array.from({ length: 100 }, (_, i) => ({ n: 99 - i })),
        {},
        deferred ? { live: deferredLive() } : {},
      );
      g.grid.setSort([{ field: "n", direction: "asc" }]);
      await g.clock.run(50);
      g.grid.setSort([]);
      // The grid has not asked again yet. First on screen, last in the order of the sort that was taken back.
      const patch = insert(g, "new", -1) as { row: Item; index: number };
      patch.row.n = 1_000;
      g.server.emit([{ ...patch, index: 100 } as never]);
      await g.clock.run(1_000);
      if (deferred) void g.grid.applyPending();
      await g.clock.run(1_000);
      expect(g.grid.getSnapshot().rows[0]!.rowId).toBe("new");
      expect(g.problems()).toEqual([]);
      g.grid.destroy();
    });
  }
});

describe("an apply whose page was answered and waits for the page next to it", () => {
  it("is not over with that: its rows are not in the list yet (soak seed 170155)", async () => {
    const g = await open(
      Array.from({ length: 200 }, () => ({})),
      { maxPage: 10 },
      { live: deferredLive(), prefetchRows: 0, overscanRows: 0 },
    );
    for (let top = 0; top < 130; top += 10) await g.scroll(top);
    await g.scroll(0);
    // One row less on the server, and nobody says which.
    g.server.rows.pop();
    for (const observer of g.server.observers) observer.onInvalidate?.();
    let isDone = false;
    void g.grid.applyPending().then(() => (isDone = true));
    await g.clock.run(20);
    // The user goes on before its answer: only the second one of the two pages there comes soon.
    let requests = 0;
    Object.defineProperty(g.net, "ms", { get: () => ((requests += 1) === 2 ? 20 : 600) });
    g.grid.setViewport({ scrollTop: 105 * ROW });
    await g.clock.run(200);
    expect(requests).toBe(2);
    g.grid.setViewport({ scrollTop: 110 * ROW }); // asks for the next page
    await g.clock.run(100);
    expect(isDone).toBe(false);
    expect(g.grid.getSnapshot().live!.stale).toBe(true);
    await g.clock.run(3_000);
    expect(isDone).toBe(true);
    expect(g.grid.getSnapshot().live!.stale).toBe(false);
    expect(g.problems()).toEqual([]);
    g.grid.destroy();
  });
});

describe("a place at the end of a list that has no count", () => {
  it("a list without a count, of which an apply took a row away and the pages after it were refused: the place at its end is read", async () => {
    const g = await open(
      Array.from({ length: 150 }, () => ({})),
      { count: "none", maxPage: 20 },
      { live: deferredLive() },
    );
    const { grid, clock, server, log } = g;
    expect(grid.getLoadedRowIds().length).toBe(40);
    // A loaded row goes behind what was read.
    const [row] = server.rows.splice(13, 1);
    server.rows.splice(80, 0, row!);
    server.rows.forEach((r, i) => (r.pos = i));
    server.emit([{ kind: "row-move", rowId: row!.id, fromIndex: 13, toIndex: 80 }]);
    await clock.run(100);
    grid.setViewport({ scrollTop: 24 * ROW });
    void grid.applyPending();
    await clock.run(20);
    for (const observer of server.observers) observer.onInvalidate?.("changed");
    const sent = log.length;
    // While the pages are on their way: what they bring does not fit the list any more.
    grid.setViewport({ scrollTop: 28 * ROW });
    await clock.run(3_000);
    const { rows, rowsStartIndex, viewport } = grid.getSnapshot();
    expect(viewport.scrollTop).toBe(28 * ROW);
    expect(rowsStartIndex + rows.length).toBeGreaterThanOrEqual(40);
    expect(rows.every(({ kind }) => kind === "data")).toBe(true);
    expect(log.slice(sent).map(({ reason }) => reason)).toContainEqual(
      expect.objectContaining({ detail: "newer-list" }),
    );
    // Once: at rest nothing more is asked for.
    const now = log.length;
    await clock.run(3_000);
    expect(log.length).toBe(now);
    grid.destroy();
  });
});
