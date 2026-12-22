/**
 * Requests for child rows follow the rules of the blocks (phase v2-03 D-P3-10 to D-P3-29): one
 * request path, one cap, nothing asked twice, nothing asked for what is not on display.
 */
import { describe, expect, it, vi } from "vitest";
import { createRequestScheduler } from "../fetch/request-scheduler";
import { open, type Config, type Item } from "../fetch/soak.harness";
import { createGrid } from "../grid/create-grid";
import type { CreateGridOptions } from "../grid/grid-api";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { childRows } from "./child-rows";

const parents = (count: number, lines = 2): Partial<Item>[] =>
  Array.from({ length: count }, () => ({ childCount: lines, lineValue: 1 }));

const start = async (
  rows: readonly Partial<Item>[],
  config: Partial<Config> = {},
  options: Partial<CreateGridOptions<Item>> = {},
) => {
  const view = await open(rows, { lines: true, ...config }, { childRows: childRows(), ...options });
  const { grid, log, server } = view;
  return {
    ...view,
    toggle(id: string) {
      server.opened.add(id);
      expect(grid.toggleChildren(id).ok).toBe(true);
    },
    /** Requests for lines, as `parent` or `parent aborted`. */
    asked: (): string[] =>
      log
        .filter((r) => r.reason?.kind === "row-children")
        .map((r) => `${r.path.slice("children:".length)}${r.aborted ? " aborted" : ""}`),
    under: (id: string): string[] =>
      grid
        .getSnapshot()
        .rows.flatMap((r) => (r.kind === "child" && r.parentRowId === id ? [r.rowId] : [])),
    patch(id: string, change: Partial<Item>) {
      const row = server.rows.find((r) => r.id === id)!;
      const next = { ...row, ...change };
      server.rows[server.rows.indexOf(row)] = next;
      server.emit([{ kind: "row-update", rowId: id, row: next, previousRow: row }]);
    },
  };
};

describe("child rows are opt-in", () => {
  it("T-TR-08 without the option, asking for the state warns once, on the console and to subscribers", () => {
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    const grid = createGrid<{ id: string }>({
      adapter: new InMemoryAdapter({
        rows: [{ id: "a" }],
        columns: [{ id: "id", field: "id", type: "string" }],
        getRowId: (r) => r.id,
      }),
      getRowId: (r) => r.id,
    });
    const seen: string[] = [];
    grid.diagnostics.subscribeWarnings((w) => seen.push(w.kind));
    expect(grid.getChildRowsState("a")).toBeUndefined();
    expect(grid.getChildRowsState("a")).toBeUndefined();
    expect(seen).toEqual(["option-missing"]);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]![0]).toContain("childRows: childRows()");
    grid.destroy();
    log.mockRestore();
  });

  it("T-TR-08 without the option there are none, and the methods return an error", async () => {
    const rows = [{ id: "a", childCount: 2 }];
    const adapter = Object.assign(
      new InMemoryAdapter({
        rows,
        columns: [{ id: "id", field: "id", type: "string" }],
        getRowId: (r) => r.id,
      }),
      { getChildren: () => Promise.reject(new Error("never asked")) },
    );
    const grid = createGrid({ adapter, getRowId: (r) => r.id });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(grid.getSnapshot().rows).toEqual([{ kind: "data", rowId: "a", row: rows[0] }]);
    for (const result of [
      grid.toggleChildren("a"),
      grid.retryChildren("a"),
      grid.invalidateRow("a"),
    ]) {
      expect(result).toMatchObject({ ok: false, error: { kind: "validation" } });
    }
    expect(grid.getChildRowsState("a")).toBeUndefined();
    expect(grid._childRowCount()).toBeUndefined();
    grid.destroy();
  });

  it("T-TR-08 with the option and an adapter without getChildren there are none either", async () => {
    const { grid } = await start(parents(3), { lines: false });
    expect(grid.toggleChildren("r0").ok).toBe(false);
    expect(grid.getSnapshot().rows[0]).not.toHaveProperty("tree");
    grid.destroy();
  });
});

describe("requests for child rows", () => {
  it("T-TR-09 share the concurrency cap of the grid's requests", async () => {
    const requestScheduler = createRequestScheduler({ maxConcurrent: 2 });
    const { grid, log, clock, toggle, asked } = await start(parents(12), {}, { requestScheduler });
    for (const id of ["r0", "r1", "r2", "r3"]) toggle(id);
    let most = 0;
    await clock.run(1000, () => {
      most = Math.max(most, log.filter((r) => r.open).length);
    });
    expect(most).toBe(2);
    expect(asked()).toEqual(["r0", "r1", "r2", "r3"]);
    expect(grid._childRowCount()).toBe(8);
    grid.destroy();
    expect(requestScheduler.getMetrics()).toMatchObject({ running: 0, queued: 0 });
  });

  it("T-TR-10 collapsing aborts the request; a queued one is never sent", async () => {
    const requestScheduler = createRequestScheduler({ maxConcurrent: 1 });
    const { grid, clock, toggle, asked, under } = await start(
      parents(12),
      {},
      { requestScheduler },
    );
    toggle("r0");
    toggle("r1");
    await clock.run(20);
    grid.toggleChildren("r0");
    grid.toggleChildren("r1");
    await clock.run(500);
    expect(asked()).toEqual(["r0 aborted"]);
    expect(grid.getChildRowsState("r0")).toBeUndefined();
    toggle("r0");
    await clock.run(500);
    expect(asked()).toEqual(["r0 aborted", "r0"]);
    expect(under("r0")).toEqual(["r0/1", "r0/2"]);
    grid.destroy();
  });

  it("T-TR-10 a parent that scrolls away or is filtered out takes its request with it", async () => {
    const { grid, clock, net, toggle, asked, scroll, under } = await start(parents(200));
    net.ms = 2000;
    toggle("r1");
    await clock.run(50);
    grid.setViewport({ scrollTop: 150 * 32 });
    await clock.run(100);
    expect(asked()).toEqual(["r1 aborted"]);
    expect(grid.getChildRowsState("r1")).toEqual({ status: "unloaded", count: 0 });
    net.ms = 20;
    await scroll(0);
    expect(asked()).toEqual(["r1 aborted", "r1"]);
    expect(under("r1")).toEqual(["r1/1", "r1/2"]);

    net.ms = 2000;
    toggle("r2");
    await clock.run(50);
    grid.setFilter({ kind: "predicate", predicate: { field: "n", op: "gte", value: 100 } });
    await clock.run(100);
    expect(asked().slice(2)).toEqual(["r2 aborted"]);
    grid.destroy();
  });

  it("T-TR-11 survive a stop: the parents stay expanded, start() asks for what is missing", async () => {
    const { grid, clock, toggle, asked, under } = await start(parents(12));
    toggle("r0");
    await clock.run(20);
    grid.stop();
    await clock.run(500);
    expect(asked()).toEqual(["r0 aborted"]);
    toggle("r1");
    await clock.run(500);
    expect(asked()).toHaveLength(1);
    grid.start();
    await clock.run(1000);
    expect(asked().slice(1).sort()).toEqual(["r0", "r1"]);
    expect(under("r0")).toHaveLength(2);
    expect(under("r1")).toHaveLength(2);
    grid.destroy();
  });

  it.each(["refresh", "invalidate"] as const)(
    "T-TR-12 %s reads the lines again once, and keeps them on screen meanwhile",
    async (how) => {
      const { grid, clock, server, toggle, asked, under } = await start(parents(200));
      toggle("r0");
      await clock.run(500);
      server.rows[0] = { ...server.rows[0]!, lineValue: 7 };
      grid[how]();
      await clock.run(60);
      expect(under("r0")).toEqual(["r0/1", "r0/2"]);
      expect(grid.getCellValue("r0/1", "v")).toBe(10);
      await clock.run(1000);
      expect(grid.getCellValue("r0/1", "v")).toBe(70);
      expect(asked()).toEqual(["r0", "r0"]);
      grid.destroy();
    },
  );

  it("T-TR-12 lines off display are read again when they come back (E-25); a reset drops them", async () => {
    const { grid, clock, toggle, asked, scroll } = await start(parents(200));
    toggle("r0");
    await clock.run(500);
    await scroll(150);
    grid.refresh();
    await clock.run(1000);
    expect(asked()).toEqual(["r0"]);
    expect(grid.getChildRowsState("r0")).toEqual({ status: "stale", count: 2 });
    await scroll(0);
    expect(asked()).toEqual(["r0", "r0"]);
    grid.refresh({ mode: "reset" });
    expect(grid.getChildRowsState("r0")).toEqual({ status: "unloaded", count: 0 });
    await clock.run(1000);
    expect(asked()).toHaveLength(3);
    grid.destroy();
  });

  it("T-TR-12 refreshes faster than the server do not keep the lines from loading (D-P3-12)", async () => {
    const { grid, clock, toggle, under } = await start(parents(12));
    toggle("r0");
    for (let i = 0; i < 12; i += 1) {
      grid.refresh();
      await clock.run(60);
    }
    expect(under("r0")).toEqual(["r0/1", "r0/2"]);
    grid.destroy();
  });

  it("T-TR-13 a patch that changes the number of lines reads them again; other patches do not", async () => {
    const { grid, clock, toggle, asked, under, patch } = await start(parents(12));
    toggle("r0");
    await clock.run(500);
    patch("r0", { v: 5 });
    await clock.run(500);
    expect(asked()).toEqual(["r0"]);

    patch("r0", { childCount: 3 });
    await clock.run(500);
    expect(asked()).toEqual(["r0", "r0"]);
    expect(under("r0")).toHaveLength(3);
    expect(grid.getSnapshot().rows[0]).toMatchObject({ tree: { count: 3, expanded: true } });

    patch("r0", { childCount: 0 });
    await clock.run(500);
    expect(under("r0")).toEqual([]);
    expect(grid.getSnapshot().rows[0]).not.toHaveProperty("tree");
    expect(grid._displayRows().size()).toBe(12);

    patch("r0", { childCount: 1 });
    await clock.run(500);
    expect(under("r0")).toEqual(["r0/1"]);
    grid.destroy();
  });

  it("T-TR-13 lines read between two patches that cancel out are read again", async () => {
    const { grid, clock, server, toggle, asked, under, patch } = await start(parents(12));
    server.rows[0] = { ...server.rows[0]!, childCount: 1 }; // the grid still believes 2
    toggle("r0");
    await clock.run(20);
    patch("r0", { childCount: 2 });
    await clock.run(500);
    expect(under("r0")).toEqual(["r0/1", "r0/2"]);
    expect(asked()).toEqual(["r0", "r0"]);
    grid.destroy();
  });

  it("T-TR-13 a patch in the task of a query change sends one request, for the new view", async () => {
    const { grid, clock, toggle, asked, patch } = await start(parents(12));
    toggle("r5");
    await clock.run(500);
    const duplicates: unknown[] = [];
    grid.diagnostics.subscribeWarnings((warning) => duplicates.push(warning));
    patch("r5", { childCount: 3 });
    grid.setFilter({ kind: "predicate", predicate: { field: "n", op: "gte", value: 3 } });
    await clock.run(500);
    expect(asked()).toEqual(["r5", "r5"]);
    expect(duplicates).toEqual([]);
    grid.destroy();
  });

  it("T-TR-13 lines follow a parent that moves, and go with one that is deleted", async () => {
    const { grid, clock, server, toggle, asked, shown } = await start(parents(12));
    toggle("r1");
    await clock.run(500);
    const row = server.rows[1]!;
    server.rows[1] = { ...row, pos: 4.5 };
    server.emit([{ kind: "row-move", rowId: "r1", fromIndex: 1, toIndex: 4 }]);
    await clock.run(500);
    expect(shown().slice(3, 8)).toEqual(["r4", "r1", "r1/1", "r1/2", "r5"]);
    server.rows = server.rows.filter((r) => r.id !== "r1");
    server.emit([{ kind: "row-delete", rowId: "r1", row, index: 4 }]);
    await clock.run(500);
    expect(shown().slice(3, 6)).toEqual(["r4", "r5", "r6"]);
    expect(asked()).toEqual(["r1"]);
    grid.destroy();
  });

  it.each(["error", "reject"] as const)(
    "T-TR-14 a request that ends in %s waits for a retry, or for a refresh",
    async (result) => {
      const { grid, clock, net, toggle, asked, under } = await start(parents(12));
      net.result = result;
      toggle("r0");
      await clock.run(3000);
      expect(asked()).toEqual(["r0"]);
      expect(grid.getChildRowsState("r0")).toEqual({ status: "error", count: 0 });
      expect(grid.getSnapshot().queryState.kind).toBe("success"); // INV-15
      expect(grid.retryChildren("r0").ok).toBe(true);
      await clock.run(500);
      expect(asked()).toEqual(["r0", "r0"]);
      net.result = "ok";
      grid.refresh();
      await clock.run(500);
      expect(asked()).toHaveLength(3);
      expect(under("r0")).toHaveLength(2);
      grid.destroy();
    },
  );

  it("T-TR-15 a fling over expanded parents asks for nothing until it settles", async () => {
    const { grid, clock, toggle, asked } = await start(parents(400), { maxBlocks: 60 });
    for (const id of ["r3", "r5"]) toggle(id);
    await clock.run(500);
    grid.setViewport({ scrollTop: 390 * 32 });
    await clock.run(500);
    grid.invalidate();
    await clock.run(500);
    const before = asked().length;
    for (const top of [300, 200, 100, 0]) {
      grid.setViewport({ scrollTop: top * 32 });
      await clock.run(16);
      expect(asked()).toHaveLength(before);
    }
    await clock.run(1000);
    expect(asked().slice(before).sort()).toEqual(["r3", "r5"]);
    grid.destroy();
  });

  it("T-TR-16 the cache keeps the parents used last; expanded ones are never dropped (D-25)", async () => {
    const { grid, clock, toggle, asked } = await start(
      parents(12),
      {},
      { childRows: childRows({ maxParents: 2 }) },
    );
    toggle("r0");
    for (const id of ["r1", "r2", "r3"]) {
      toggle(id);
      await clock.run(300);
      grid.toggleChildren(id);
    }
    const kept = ["r0", "r1", "r2", "r3"].map((id) => grid.getChildRowsState(id)?.status);
    expect(kept).toEqual(["ready", undefined, undefined, "ready"]);
    toggle("r3");
    await clock.run(300);
    expect(asked()).toEqual(["r0", "r1", "r2", "r3"]);
    grid.destroy();
  });

  it("T-TR-17 with lines and detail rows above, the blocks in view are the ones requested", async () => {
    const { grid, clock, toggle, scroll, log } = await start(
      parents(300, 4),
      { maxBlocks: 60 },
      { detailRows: true, detailRowEstimatedHeight: 96 },
    );
    for (let i = 0; i < 12; i += 1) {
      toggle(`r${i}`);
      grid.toggleDetail(`r${i}`);
    }
    await clock.run(1500);
    await scroll(150);
    // The parents come first, each with a tall detail row and 4 lines (or 1 row, not seen yet).
    const extra = grid._displayRows().size() - 300;
    expect(extra).toBeGreaterThan(30);
    const { rows: window, rowsStartIndex } = grid.getSnapshot();
    expect(window.map((r) => r.kind)).toEqual(window.map(() => "data"));
    expect(window[0]!.rowId).toBe(`r${rowsStartIndex - extra}`);
    expect(window.length).toBeGreaterThanOrEqual(12);
    const rows = log.filter((r) => r.path === "").map((r) => r.range);
    expect(rows.every((r) => r.kind === "offset" && r.offset % 10 === 0)).toBe(true);
    grid.destroy();
  });

  it("T-TR-18 destroy and an adapter swap abort the requests and forget the lines", async () => {
    const { grid, clock, server, connect, toggle, asked } = await start(parents(12));
    toggle("r0");
    await clock.run(20);
    grid.setAdapter(connect(server));
    await clock.run(1000);
    expect(asked()).toEqual(["r0 aborted"]);
    expect(grid.getChildRowsState("r0")).toBeUndefined();
    toggle("r1");
    await clock.run(20);
    grid.destroy();
    await clock.run(500);
    expect(asked()).toEqual(["r0 aborted", "r1 aborted"]);
    expect(grid.toggleChildren("r2")).toMatchObject({ ok: false, error: { kind: "lifecycle" } });
  });
});
