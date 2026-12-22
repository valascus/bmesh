import { describe, expect, it } from "vitest";
import type { Adapter } from "../adapter/adapter";
import { defaultInMemoryCapabilities } from "../adapter/capabilities";
import { err, gridError, ok } from "../adapter/errors";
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

const makeAdapter = (count = 10_000, groupChildren: "paged" | "inline" = "paged") =>
  new InMemoryAdapter<Row>({
    groupChildren,
    rows: makeRows(count),
    columns: [
      { id: "amount", field: "amount", type: "number" },
      { id: "status", field: "status", type: "enum", values: ["open", "closed"] },
    ],
    getRowId: (r) => r.id,
  });

/** A server that only implements `getRows`: children come from scoped child queries. */
const rowsOnly = (inner: Adapter<Row>): Adapter<Row> => ({
  capabilities: inner.capabilities,
  columns: inner.columns,
  getRows: inner.getRows.bind(inner),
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

  it("maxLoadedRows bounds a view without a count, never at the cost of its window", async () => {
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
    expect(grid.getSnapshot().rowIdByIndex.slice(0, 10)).toEqual(
      Array.from({ length: 10 }, (_, i) => String(i)),
    );
    for (const at of [5, 10, 15, 20, 25]) {
      grid.setViewport({ scrollTop: at * 32 });
      await drain(scheduler);
    }

    expect(grid.getRow("0")).toBeUndefined();
    expect(grid.getRow("25")?.id).toBe("25");
    // The 10 visible rows touch at most 3 blocks of 5.
    expect(grid.getLoadedRowIds().length).toBeLessThanOrEqual(15);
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

  it("projects grouped adapter responses as group render rows", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({
      adapter: makeAdapter(20),
      getRowId: (r) => r.id,
      scheduler,
      initialState: {
        version: 3,
        columns: { order: [], widths: {}, hidden: [], pinned: {} },
        sort: undefined,
        groupBy: [{ field: "status" }],
        expandedGroups: [],
        expandedDetail: [],
        selection: { kind: "explicit", rowIds: [] },
      },
    });

    await drain(scheduler);

    const snapshot = grid.getSnapshot();
    expect(snapshot.queryState.kind).toBe("success");
    expect(snapshot.rows.map((row) => row.kind)).toEqual(["group", "group"]);
    expect(snapshot.rowIdByIndex).toEqual([
      'group:status:string:"closed"',
      'group:status:string:"open"',
    ]);
    expect(grid.getRenderRow('group:status:string:"open"')?.kind).toBe("group");
    grid.destroy();
  });

  it("drives grouped scroll extent from groupCount and keeps totalCount as the leaf count", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({
      adapter: makeAdapter(20),
      getRowId: (r) => r.id,
      scheduler,
      initialViewport: { containerHeight: 5 * 32, rowHeight: 32 },
      initialState: {
        version: 3,
        columns: { order: [], widths: {}, hidden: [], pinned: {} },
        sort: undefined,
        groupBy: [{ field: "status" }],
        expandedGroups: [],
        expandedDetail: [],
        selection: { kind: "explicit", rowIds: [] },
      },
    });

    await drain(scheduler);

    const snapshot = grid.getSnapshot();
    // 20 leaf rows split into two status groups; collapsed view shows 2 group rows.
    expect(snapshot.totalCount).toBe(20);
    // Scroll extent is two collapsed group rows tall, not 20.
    expect(snapshot.scrollHeight).toBe(2 * 32);
    grid.destroy();
  });

  it("projects detail rows immediately after expanded flat data rows", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({
      adapter: makeAdapter(20),
      getRowId: (r) => r.id,
      scheduler,
      detailRows: true,
      initialViewport: { containerHeight: 5 * 32, rowHeight: 32 },
    });
    await drain(scheduler);

    const result = grid.toggleDetail("0");

    expect(result.ok).toBe(true);
    expect(
      grid
        .getSnapshot()
        .rows.slice(0, 3)
        .map((row) => row.kind),
    ).toEqual(["data", "detail", "data"]);
    expect(grid.getSnapshot().rowIdByIndex.slice(0, 3)).toEqual(["0", "detail:0", "1"]);
    expect(grid.getRenderRow("detail:0")).toEqual({
      kind: "detail",
      rowId: "detail:0",
      parentRowId: "0",
      row: { id: "0", amount: 0, status: "open" },
      level: 1,
    });
    grid.destroy();
  });

  it("rebases adjacent cached windows after expanded detail rows", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({
      adapter: makeAdapter(20),
      getRowId: (r) => r.id,
      scheduler,
      maxRowsPerRequest: 5,
      prefetchRows: 0,
      detailRows: true,
      initialViewport: { containerHeight: 5 * 32, rowHeight: 32 },
    });
    await drain(scheduler);

    expect(grid.getSnapshot().rowIdByIndex).toEqual(["0", "1", "2", "3", "4"]);
    expect(grid.toggleDetail("0").ok).toBe(true);

    // The Virtualizer windows by pixel: row "4" sits below "0" + its 96 px detail + "1".."3".
    grid.setViewport({ scrollTop: 32 + 96 + 3 * 32 });
    await drain(scheduler);

    expect(grid.getSnapshot().rowIdByIndex).toEqual(["4", "5", "6", "7", "8"]);
    grid.destroy();
  });

  it("carries measured detail height into later window offsets", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({
      adapter: makeAdapter(20),
      getRowId: (r) => r.id,
      scheduler,
      maxRowsPerRequest: 5,
      prefetchRows: 0,
      detailRows: true,
      initialViewport: { containerHeight: 5 * 32, rowHeight: 32 },
    });
    await drain(scheduler);
    expect(grid.toggleDetail("0").ok).toBe(true);
    expect(grid.setRenderRowHeight("detail:0", 96).ok).toBe(true);

    // Pixel top of row "4": "0" (32) + measured detail (96) + "1".."3" (3 × 32).
    grid.setViewport({ scrollTop: 224 });
    await drain(scheduler);

    expect(grid.getSnapshot().rowIdByIndex[0]).toBe("4");
    expect(grid.getSnapshot().rowsStartOffset).toBe(224);
    grid.destroy();
  });

  it("keeps expanded detail state when the parent row cache range is evicted", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({
      adapter: makeAdapter(50),
      getRowId: (r) => r.id,
      scheduler,
      maxRowsPerRequest: 2,
      // Two ranges: the pixel-accurate plan around the expanded detail row fetches two ranges
      // at scrollTop 640, which still evicts the parent range of row "0".
      maxCachedRanges: 2,
      prefetchRows: 0,
      detailRows: true,
      initialViewport: { containerHeight: 2 * 32, rowHeight: 32 },
    });
    await drain(scheduler);

    expect(grid.toggleDetail("0").ok).toBe(true);
    grid.setViewport({ scrollTop: 20 * 32 });
    await drain(scheduler);

    expect(grid.getState().expandedDetail).toEqual(["0"]);

    grid.setViewport({ scrollTop: 0 });
    await drain(scheduler);

    expect(grid.getSnapshot().rowIdByIndex.slice(0, 2)).toEqual(["0", "detail:0"]);
    grid.destroy();
  });

  it("keeps totalCount as logical data rows when details are expanded", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({
      adapter: makeAdapter(20),
      getRowId: (r) => r.id,
      scheduler,
      detailRows: true,
      initialViewport: { containerHeight: 5 * 32, rowHeight: 32 },
    });
    await drain(scheduler);

    expect(grid.getSnapshot().totalCount).toBe(20);
    expect(grid.toggleDetail("0").ok).toBe(true);

    expect(grid.getSnapshot().totalCount).toBe(20);
    grid.destroy();
  });

  it("projects detail rows after grouped inline leaf rows but not after group rows", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({
      adapter: makeAdapter(20, "inline"),
      getRowId: (r) => r.id,
      scheduler,
      detailRows: true,
      initialState: {
        version: 3,
        columns: { order: [], widths: {}, hidden: [], pinned: {} },
        sort: undefined,
        groupBy: [{ field: "status" }],
        expandedGroups: [],
        expandedDetail: [],
        selection: { kind: "explicit", rowIds: [] },
      },
    });
    await drain(scheduler);
    expect(grid.toggleGroup('group:status:string:"open"').ok).toBe(true);
    expect(grid.toggleDetail("0").ok).toBe(true);

    const rows = grid.getSnapshot().rows;
    // Groups come in key order: "closed" (collapsed), then "open" with its rows.
    expect(rows.slice(0, 4).map((row) => row.kind)).toEqual(["group", "group", "data", "detail"]);
    expect(rows[1]?.rowId).toBe('group:status:string:"open"');
    expect(rows[3]).toMatchObject({ kind: "detail", rowId: "detail:0", parentRowId: "0" });
    grid.destroy();
  });

  it("keeps expanded detail ids for parents that are not present after a refetch", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({
      adapter: makeAdapter(20),
      getRowId: (r) => r.id,
      scheduler,
      detailRows: true,
      filterDebounceMs: 0,
    });
    await drain(scheduler);
    expect(grid.toggleDetail("1").ok).toBe(true);
    const events: unknown[] = [];
    grid.events.detailExpansionChange.subscribe((event) => events.push(event));

    const result = grid.setFilter({
      kind: "predicate",
      predicate: { field: "status", op: Operator.Eq, value: "open" },
    });
    expect(result.ok).toBe(true);
    await drain(scheduler);

    expect(grid.getState().expandedDetail).toEqual(["1"]);
    expect(events).toEqual([]);
    grid.destroy();
  });

  it("fetches a grouped view after switching from a loaded flat view", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({
      adapter: makeAdapter(20),
      getRowId: (r) => r.id,
      scheduler,
      initialViewport: { containerHeight: 8 * 32, rowHeight: 32 },
    });

    await drain(scheduler);
    expect(grid.getSnapshot().queryState.kind).toBe("success");
    expect(grid.getSnapshot().rows[0]?.kind).toBe("data");

    const result = grid.setGroupBy([{ field: "status" }]);
    expect(result.ok).toBe(true);
    expect(grid.getSnapshot().queryState.kind).toBe("refreshing");
    await drain(scheduler);

    const snapshot = grid.getSnapshot();
    expect(snapshot.queryState.kind).toBe("success");
    expect(snapshot.rows.map((row) => row.kind)).toEqual(["group", "group"]);
    grid.destroy();
  });

  it("rejects flat adapter responses for grouped queries", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter(20);
    adapter.getRows = async () => ok({ kind: "flat", rows: [] });
    const grid = createGrid({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      initialState: {
        version: 3,
        columns: { order: [], widths: {}, hidden: [], pinned: {} },
        sort: undefined,
        groupBy: [{ field: "status" }],
        expandedGroups: [],
        expandedDetail: [],
        selection: { kind: "explicit", rowIds: [] },
      },
    });

    await drain(scheduler);

    const queryState = grid.getSnapshot().queryState;
    expect(queryState.kind).toBe("error");
    if (queryState.kind === "error") {
      expect(queryState.error.kind).toBe("validation");
    }
    grid.destroy();
  });

  it("toggleGroup expands inline children without a new adapter request", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter(20, "inline");
    const calls: unknown[] = [];
    const originalGetRows = adapter.getRows.bind(adapter);
    adapter.getRows = (query, ctx) => {
      calls.push(query);
      return originalGetRows(query, ctx);
    };
    const grid = createGrid({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      initialState: {
        version: 3,
        columns: { order: [], widths: {}, hidden: [], pinned: {} },
        sort: undefined,
        groupBy: [{ field: "status" }],
        expandedGroups: [],
        expandedDetail: [],
        selection: { kind: "explicit", rowIds: [] },
      },
    });
    await drain(scheduler);
    const groupId = grid.getSnapshot().rows.find((row) => row.kind === "group")?.rowId;
    expect(groupId).toBeDefined();
    const callsBeforeToggle = calls.length;

    const result = grid.toggleGroup(groupId as string);

    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(callsBeforeToggle);
    expect(grid.getState().expandedGroups).toEqual([groupId]);
    expect(grid.getSnapshot().rows.some((row) => row.kind === "data")).toBe(true);
    grid.destroy();
  });

  it("toggleGroup loads children with a scoped child query when inline children are absent", async () => {
    const scheduler = createManualScheduler();
    const adapter = rowsOnly(makeAdapter(20));
    const calls: unknown[] = [];
    adapter.getRows = async (query) => {
      calls.push(query);
      if (query.groupBy?.length) {
        return ok({
          kind: "grouped",
          totalCount: 1,
          groups: [
            {
              kind: "group",
              id: 'group:status:string:"open"',
              level: 0,
              field: "status",
              key: "open",
              path: [{ field: "status", key: "open" }],
              rowCount: 10,
              aggregations: {},
            },
          ],
        });
      }
      return ok({
        kind: "flat",
        totalCount: 1,
        rows: [{ id: "0", amount: 0, status: "open" }],
      });
    };
    const grid = createGrid({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      initialState: {
        version: 3,
        columns: { order: [], widths: {}, hidden: [], pinned: {} },
        sort: undefined,
        groupBy: [{ field: "status" }],
        expandedGroups: [],
        expandedDetail: [],
        selection: { kind: "explicit", rowIds: [] },
      },
    });
    await drain(scheduler);
    const callsBeforeToggle = calls.length;

    const result = grid.toggleGroup('group:status:string:"open"');
    expect(result.ok).toBe(true);
    await drain(scheduler);

    expect(calls).toHaveLength(callsBeforeToggle + 1);
    expect(calls.at(-1)).toMatchObject({
      filter: {
        kind: "predicate",
        predicate: { field: "status", op: "eq", value: "open" },
      },
      groupBy: [],
    });
    expect(grid.getSnapshot().rows.map((row) => row.kind)).toEqual(["group", "data"]);
    expect(grid.getRow("0")?.status).toBe("open");
    grid.destroy();
  });

  it("keeps nested restored expansion ids pending until lazy children load", async () => {
    const scheduler = createManualScheduler();
    const parentId = 'group:status:string:"open"';
    const childId = 'group:status:string:"open"|amount:number:1';
    const adapter = rowsOnly(makeAdapter(20));
    adapter.getRows = async (query) => {
      if ((query.groupBy?.length ?? 0) > 1) {
        return ok({
          kind: "grouped",
          totalCount: 1,
          groups: [
            {
              kind: "group",
              id: parentId,
              level: 0,
              field: "status",
              key: "open",
              path: [{ field: "status", key: "open" }],
              rowCount: 10,
              aggregations: {},
            },
          ],
        });
      }
      if (query.groupBy?.length === 1) {
        return ok({
          kind: "grouped",
          totalCount: 1,
          groups: [
            {
              kind: "group",
              id: childId,
              level: 1,
              field: "amount",
              key: 1,
              path: [
                { field: "status", key: "open" },
                { field: "amount", key: 1 },
              ],
              rowCount: 1,
              aggregations: {},
            },
          ],
        });
      }
      return ok({ kind: "flat", totalCount: 1, rows: [{ id: "1", amount: 1, status: "open" }] });
    };
    const grid = createGrid({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      initialState: {
        version: 3,
        columns: { order: [], widths: {}, hidden: [], pinned: {} },
        sort: undefined,
        groupBy: [{ field: "status" }, { field: "amount" }],
        expandedGroups: [parentId, childId],
        expandedDetail: [],
        selection: { kind: "explicit", rowIds: [] },
      },
    });

    await drain(scheduler);

    expect(grid.getState().expandedGroups).toEqual([parentId, childId]);
    expect(grid.toggleGroup(parentId).ok).toBe(true);
    expect(grid.toggleGroup(parentId).ok).toBe(true);
    await drain(scheduler);
    expect(new Set(grid.getState().expandedGroups)).toEqual(new Set([parentId, childId]));
    grid.destroy();
  });

  it("keeps the expansion of a nested group its parent no longer lists (INV-19)", async () => {
    const scheduler = createManualScheduler();
    const parentId = 'group:status:string:"open"';
    const missingChildId = 'group:status:string:"open"|amount:number:2';
    const adapter = rowsOnly(makeAdapter(20));
    adapter.getRows = async (query) => {
      if ((query.groupBy?.length ?? 0) > 1) {
        return ok({
          kind: "grouped",
          totalCount: 1,
          groups: [
            {
              kind: "group",
              id: parentId,
              level: 0,
              field: "status",
              key: "open",
              path: [{ field: "status", key: "open" }],
              rowCount: 10,
              aggregations: {},
            },
          ],
        });
      }
      if (query.groupBy?.length === 1) {
        return ok({
          kind: "grouped",
          totalCount: 1,
          groups: [
            {
              kind: "group",
              id: 'group:status:string:"open"|amount:number:1',
              level: 1,
              field: "amount",
              key: 1,
              path: [
                { field: "status", key: "open" },
                { field: "amount", key: 1 },
              ],
              rowCount: 1,
              aggregations: {},
            },
          ],
        });
      }
      return ok({ kind: "flat", totalCount: 1, rows: [{ id: "1", amount: 1, status: "open" }] });
    };
    const grid = createGrid({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      initialState: {
        version: 3,
        columns: { order: [], widths: {}, hidden: [], pinned: {} },
        sort: undefined,
        groupBy: [{ field: "status" }, { field: "amount" }],
        expandedGroups: [parentId, missingChildId],
        expandedDetail: [],
        selection: { kind: "explicit", rowIds: [] },
      },
    });

    await drain(scheduler);
    expect(grid.getState().expandedGroups).toEqual([parentId, missingChildId]);
    expect(grid.toggleGroup(parentId).ok).toBe(true);
    expect(grid.toggleGroup(parentId).ok).toBe(true);
    await drain(scheduler);

    expect(new Set(grid.getState().expandedGroups)).toEqual(new Set([parentId, missingChildId]));
    grid.destroy();
  });

  it("stores app-static and adapter-supplied pinned rows separately from body rows", async () => {
    const scheduler = createManualScheduler();
    const adapter = new InMemoryAdapter<Row>({
      rows: makeRows(4),
      columns: [
        { id: "amount", field: "amount", type: "number" },
        { id: "status", field: "status", type: "enum", values: ["open", "closed"] },
      ],
      getRowId: (r) => r.id,
      pinnedTop: [{ id: "adapter-top", amount: 10_000, status: "open" }],
      pinnedBottom: [{ id: "adapter-bottom", amount: -10_000, status: "closed" }],
    });
    const grid = createGrid<Row>({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      pinnedTop: [{ id: "static-top", amount: 11_000, status: "open" }],
      pinnedBottom: [{ id: "static-bottom", amount: -11_000, status: "closed" }],
    });

    await drain(scheduler);

    const snapshot = grid.getSnapshot();
    expect(snapshot.pinnedTop.map((row) => row.id)).toEqual(["static-top", "adapter-top"]);
    expect(snapshot.pinnedBottom.map((row) => row.id)).toEqual(["adapter-bottom", "static-bottom"]);
    expect(snapshot.rows.every((row) => row.kind !== "data" || row.row.id !== "adapter-top")).toBe(
      true,
    );
    grid.destroy();
  });

  it("keeps merged pinned row array references stable while pinned sources do not change", async () => {
    const scheduler = createManualScheduler();
    const adapter = new InMemoryAdapter<Row>({
      rows: makeRows(40),
      columns: [
        { id: "amount", field: "amount", type: "number" },
        { id: "status", field: "status", type: "enum", values: ["open", "closed"] },
      ],
      getRowId: (r) => r.id,
      pinnedTop: [{ id: "adapter-top", amount: 10_000, status: "open" }],
      pinnedBottom: [{ id: "adapter-bottom", amount: -10_000, status: "closed" }],
    });
    const grid = createGrid<Row>({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      pinnedTop: [{ id: "static-top", amount: 11_000, status: "open" }],
      pinnedBottom: [{ id: "static-bottom", amount: -11_000, status: "closed" }],
    });
    await drain(scheduler);
    const pinnedTop = grid.getSnapshot().pinnedTop;
    const pinnedBottom = grid.getSnapshot().pinnedBottom;

    grid.setViewport({ scrollTop: 32, containerHeight: 320 });
    await drain(scheduler);

    expect(grid.getSnapshot().pinnedTop).toBe(pinnedTop);
    expect(grid.getSnapshot().pinnedBottom).toBe(pinnedBottom);
    grid.destroy();
  });

  it("clears adapter-supplied pinned rows while a new view query is loading", async () => {
    const scheduler = createManualScheduler();
    const adapter = new InMemoryAdapter<Row>({
      rows: makeRows(4),
      columns: [
        { id: "amount", field: "amount", type: "number" },
        { id: "status", field: "status", type: "enum", values: ["open", "closed"] },
      ],
      getRowId: (r) => r.id,
      pinnedTop: [{ id: "adapter-top", amount: 10_000, status: "open" }],
      pinnedBottom: [{ id: "adapter-bottom", amount: -10_000, status: "closed" }],
    });
    const grid = createGrid<Row>({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      pinnedTop: [{ id: "static-top", amount: 11_000, status: "open" }],
      filterDebounceMs: 0,
    });
    await drain(scheduler);

    const result = grid.setFilter({
      kind: "predicate",
      predicate: { field: "status", op: Operator.Eq, value: "open" },
    });

    expect(result.ok).toBe(true);
    expect(grid.getSnapshot().pinnedTop.map((row) => row.id)).toEqual(["static-top"]);
    expect(grid.getSnapshot().pinnedBottom).toEqual([]);
    grid.destroy();
  });

  it("drops adapter pinned rows with a warning when capability is disabled", async () => {
    const scheduler = createManualScheduler();
    const adapter = new InMemoryAdapter<Row>({
      rows: makeRows(4),
      columns: [
        { id: "amount", field: "amount", type: "number" },
        { id: "status", field: "status", type: "enum", values: ["open", "closed"] },
      ],
      getRowId: (r) => r.id,
      capabilities: { pinnedRows: false },
      pinnedTop: [{ id: "adapter-top", amount: 10_000, status: "open" }],
      pinnedBottom: [{ id: "adapter-bottom", amount: -10_000, status: "closed" }],
    });
    const grid = createGrid<Row>({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      pinnedTop: [{ id: "static-top", amount: 11_000, status: "open" }],
    });
    const warnings: unknown[] = [];
    grid.events.warning.subscribe((event) => warnings.push(event));

    await drain(scheduler);

    expect(grid.getSnapshot().pinnedTop.map((row) => row.id)).toEqual(["static-top"]);
    expect(grid.getSnapshot().pinnedBottom).toEqual([]);
    expect(warnings).toContainEqual(
      expect.objectContaining({ kind: "adapter-pinned-rows-unsupported" }),
    );
    grid.destroy();
  });

  it("keeps the expansion of a group that a filter hides, and shows it open again (INV-19)", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter(6);
    const grid = createGrid({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      filterDebounceMs: 0,
    });
    const events: unknown[] = [];
    grid.events.groupExpansionChange.subscribe((event) => events.push(event));
    expect(grid.setGroupBy([{ field: "status" }]).ok).toBe(true);
    await drain(scheduler);
    expect(grid.setGroupExpansion(['group:status:string:"closed"']).ok).toBe(true);
    events.length = 0;

    const result = grid.setFilter({
      kind: "predicate",
      predicate: { field: "status", op: Operator.Eq, value: "open" },
    });
    expect(result.ok).toBe(true);
    await drain(scheduler);

    expect(grid.getState().expandedGroups).toEqual(['group:status:string:"closed"']);
    expect(events).toEqual([]);

    expect(grid.setFilter(undefined).ok).toBe(true);
    await drain(scheduler);
    const closed = grid.getRenderRow('group:status:string:"closed"');
    expect(closed).toMatchObject({ kind: "group", expanded: true });
    expect(grid.getRow("1")?.status).toBe("closed");
    grid.destroy();
  });

  it("does not emit expansion events when toggleGroup validation rolls back", async () => {
    interface OptionalRow {
      id: string;
      name?: string;
    }
    const scheduler = createManualScheduler();
    const adapter: Adapter<OptionalRow> = {
      capabilities: defaultInMemoryCapabilities(),
      columns: [{ id: "name", field: "name", type: "string" }],
      async getRows(query) {
        if (query.groupBy?.length) {
          return ok({
            kind: "grouped",
            groups: [
              {
                kind: "group",
                id: "group:name:undefined",
                level: 0,
                field: "name",
                key: undefined,
                path: [{ field: "name", key: undefined }],
                rowCount: 1,
                aggregations: {},
              },
            ],
            totalCount: 1,
          });
        }
        return ok({ kind: "flat", rows: [{ id: "r1" }], totalCount: 1 });
      },
    };
    const grid = createGrid({
      adapter,
      getRowId: (row) => row.id,
      scheduler,
    });
    expect(grid.setGroupBy([{ field: "name" }]).ok).toBe(true);
    await drain(scheduler);
    const events: unknown[] = [];
    grid.events.groupExpansionChange.subscribe((event) => events.push(event));

    const result = grid.toggleGroup("group:name:undefined");

    expect(result.ok).toBe(false);
    expect(grid.getState().expandedGroups).toEqual([]);
    expect(events).toEqual([]);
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

  describe("getRowRangeIds (virtualized Shift-range row selection)", () => {
    it("resolves the full logical range even when the anchor has scrolled out of the window", async () => {
      const scheduler = createManualScheduler();
      const grid = createGrid({
        adapter: makeAdapter(400),
        getRowId: (r) => r.id,
        scheduler,
        // Load the whole dataset in one range and keep it cached, so 1..300 stays in the cache
        // while only ~10 rows mount in the viewport at a time.
        maxRowsPerRequest: 400,
        maxCachedRanges: 8,
        prefetchRows: 0,
        // 10-row tall viewport: the anchor (row "1") and target (row "300") are never mounted
        // together; the anchor scrolls out of the mounted window before we extend to the target.
        initialViewport: { containerHeight: 10 * 32, rowHeight: 32 },
      });
      await drain(scheduler);

      // Anchor row "1" is in the initial visible window.
      expect(grid.getSnapshot().rowIdByIndex).toContain("1");

      // Scroll far down so the visible window no longer contains the anchor.
      grid.setViewport({ scrollTop: 300 * 32 });
      await drain(scheduler);

      const windowed = grid.getSnapshot().rowIdByIndex;
      // The anchor "1" has unmounted; the windowed projection is the post-scroll slice only.
      // (This is exactly the windowed list the react reducer used to slice over, which is why the
      // anchor was lost — indexOf("1") === -1 — and selection collapsed to a single row.)
      expect(windowed).not.toContain("1");
      expect(windowed).toContain("300");

      // The model resolves the absolute range 1..300 from the row cache, independent of the
      // visible window — every in-between data-row id is selected.
      const range = grid.getRowRangeIds("1", "300");
      expect(range).toEqual(Array.from({ length: 300 }, (_, i) => String(i + 1)));

      grid.destroy();
    });

    it("is endpoint-order independent and inclusive of both ends", async () => {
      const scheduler = createManualScheduler();
      const grid = createGrid({
        adapter: makeAdapter(100),
        getRowId: (r) => r.id,
        scheduler,
        prefetchRows: 0,
        initialViewport: { containerHeight: 100 * 32, rowHeight: 32 },
      });
      await drain(scheduler);

      const forward = grid.getRowRangeIds("3", "7");
      const backward = grid.getRowRangeIds("7", "3");
      expect(forward).toEqual(["3", "4", "5", "6", "7"]);
      expect(backward).toEqual(["3", "4", "5", "6", "7"]);

      // A single-row "range" returns just that row.
      expect(grid.getRowRangeIds("5", "5")).toEqual(["5"]);

      grid.destroy();
    });

    it("returns undefined when an endpoint is not present in any cached entry", async () => {
      const scheduler = createManualScheduler();
      const grid = createGrid({
        adapter: makeAdapter(20),
        getRowId: (r) => r.id,
        scheduler,
        prefetchRows: 0,
        initialViewport: { containerHeight: 5 * 32, rowHeight: 32 },
      });
      await drain(scheduler);

      // Row "999" does not exist / was never fetched: callers fall back to single-row selection.
      expect(grid.getRowRangeIds("0", "999")).toBeUndefined();

      grid.destroy();
    });

    it("skips synthetic detail rows in the span, returning data-row ids only", async () => {
      const scheduler = createManualScheduler();
      const grid = createGrid({
        adapter: makeAdapter(20),
        getRowId: (r) => r.id,
        scheduler,
        detailRows: true,
        prefetchRows: 0,
        initialViewport: { containerHeight: 20 * 32, rowHeight: 32 },
      });
      await drain(scheduler);

      // Expand a detail row inside the range; its synthetic id ("detail:2") sits between "2" and
      // "3" in projected index space but must NOT appear in the row-selection range.
      expect(grid.toggleDetail("2").ok).toBe(true);
      expect(grid.getSnapshot().rowIdByIndex.slice(2, 5)).toEqual(["2", "detail:2", "3"]);

      const range = grid.getRowRangeIds("1", "4");
      expect(range).toEqual(["1", "2", "3", "4"]);

      grid.destroy();
    });
  });
});
