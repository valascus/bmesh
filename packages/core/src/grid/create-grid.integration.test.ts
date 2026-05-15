import { describe, expect, it } from "vitest";
import { err, gridError } from "../adapter/errors";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { Operator } from "../filtering/operators";
import { createManualScheduler } from "../testing/manual-scheduler";
import { createGrid } from "./create-grid";

interface Row {
  id: string;
  amount: number;
  status: "open" | "closed";
}

const makeRows = (n: number): Row[] =>
  Array.from({ length: n }, (_, i) => ({
    id: String(i),
    amount: i,
    status: i % 2 === 0 ? "open" : "closed",
  }));

const makeAdapter = (count = 10_000) =>
  new InMemoryAdapter<Row>({
    rows: makeRows(count),
    columns: [
      { id: "amount", field: "amount", type: "number" },
      { id: "status", field: "status", type: "enum", values: ["open", "closed"] },
    ],
    getRowId: (r) => r.id,
  });

const drain = async (scheduler: ReturnType<typeof createManualScheduler>): Promise<void> => {
  for (let i = 0; i < 5; i += 1) {
    scheduler.tick();
    await Promise.resolve();
    await Promise.resolve();
  }
};

describe("createGrid + InMemoryAdapter (integration)", () => {
  it("filters, sorts, scrolls, patches, and tears down without violating invariants", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter(10_000);
    const grid = createGrid({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      maxRowsPerRequest: 500,
      filterDebounceMs: 100,
      sortDebounceMs: 0,
    });

    // 1. Initial fetch → success.
    await drain(scheduler);
    expect(grid.getSnapshot().queryState.kind).toBe("success");
    const initialKey = (grid.getSnapshot().queryState as { viewQueryKey: string }).viewQueryKey;

    // 2. setFilter → refreshing then success.
    grid.setFilter({
      kind: "predicate",
      predicate: { field: "status", op: Operator.Eq, value: "open" },
    });
    expect(grid.getSnapshot().queryState.kind).toBe("refreshing");
    scheduler.advance(150);
    await drain(scheduler);
    expect(grid.getSnapshot().queryState.kind).toBe("success");
    const filteredKey = (grid.getSnapshot().queryState as { viewQueryKey: string }).viewQueryKey;
    expect(filteredKey).not.toBe(initialKey);

    // 3. setSort → refreshing then success.
    grid.setSort([{ field: "amount", direction: "desc" }]);
    scheduler.advance(20);
    await drain(scheduler);
    expect(grid.getSnapshot().queryState.kind).toBe("success");

    // 4. setViewport scroll forward → fetches an additional range when not yet loaded.
    grid.setViewport({ scrollTop: 32 * 2_000, containerHeight: 320 });
    await drain(scheduler);
    expect(grid.getSnapshot().rows.length).toBeGreaterThan(0);

    // 5. Cell-update live patch via setData diff.
    const firstId = grid.getSnapshot().rowIdByIndex[0];
    expect(firstId).toBeDefined();
    if (firstId === undefined) throw new Error("expected loaded rows");
    const newAmount = 99_999;
    const currentRows = makeRows(10_000);
    const target = currentRows.find((r) => r.id === firstId);
    if (target) target.amount = newAmount;
    adapter.setData(currentRows);
    scheduler.tick();
    await drain(scheduler);
    // After live patch flushes, getRow should reflect the new amount if still in cache.
    const updatedRow = grid.getRow(firstId);
    if (updatedRow !== undefined) {
      expect(updatedRow.amount).toBe(newAmount);
    }

    // 6. Destroy is idempotent and clears scheduler tasks.
    grid.destroy();
    expect(scheduler.pendingFrameCount()).toBe(0);
    expect(scheduler.pendingTimerCount()).toBe(0);
    const r = grid.setFilter(undefined);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe("lifecycle");
  });

  it("applies initial filter and sort state before the first request", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter(20);
    const grid = createGrid({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      initialState: {
        version: 1,
        columns: { order: [], widths: {}, hidden: [], pinned: {} },
        sort: [{ field: "amount", direction: "desc" }],
        filter: {
          kind: "predicate",
          predicate: { field: "status", op: Operator.Eq, value: "open" },
        },
        expandedGroups: [],
        expandedDetail: [],
        selection: { kind: "explicit", rowIds: [] },
      },
    });

    await drain(scheduler);

    expect(grid.getSnapshot().rowIdByIndex[0]).toBe("18");
    grid.destroy();
  });

  it("handles empty result projection without stale totals", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({
      adapter: makeAdapter(0),
      getRowId: (r) => r.id,
      scheduler,
    });

    await drain(scheduler);

    expect(grid.getSnapshot().rows).toEqual([]);
    expect(grid.getSnapshot().rowIdByIndex).toEqual([]);
    expect(grid.getSnapshot().totalCount).toBeUndefined();
    grid.destroy();
  });

  it("reduces adapter failures into queryState.error", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter(20);
    adapter.getRows = async () => err(gridError("network", "offline"));
    const grid = createGrid({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
    });

    await drain(scheduler);

    const queryState = grid.getSnapshot().queryState;
    expect(queryState.kind).toBe("error");
    if (queryState.kind === "error") {
      expect(queryState.error.kind).toBe("network");
    }
    grid.destroy();
  });

  it("honors maxLoadedRows for incremental caches", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter(40);
    adapter.capabilities.totalCount = "none";
    const grid = createGrid({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      maxRowsPerRequest: 5,
      maxLoadedRows: 5,
      prefetchRows: 0,
      initialViewport: { containerHeight: 10 * 32, rowHeight: 32 },
    });

    await drain(scheduler);

    expect(grid.getRow("0")).toBeUndefined();
    expect(grid.getRow("5")?.id).toBe("5");
    grid.destroy();
  });

  it("setColumnVisibility updates columnLayout without refetching", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter(50);
    let fetchCount = 0;
    const originalGetRows = adapter.getRows.bind(adapter);
    adapter.getRows = (q, ctx) => {
      fetchCount += 1;
      return originalGetRows(q, ctx);
    };
    const grid = createGrid({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
    });
    await drain(scheduler);
    const initialCount = fetchCount;
    grid.setColumnVisibility("status", false);
    await drain(scheduler);
    expect(fetchCount).toBe(initialCount);
    const layout = grid.getSnapshot().columnLayout;
    expect(layout.hidden.map((c) => c.id)).toEqual(["status"]);
    grid.destroy();
  });

  it("projects visible rows across adjacent cached ranges", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({
      adapter: makeAdapter(50),
      getRowId: (r) => r.id,
      scheduler,
      maxRowsPerRequest: 5,
      prefetchRows: 0,
      initialViewport: { containerHeight: 20 * 32, rowHeight: 32 },
    });

    await drain(scheduler);

    expect(grid.getSnapshot().rowIdByIndex).toEqual(
      Array.from({ length: 20 }, (_, i) => String(i)),
    );
    expect(grid.getSnapshot().rows).toHaveLength(20);
    grid.destroy();
  });

  it("resets terminal count tracking when the view query changes", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter(100);
    adapter.capabilities.totalCount = "approximate";
    const grid = createGrid({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      initialRange: { kind: "offset", offset: 0, limit: 150 },
      filterDebounceMs: 0,
    });
    await drain(scheduler);
    expect(grid.getSnapshot().totalCount).toBe(100);

    const r = grid.setFilter({
      kind: "predicate",
      predicate: { field: "amount", op: Operator.Gt, value: 90 },
    });
    expect(r.ok).toBe(true);
    await drain(scheduler);

    expect(grid.getSnapshot().totalCount).toBe(9);
    expect(grid.getSnapshot().rowIdByIndex).toEqual([
      "91",
      "92",
      "93",
      "94",
      "95",
      "96",
      "97",
      "98",
      "99",
    ]);
    grid.destroy();
  });

  it("uses incremental-window planning for offset adapters without totalCount", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter(30);
    const offsets: number[] = [];
    const originalGetRows = adapter.getRows.bind(adapter);
    adapter.getRows = (q, ctx) => {
      if (q.range.kind === "offset") offsets.push(q.range.offset);
      return originalGetRows(q, ctx);
    };
    adapter.capabilities.totalCount = "none";
    const grid = createGrid({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      maxRowsPerRequest: 5,
      prefetchRows: 0,
      initialViewport: { containerHeight: 10 * 32, rowHeight: 32 },
    });

    await drain(scheduler);

    expect(offsets).toContain(0);
    expect(offsets).toContain(5);
    expect(grid.getSnapshot().totalCount).toBeUndefined();
    grid.destroy();
  });

  it("uses forward cursor requests for cursor adapters", async () => {
    const scheduler = createManualScheduler();
    const adapter = new InMemoryAdapter<Row>({
      rows: makeRows(30),
      columns: [
        { id: "amount", field: "amount", type: "number" },
        { id: "status", field: "status", type: "enum", values: ["open", "closed"] },
      ],
      getRowId: (r) => r.id,
      pagination: "cursor",
      capabilities: { totalCount: "none" },
    });
    const cursors: Array<string | undefined> = [];
    const originalGetRows = adapter.getRows.bind(adapter);
    adapter.getRows = (q, ctx) => {
      if (q.range.kind === "cursor") cursors.push(q.range.cursor);
      return originalGetRows(q, ctx);
    };
    const grid = createGrid({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      maxRowsPerRequest: 5,
      prefetchRows: 0,
      initialViewport: { containerHeight: 10 * 32, rowHeight: 32 },
    });

    await drain(scheduler);

    expect(cursors[0]).toBeUndefined();
    expect(cursors.some((cursor) => cursor !== undefined)).toBe(true);
    grid.destroy();
  });

  it("emits diagnostic on stale query result", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter(100);
    // Wrap getRows to delay slowly.
    const original = adapter.getRows.bind(adapter);
    adapter.getRows = async (q, ctx) => {
      if (q.filter) {
        // Simulate slow response for the second view query.
        await new Promise((r) => setTimeout(r, 10));
      }
      return original(q, ctx);
    };
    const grid = createGrid({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      filterDebounceMs: 0,
    });
    await drain(scheduler);

    const diagnostics: unknown[] = [];
    grid.events.diagnostic.subscribe((e) => diagnostics.push(e));

    // First filter — will be slow.
    grid.setFilter({
      kind: "predicate",
      predicate: { field: "amount", op: Operator.Gt, value: 50 },
    });
    scheduler.tick();
    await Promise.resolve();
    // Now supersede with a second filter while the first is still in flight.
    grid.setFilter({
      kind: "predicate",
      predicate: { field: "amount", op: Operator.Gt, value: 80 },
    });
    scheduler.tick();
    await drain(scheduler);
    await new Promise((r) => setTimeout(r, 30));
    await drain(scheduler);

    expect(
      diagnostics.some(
        (d) =>
          typeof d === "object" &&
          d !== null &&
          (d as { kind: string }).kind === "query-result-dropped-stale",
      ),
    ).toBe(true);
    grid.destroy();
  });

  it("setSelection writes runtime Selection to snapshot; getState round-trips array-backed", () => {
    const grid = createGrid({
      adapter: makeAdapter(10),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });
    grid.setSelection({ kind: "explicit", rowIds: new Set(["1", "2"]) });
    const snap = grid.getSnapshot();
    expect(snap.selection.kind).toBe("explicit");
    if (snap.selection.kind === "explicit") {
      expect(snap.selection.rowIds.has("1")).toBe(true);
    }
    const state = grid.getState();
    expect(state.selection.kind).toBe("explicit");
    if (state.selection.kind === "explicit") {
      expect(Array.isArray(state.selection.rowIds)).toBe(true);
      expect(state.selection.rowIds).toEqual(["1", "2"]);
    }
    grid.destroy();
  });

  it("highlight + clearHighlight round-trip via snapshot.highlights", () => {
    const grid = createGrid({
      adapter: makeAdapter(10),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });
    grid.highlight(["1", "2"], "paired");
    expect(grid.getSnapshot().highlights.get("1")?.has("paired")).toBe(true);
    grid.clearHighlight("paired");
    expect(grid.getSnapshot().highlights.get("1")?.has("paired")).toBeFalsy();
    grid.destroy();
  });

  it("scrollToRow rejects when row is not loaded", () => {
    const grid = createGrid({
      adapter: makeAdapter(10),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });
    const r = grid.scrollToRow("99");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe("validation");
    grid.destroy();
  });

  it("_notifyRowClick emits events.rowClick", () => {
    const grid = createGrid({
      adapter: makeAdapter(10),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });
    const events: unknown[] = [];
    grid.events.rowClick.subscribe((e) => events.push(e));
    grid._notifyRowClick("r1", { shift: true, ctrl: false, meta: false, alt: false });
    expect(events).toEqual([
      { rowId: "r1", modifiers: { shift: true, ctrl: false, meta: false, alt: false } },
    ]);
    grid.destroy();
  });
});
