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

  it("undoing a sort before its response lands keeps the total and the rows", async () => {
    const h = await mountServer(createTestServer(makeRows(100_000)));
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
    // The rows were cached: only the sort itself was requested.
    expect(h.adapter.calls).toHaveLength(1);
    await h.advance(LATENCY);
    expect(h.grid.getSnapshot().totalCount).toBe(100_000);
    expect(h.adapter.calls).toHaveLength(1);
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
