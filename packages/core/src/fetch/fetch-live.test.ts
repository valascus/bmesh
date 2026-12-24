/** P3 review: live inserts, deletes and moves over the block cache (findings 8 and 9). */
import { describe, expect, it } from "vitest";
import { gridError } from "../adapter/errors";
import type { Patch } from "../live/patch";
import type { FetchHarness } from "./fetch-determinism.harness";
import {
  createTestServer,
  goTo,
  jumpTo,
  LATENCY,
  makeRows,
  mountServer,
  ROW_PX,
  type ServerRow,
  shownIds,
  visibleIds,
} from "./fetch-server.harness";
import { open, type Item } from "./soak.harness";

const insert = (row: ServerRow, index: number): Patch<ServerRow> => ({
  kind: "row-insert",
  rowId: row.id,
  row,
  index,
});
const remove = (row: ServerRow, index: number): Patch<ServerRow> => ({
  kind: "row-delete",
  rowId: row.id,
  row,
  index,
});

/** Records every publication that shows a blank or repeated row inside the viewport. */
const watch = (h: FetchHarness<ServerRow>): string[] => {
  const bad: string[] = [];
  h.grid.subscribe(() => {
    const ids = visibleIds(h);
    if (ids.length === 0) bad.push("no rows");
    else if (ids.includes(undefined)) bad.push(`blank at ${ids.indexOf(undefined)}`);
    else if (new Set(ids).size !== ids.length) bad.push("repeated");
  });
  return bad;
};

describe("P3 review: live structural patches", () => {
  it("an insert shows at once, keeps the window and is confirmed by one refetch", async () => {
    const server = createTestServer(makeRows(1_000));
    const h = await mountServer(server);
    const bad = watch(h);
    h.adapter.resetCalls();
    const row = { id: "new", n: -1 };
    server.rows = [...server.rows.slice(0, 5), row, ...server.rows.slice(5)];
    server.emit([insert(row, 5)]);
    await h.settle();
    const expected = server.rows.slice(0, 20).map((r) => r.id);
    expect(visibleIds(h)).toEqual(expected);
    expect(h.grid.getSnapshot().totalCount).toBe(1_001);
    await h.advance(LATENCY);
    expect(visibleIds(h)).toEqual(expected);
    expect(h.adapter.calls).toHaveLength(1);
    expect(h.grid.getSnapshot().totalCount).toBe(1_001);
    expect(bad).toEqual([]);
    h.destroy();
  });

  it("deletes shrink the total, and a row appended at the end appears", async () => {
    const server = createTestServer(makeRows(60));
    const h = await mountServer(server);
    const bad = watch(h);
    for (let i = 0; i < 20; i += 1) {
      const gone = server.rows[3]!;
      server.rows = server.rows.filter((r) => r !== gone);
      server.emit([remove(gone, 3)]);
      await h.settle();
      expect(h.grid.getSnapshot().totalCount).toBe(59 - i);
      expect(visibleIds(h)).toEqual(server.rows.slice(0, 20).map((r) => r.id));
    }
    await h.advance(LATENCY);
    await h.advance(LATENCY);
    expect(h.grid.getSnapshot().totalCount).toBe(40);
    const last = { id: "last", n: 999 };
    server.rows = [...server.rows, last];
    server.emit([insert(last, 40)]);
    await h.settle();
    await goTo(h, 21);
    await h.advance(LATENCY);
    expect(h.grid.getSnapshot().totalCount).toBe(41);
    expect(visibleIds(h).at(-1)).toBe("last");
    expect(bad).toEqual([]);
    h.destroy();
  });

  it("the first row of an empty grid appears, and deleting the last one empties it", async () => {
    const server = createTestServer([]);
    const h = await mountServer(server);
    const row = { id: "only", n: 1 };
    server.rows = [row];
    server.emit([insert(row, 0)]);
    await h.settle();
    await h.advance(LATENCY);
    expect(visibleIds(h)).toEqual(["only"]);
    server.rows = [];
    server.emit([remove(row, 0)]);
    await h.settle();
    await h.advance(LATENCY);
    expect(h.grid.getLoadedRows()).toEqual([]);
    expect(h.grid.getSnapshot().queryState.kind).toBe("success");
    h.destroy();
  });

  it("an insert above a window that spans blocks never blanks or repeats a row", async () => {
    const server = createTestServer(makeRows(1_000), { capabilities: { maxPageSize: 50 } });
    const h = await mountServer(server);
    await goTo(h, 90);
    const bad = watch(h);
    // The blocks of the refetch land one by one, the later one first.
    server.latency = (r) => (r.kind === "offset" && r.offset >= 100 ? 50 : 150);
    const row = { id: "new", n: -1 };
    server.rows = [row, ...server.rows];
    server.emit([insert(row, 0)]);
    await h.settle();
    // The rows on screen keep their place (INV-24): row 90 is row 91 now.
    const expected = server.rows.slice(91, 111).map((r) => r.id);
    expect(visibleIds(h)).toEqual(expected);
    await h.advance(50);
    await h.advance(100);
    expect(visibleIds(h)).toEqual(expected);
    const gone = server.rows[0]!;
    server.rows = server.rows.slice(1);
    server.emit([remove(gone, 0)]);
    await h.settle();
    await h.advance(50);
    await h.advance(100);
    expect(visibleIds(h)).toEqual(server.rows.slice(90, 110).map((r) => r.id));
    expect(bad).toEqual([]);
    h.destroy();
  });

  it("a move keeps the window and lands in the new place", async () => {
    const server = createTestServer(makeRows(100));
    const h = await mountServer(server);
    const bad = watch(h);
    const moved = server.rows[2]!;
    const rest = server.rows.filter((r) => r !== moved);
    server.rows = [...rest.slice(0, 10), moved, ...rest.slice(10)];
    server.emit([{ kind: "row-move", rowId: moved.id, fromIndex: 2, toIndex: 10 }]);
    await h.settle();
    const expected = server.rows.slice(0, 20).map((r) => r.id);
    expect(visibleIds(h)).toEqual(expected);
    await h.advance(LATENCY);
    expect(visibleIds(h)).toEqual(expected);
    expect(h.grid.getSnapshot().totalCount).toBe(100);
    expect(bad).toEqual([]);
    h.destroy();
  });

  it("an insert while the window is in flight never leaves rows off by one", async () => {
    const server = createTestServer(makeRows(10_000), { readAt: "request" });
    const h = await mountServer(server);
    await jumpTo(h, 5_000);
    const row = { id: "new", n: -1 };
    server.rows = [row, ...server.rows];
    server.emit([insert(row, 0)]);
    await h.settle();
    await h.advance(LATENCY);
    await h.advance(LATENCY);
    expect(visibleIds(h)).toEqual(server.rows.slice(5_000, 5_020).map((r) => r.id));
    expect(h.grid.getSnapshot().totalCount).toBe(10_001);
    h.destroy();
  });

  it("a stream of inserts faster than the server still loads the window", async () => {
    const server = createTestServer(makeRows(10_000), { readAt: "request" });
    const h = await mountServer(server);
    await jumpTo(h, 5_000);
    let seen = 0;
    let first: string | undefined;
    for (let i = 0; i < 20; i += 1) {
      const row = { id: `new${i}`, n: -1 };
      server.rows = [row, ...server.rows];
      server.emit([insert(row, 0)]);
      await h.settle();
      await h.advance(30);
      if (shownIds(h).size > 0 && visibleIds(h)[0]?.startsWith("r4")) seen += 1;
      if (seen === 1) [first] = visibleIds(h);
    }
    expect(seen).toBeGreaterThan(5);
    await h.advance(LATENCY);
    await h.advance(LATENCY);
    await h.advance(LATENCY);
    // The rows that came first keep their place, however many come in above them (INV-24).
    const at = server.rows.findIndex((r) => r.id === first);
    expect(at).toBeGreaterThan(5_000);
    expect(visibleIds(h)).toEqual(server.rows.slice(at, at + 20).map((r) => r.id));
    h.destroy();
  });

  it("random scrolls, patches, refreshes and failures always settle on the server's rows", async () => {
    for (let seed = 1; seed <= 6; seed += 1) {
      let state = seed;
      const random = (n: number): number => {
        state = (state * 1664525 + 1013904223) % 4294967296;
        return Math.floor((state / 4294967296) * n);
      };
      let failing = false;
      const server = createTestServer(makeRows(400 + random(400)), {
        readAt: "request",
        latency: () => 20 + random(120),
        abortDelay: seed % 2 === 0 ? 50 : undefined,
        capabilities: seed % 3 === 0 ? {} : { maxPageSize: 50 },
        failWith: () => (failing ? gridError("network", "down") : undefined),
      });
      const h = await mountServer(server);
      const warnings: string[] = [];
      h.grid.diagnostics.subscribeWarnings((w) => {
        if (w.kind === "duplicate-fetch") warnings.push(w.kind);
      });
      let next = 0;
      for (let step = 0; step < 60; step += 1) {
        const op = random(8);
        const at = random(server.rows.length);
        if (op <= 2) h.grid.setViewport({ scrollTop: at * ROW_PX });
        else if (op === 3) {
          const row = { id: `n${(next += 1)}`, n: 10_000 + next };
          server.rows = [...server.rows.slice(0, at), row, ...server.rows.slice(at)];
          server.emit([insert(row, at)]);
        } else if (op === 4) {
          const row = server.rows[at]!;
          server.rows = server.rows.filter((r) => r !== row);
          server.emit([remove(row, at)]);
        } else if (op === 5) h.grid.refresh();
        else if (op === 6) failing = !failing;
        else h.grid.retry();
        if (random(2) === 0) h.scheduler.tick();
        else await h.advance(random(90));
      }
      failing = false;
      for (let i = 0; i < 12; i += 1) await h.advance(200);
      h.grid.refresh();
      for (let i = 0; i < 6; i += 1) await h.advance(200);
      const snap = h.grid.getSnapshot();
      const first = Math.floor(snap.viewport.scrollTop / ROW_PX);
      const label = `seed ${seed}`;
      expect(snap.queryState.kind, label).toBe("success");
      expect(snap.queryState, label).not.toHaveProperty("blockError");
      expect(snap.totalCount, label).toBe(server.rows.length);
      expect(visibleIds(h), label).toEqual(
        server.rows.slice(first, first + visibleIds(h).length).map((r) => r.id),
      );
      expect(warnings, label).toEqual([]);
      // INV-1: at rest, nothing more is asked.
      h.adapter.resetCalls();
      await h.advance(1_000);
      expect(h.adapter.calls, label).toEqual([]);
      h.destroy();
    }
  }, 30_000);

  it("INV-1 a patch past the window fetches nothing", async () => {
    const server = createTestServer(makeRows(10_000));
    const h = await mountServer(server);
    h.adapter.resetCalls();
    const row = { id: "new", n: -1 };
    server.rows = [...server.rows.slice(0, 9_000), row, ...server.rows.slice(9_000)];
    server.emit([insert(row, 9_000)]);
    await h.settle();
    await h.advance(LATENCY);
    expect(h.adapter.calls).toEqual([]);
    expect(h.grid.getSnapshot().totalCount).toBe(10_001);
    h.destroy();
  });
});

const many = (count: number, of: (i: number) => Partial<Item> = () => ({})): Partial<Item>[] =>
  Array.from({ length: count }, (_, i) => of(i));

describe("live patches of every flat view, second review", () => {
  it("T-BC-21 a live delete does not freeze the window of a cursor view", async () => {
    const g = await open(many(60), { pagination: "cursor" });
    const row = g.server.rows[3]!;
    g.server.rows = g.server.rows.filter((r) => r !== row);
    g.server.emit([{ kind: "row-delete", rowId: row.id, row, index: 3 }]);
    await g.clock.run(1000);
    await g.scroll(30);
    expect(g.problems()).toEqual([]);
  });

  it("T-BC-21 a live delete does not freeze the window of a view without a count", async () => {
    const g = await open(many(60), { count: "none" });
    const row = g.server.rows[3]!;
    g.server.rows = g.server.rows.filter((r) => r !== row);
    g.server.emit([{ kind: "row-delete", rowId: row.id, row, index: 3 }]);
    await g.clock.run(1000);
    await g.scroll(20);
    await g.scroll(40);
    expect(g.problems()).toEqual([]);
  });

  for (const kind of ["row-insert", "row-delete"] as const) {
    it(`T-BC-22 a ${kind} in the first page of a cursor view with two pages keeps the rows`, async () => {
      const g = await open(many(150), { pagination: "cursor" }, { maxRowsPerRequest: 100 });
      await g.scroll(80); // the second page
      expect(g.grid.getLoadedRowIds()).toHaveLength(150);
      await g.scroll(0);
      const row =
        kind === "row-insert" ? { ...g.server.rows[5]!, id: "new", pos: 4.5 } : g.server.rows[5]!;
      if (kind === "row-insert") g.server.rows.splice(5, 0, row);
      else g.server.rows.splice(5, 1);
      g.server.emit([{ kind, rowId: row.id, row, index: 5 }]);
      await g.clock.run(2000);
      expect(g.problems()).toEqual([]);
    });
  }

  it("T-BC-23 a cell update that overtakes the answer with that row is not lost", async () => {
    const g = await open(many(300), { blockSize: 50 }, { enabled: false });
    g.grid.start();
    await g.clock.run(60); // read by the server, still on its way
    const row = g.server.rows[2]!;
    g.server.rows[2] = { ...row, v: 7 };
    g.server.emit([{ kind: "cell-update", rowId: "r2", field: "v", value: 7, previousValue: 0 }]);
    await g.clock.run(2000);
    expect(g.problems()).toEqual([]);
  });

  it("T-BC-24 a delete that overtakes the page of a cursor view is not lost", async () => {
    const g = await open(many(60), { pagination: "cursor" }, { enabled: false });
    g.grid.start();
    await g.clock.run(60);
    const row = g.server.rows[2]!;
    g.server.rows = g.server.rows.filter((r) => r !== row);
    g.server.emit([{ kind: "row-delete", rowId: row.id, row, index: 2 }]);
    await g.clock.run(2000);
    expect(g.problems()).toEqual([]);
  });

  for (const view of [{ pagination: "cursor" }, { count: "none" }] as const) {
    it(`T-BC-25 a row appended to a loaded view shows (${Object.values(view)[0]})`, async () => {
      const g = await open(many(8), view);
      const row = { ...g.server.rows[0]!, id: "new", pos: 1000 };
      g.server.rows.push(row);
      g.server.emit([{ kind: "row-insert", rowId: "new", row, index: 8 }]);
      await g.clock.run(3000);
      expect(g.shown().at(-1)).toBe("new");
    });
  }

  it("T-BC-23 cell patches faster than the server cost no request and are never taken back (D-P3-23)", async () => {
    const g = await open(many(300), {}, { enabled: false });
    g.grid.start();
    let v = 0;
    for (let i = 0; i < 40; i += 1) {
      await g.clock.run(20);
      const row = g.server.rows[2]!;
      g.server.rows[2] = { ...row, v: (v += 1) };
      g.server.emit([
        { kind: "cell-update", rowId: "r2", field: "v", value: v, previousValue: row.v },
      ]);
    }
    await g.clock.run(1000);
    expect(g.log).toHaveLength(1);
    expect(g.problems()).toEqual([]);
  });

  it("T-BC-24 structural patches faster than the server: a bounded number of requests, none at rest", async () => {
    for (const view of [{}, { pagination: "cursor" }, { count: "none" }] as const) {
      const g = await open(many(200), view);
      g.log.length = 0;
      for (let i = 0; i < 50; i += 1) {
        const row = { ...g.server.rows[0]!, id: `new${i}`, pos: -1 - i };
        g.server.rows.unshift(row);
        g.server.emit([{ kind: "row-insert", rowId: row.id, row, index: 0 }]);
        await g.clock.run(30);
      }
      await g.clock.run(1000);
      // 1.5 s of patches at 100 ms per answer: one request at a time, each block restarted once.
      expect(g.log.length, JSON.stringify(view)).toBeLessThanOrEqual(20);
      expect(g.problems(), JSON.stringify(view)).toEqual([]);
      const sent = g.log.length;
      await g.clock.run(5000);
      expect(g.log.length, JSON.stringify(view)).toBe(sent);
    }
  });

  it("T-BC-28 a patch queued before a query change does not misplace the rows of the new view", async () => {
    const g = await open(many(300, (i) => ({ n: 299 - i })));
    await g.scroll(150);
    // Another order and back, before the answer: the rows of the first view are kept for this.
    g.grid.setSort([{ field: "n", direction: "asc" }]);
    await g.clock.run(20);
    const row = g.server.rows[299]!; // first in the order of `n`, last in the server's
    g.server.rows = g.server.rows.filter((r) => r !== row);
    g.server.emit([{ kind: "row-delete", rowId: row.id, row, index: 0 }]);
    g.grid.setSort(undefined);
    await g.clock.run(2000);
    expect(g.problems()).toEqual([]);
  });

  it("T-BC-28 rows kept for an undone query change follow the patches and refreshes meanwhile", async () => {
    for (const how of ["refresh", "patch"] as const) {
      const g = await open(many(300));
      g.grid.setSort([{ field: "n", direction: "desc" }]);
      await g.clock.run(20);
      const row = g.server.rows[0]!;
      g.server.rows = g.server.rows.slice(1);
      if (how === "refresh") g.grid.refresh();
      else g.server.emit([{ kind: "row-delete", rowId: row.id, row, index: 299 }]);
      await g.clock.run(20);
      g.grid.setSort(undefined);
      await g.clock.run(2000);
      expect(g.shown()[0], how).toBe("r1");
      expect(g.problems(), how).toEqual([]);
    }
  });

  for (const groupBy of [[], ["region"]]) {
    const view = groupBy.length === 0 ? "flat" : "grouped";
    it(`T-BC-29 ${view}: start() makes up for the patches sent while the grid was stopped`, async () => {
      const g = await open(many(60), { groupBy });
      if (groupBy.length > 0) {
        g.grid.toggleGroup(g.shown()[0]!);
        await g.clock.run(1000);
      }
      const change = (v: number): void => {
        const row = g.server.rows[2]!;
        g.server.rows[2] = { ...row, v };
        g.server.emit([
          { kind: "cell-update", rowId: "r2", field: "v", value: v, previousValue: row.v },
        ]);
      };
      change(1); // queued when the grid stops
      g.grid.stop();
      change(2); // not heard
      await g.clock.run(500);
      g.log.length = 0;
      g.grid.start();
      expect(g.shown().length).toBeGreaterThan(0);
      await g.clock.run(2000);
      expect(g.problems()).toEqual([]);
      expect(g.log.length).toBeLessThanOrEqual(2);
    });
  }

  it("T-BC-22 a move inside a cursor view also outdates the blocks after it", async () => {
    // The move keeps the row count, but the block after it starts where the changed one ends.
    const g = await open(many(150), { pagination: "cursor" }, { maxRowsPerRequest: 100 });
    await g.scroll(100);
    const row = { ...g.server.rows[95]!, pos: 200 }; // to the end, over the edge of a block
    g.server.rows[95] = row;
    g.server.emit([{ kind: "row-move", rowId: row.id, fromIndex: 95, toIndex: 149 }]);
    await g.clock.run(3000);
    await g.scroll(120);
    expect(g.problems()).toEqual([]);
    expect(g.shown().at(-1)).toBeDefined();
  });
});
