/** P3 review: totals, empty grids, shrinking data and undo (findings 1, 2, 7 and 10). */
import { describe, expect, it } from "vitest";
import { gridError } from "../adapter/errors";
import {
  createTestServer,
  goTo,
  LATENCY,
  makeRows,
  mountServer,
  offsetsOf,
  ROW_PX,
  visibleIds,
} from "./fetch-server.harness";
import { open, type Item } from "./soak.harness";
import { internalOf } from "../grid/internal-grid-api";

describe("P3 review: empty and shrinking data", () => {
  it("refresh() refetches an empty grid", async () => {
    const server = createTestServer([]);
    const h = await mountServer(server);
    expect(h.grid.getSnapshot().queryState.kind).toBe("success");
    h.adapter.resetCalls();
    // INV-1: an empty grid at rest asks for nothing.
    await h.advance(LATENCY * 3);
    expect(h.adapter.calls).toEqual([]);

    server.rows = makeRows(30);
    h.grid.refresh();
    await h.settle();
    expect(offsetsOf(h)).toEqual([0]);
    await h.advance(LATENCY);
    expect(h.grid.getSnapshot().totalCount).toBe(30);
    expect(visibleIds(h)).toEqual(makeRows(20).map((r) => r.id));
    expect(h.adapter.calls).toHaveLength(1);
    h.destroy();
  });

  it("a failed refresh of an empty grid shows the error, and retry works", async () => {
    const server = createTestServer([]);
    const h = await mountServer(server);
    server.failWith = () => gridError("network", "down");
    h.grid.refresh();
    await h.settle();
    await h.advance(LATENCY);
    expect(h.grid.getSnapshot().queryState.kind).toBe("error");
    server.failWith = undefined;
    server.rows = makeRows(3);
    h.grid.retry();
    await h.settle();
    await h.advance(LATENCY);
    expect(h.grid.getSnapshot().queryState.kind).toBe("success");
    expect(visibleIds(h)).toEqual(["r0", "r1", "r2"]);
    h.destroy();
  });

  it("rows that disappear and come back are fetched again", async () => {
    const server = createTestServer(makeRows(1_000));
    const h = await mountServer(server);
    await goTo(h, 980);
    server.rows = makeRows(950);
    h.grid.refresh();
    await h.settle();
    await h.advance(LATENCY);
    await h.advance(LATENCY);
    expect(h.grid.getSnapshot().totalCount).toBe(950);
    server.rows = makeRows(1_000);
    h.grid.refresh();
    await h.settle();
    await h.advance(LATENCY);
    await h.advance(LATENCY);
    expect(h.grid.getSnapshot().totalCount).toBe(1_000);
    await goTo(h, 980);
    expect(visibleIds(h)).toHaveLength(20);
    expect(visibleIds(h).at(-1)).toBe("r999");
    expect(visibleIds(h)).not.toContain(undefined);
    h.destroy();
  });

  it("a grid that grows on refresh loads the newly visible rows without a scroll", async () => {
    const server = createTestServer(makeRows(10));
    const h = await mountServer(server, {
      initialViewport: { containerHeight: ROW_PX * 120, rowHeight: ROW_PX },
    });
    server.rows = makeRows(500);
    h.grid.refresh();
    await h.settle();
    await h.advance(LATENCY);
    await h.advance(LATENCY);
    expect(visibleIds(h)).toEqual(makeRows(120).map((r) => r.id));
    h.destroy();
  });

  it("E-24 a shrink while scrolled past the new end shows the server's count and its rows", async () => {
    const server = createTestServer(makeRows(1_000));
    const h = await mountServer(server);
    await goTo(h, 900);
    server.rows = makeRows(60);
    h.grid.refresh();
    await h.settle();
    await h.advance(LATENCY);
    await h.advance(LATENCY);
    const snap = h.grid.getSnapshot();
    expect(snap.totalCount).toBe(60);
    expect(snap.viewport.scrollTop).toBe(40 * ROW_PX);
    expect(visibleIds(h)).toEqual(
      makeRows(60)
        .slice(40)
        .map((r) => r.id),
    );
    // No ghosts of the rows past the new end.
    expect(h.grid.getLoadedRows().every((r) => r.n < 60)).toBe(true);
    h.destroy();
  });

  it("E-24 with an estimated count: an empty page past the end moves the end down", async () => {
    const server = createTestServer(makeRows(1_000), {
      capabilities: { totalCount: "approximate" },
    });
    const h = await mountServer(server);
    await goTo(h, 900);
    server.rows = makeRows(60);
    h.grid.refresh();
    await h.settle();
    for (let i = 0; i < 4; i += 1) await h.advance(LATENCY);
    expect(h.grid.getSnapshot().totalCount).toBe(60);
    expect(visibleIds(h)).not.toContain(undefined);
    h.destroy();
  });
});

describe("P3 review: undo and the memory of old queries", () => {
  const desc = [{ field: "n" as const, direction: "desc" as const }];

  it.each([
    // The rows were cached: only the sort itself was requested.
    { isLive: false, requests: 1 },
    // A live adapter told of changes to the sorted list only: the rows are read once more (D-P3-35).
    { isLive: true, requests: 2 },
  ])("undoing a sort before its response lands keeps the total and the rows: %o", async (is) => {
    const h = await mountServer(createTestServer(makeRows(100_000), { isLive: is.isLive }));
    h.adapter.resetCalls();
    h.grid.setSort(desc);
    await h.settle();
    h.grid.setSort([]);
    await h.settle();
    const snap = h.grid.getSnapshot();
    expect(snap.queryState.kind).toBe("success");
    expect(snap.totalCount).toBe(100_000);
    expect(h.grid.getRow("r0")?.n).toBe(0);
    expect(visibleIds(h)).toEqual(makeRows(20).map((r) => r.id));
    expect(h.adapter.calls).toHaveLength(is.requests);
    await h.advance(LATENCY);
    expect(h.grid.getSnapshot().totalCount).toBe(100_000);
    expect(h.adapter.calls).toHaveLength(is.requests);
    h.destroy();
  });

  it("undoing a filter back to an empty result settles", async () => {
    const h = await mountServer(createTestServer([]));
    h.grid.setSort(desc);
    await h.settle();
    h.grid.setSort([]);
    await h.settle();
    await h.advance(LATENCY);
    expect(h.grid.getSnapshot().queryState.kind).toBe("success");
    h.destroy();
  });

  it("the previous rows stay on screen (lastGood) through a run of query changes", async () => {
    const h = await mountServer(createTestServer(makeRows(1_000)));
    for (let i = 0; i < 12; i += 1) {
      h.grid.setFilter({ kind: "predicate", predicate: { field: "n", op: "gte", value: i + 1 } });
      await h.settle();
      const qs = h.grid.getSnapshot().queryState;
      expect(qs.kind).toBe("refreshing");
      if (qs.kind === "refreshing") expect(qs.lastGood?.rows.length).toBeGreaterThan(0);
      expect(h.grid.getSnapshot().rows.length).toBeGreaterThan(0);
      await h.advance(LATENCY);
      expect(visibleIds(h)[0]).toBe(`r${i + 1}`);
      expect(h.grid.getSnapshot().totalCount).toBe(1_000 - i - 1);
    }
    h.destroy();
  });
});

const many = (count: number, of: (i: number) => Partial<Item> = () => ({})): Partial<Item>[] =>
  Array.from({ length: count }, (_, i) => of(i));

describe("totals, second review", () => {
  it("T-BC-27 an older answer does not take back the count of a newer one", async () => {
    const g = await open(many(300), { maxPage: 10 });
    await g.clock.run(300);
    // The blocks above the visible rows (asked last) are slow; all are read before the insert.
    let nth = 0;
    Object.defineProperty(g.net, "ms", { get: () => ([2, 3].includes(nth++) ? 600 : 100) });
    g.grid.setViewport({ scrollTop: 288 * 32 });
    await g.clock.run(60);
    const row = { ...g.server.rows[0]!, id: "new", pos: 294.5 };
    g.server.rows.splice(295, 0, row);
    g.server.emit([{ kind: "row-insert", rowId: "new", row, index: 295 }]);
    await g.clock.run(3000);
    await g.scroll(289);
    expect(g.shown().at(-1)).toBe("r299");
    expect(g.problems()).toEqual([]);
  });

  for (const count of ["approximate", "none"] as const) {
    it(`T-BC-32 the end is found in a few requests, however far off it is (${count})`, async () => {
      const g = await open(
        many(4000, (i) => ({ region: i < 25 ? "R0" : "R1" })),
        { count },
      );
      for (let at = 400; at < 4000; at += 400) await g.scroll(at);
      await g.scroll(3900);
      g.log.length = 0;
      // The server loses nearly everything and nobody tells the grid.
      g.server.rows = g.server.rows.slice(0, 25);
      g.grid.refresh();
      for (let i = 0; i < 20; i += 1) {
        await g.clock.run(300);
        // The browser keeps its scroller inside the content.
        const end = Math.max(0, internalOf(g.grid)._displayRows().size() - 12);
        if (g.grid.getScroll().top > end * 32) g.grid.setViewport({ scrollTop: end * 32 });
      }
      expect(g.problems()).toEqual([]);
      expect(g.log.length).toBeLessThanOrEqual(12); // about log2(4000 / 30), not 4000 / 30
      const sent = g.log.length;
      await g.clock.run(5000);
      expect(g.log.length).toBe(sent);
    });
  }

  it("T-BC-32 a new query of a view without a count starts at its top", async () => {
    const g = await open(many(2000), { count: "none" }, { maxRowsPerRequest: 100 });
    for (let at = 60; at < 900; at += 60) await g.scroll(at);
    g.log.length = 0;
    g.grid.setFilter({ kind: "predicate", predicate: { field: "n", op: "lt", value: 15 } });
    await g.clock.run(1000);
    expect(g.log.length).toBeLessThanOrEqual(2);
    expect(g.shown()).toEqual(many(15).map((_, i) => `r${i}`));
  });

  it("T-BC-32 a shrink that leaves none of the loaded rows does not keep the old ones on screen", async () => {
    const g = await open(many(400), { maxBlocks: 6 });
    await g.scroll(380);
    g.server.rows = g.server.rows.slice(0, 30);
    g.grid.refresh();
    await g.clock.run(1000);
    // The browser keeps its scroller inside the content.
    expect(internalOf(g.grid)._displayRows().size()).toBe(30);
    g.grid.setViewport({ scrollTop: 18 * 32 });
    await g.clock.run(1000);
    expect(g.problems()).toEqual([]);
  });

  it("T-BC-27 an insert that a full page brought already does not end the view there", async () => {
    // 20 rows, two blocks. The page is read after two inserts and lands before their patches.
    const g = await open(many(19), { count: "none", maxPage: 10 });
    await g.scroll(8);
    const rows = [0, 1].map((i) => ({ ...g.server.rows[0]!, id: `new${i}`, pos: 100 + i }));
    g.server.rows.push(...rows);
    g.grid.refresh();
    await g.clock.run(1000);
    g.server.emit(
      rows.map((row, i) => ({ kind: "row-insert" as const, rowId: row.id, row, index: 19 + i })),
    );
    await g.clock.run(1000);
    expect(g.shown().at(-1)).toBe("new1");
    expect(g.problems()).toEqual([]);
  });
});
