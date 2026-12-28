import { EMPTY_SELECTION_STATE, Sel } from "../selection/sel";
import { describe, expect, it } from "vitest";
import { Operator } from "../filtering/operators";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { createManualScheduler } from "../testing/manual-scheduler";
import { createSelectingGrid as createGrid } from "../testing/selecting-grid";
import { GridConfigError } from "./create-grid";
import type { DetailExpansionChangeEvent, GridScrollEvent } from "./events";
import { internalOf } from "./internal-grid-api";

interface Row {
  id: string;
  amount: number;
  name: string;
}

const rows: Row[] = Array.from({ length: 50 }, (_, i) => ({
  id: String(i),
  amount: i,
  name: `r${i}`,
}));

const makeAdapter = () =>
  new InMemoryAdapter<Row>({
    rows,
    columns: [
      { id: "amount", field: "amount", type: "number" },
      { id: "name", field: "name", type: "string" },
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

describe("createGrid column mutators", () => {
  it("setColumnOrder writes to GridState.columns.order without triggering a refetch", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    let fetchCount = 0;
    const orig = adapter.getRows.bind(adapter);
    adapter.getRows = (q, ctx) => {
      fetchCount += 1;
      return orig(q, ctx);
    };
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    const before = fetchCount;
    grid.setColumnOrder(["name", "amount"]);
    await drain(scheduler);
    expect(fetchCount).toBe(before);
    expect(grid.getSnapshot().columnLayout.visibleMain.map((c) => c.id)).toEqual([
      "name",
      "amount",
    ]);
    grid.destroy();
  });

  it("setColumnWidth writes to GridState.columns.widths", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });
    grid.setColumnWidth("amount", 200);
    expect(grid.getSnapshot().columnLayout.widths.amount).toBe(200);
    grid.destroy();
  });

  it("setColumnPinning writes to GridState.columns.pinned", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });
    grid.setColumnPinning("amount", "end");
    expect(grid.getSnapshot().columnLayout.visibleEnd.map((c) => c.id)).toEqual(["amount"]);
    grid.setColumnPinning("amount", null);
    expect(grid.getSnapshot().columnLayout.visibleEnd).toEqual([]);
    grid.destroy();
  });

  it("setColumnOverlays re-runs normalization", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });
    const r = grid.setColumnOverlays([{ id: "amount", header: "Amount", width: 200 }]);
    expect(r.ok).toBe(true);
    grid.destroy();
  });

  it("setColumnOverlays returns validation error on schema override", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });
    const r = grid.setColumnOverlays([{ id: "amount", type: "currency" } as unknown as never]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe("validation");
    grid.destroy();
  });

  it("setColumnOverlays updates query validation for new view-only columns", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
      detailRows: true,
    });
    const overlays = grid.setColumnOverlays([
      { id: "computed", type: "custom", valueGetter: (row) => row.amount * 2 },
    ]);
    expect(overlays.ok).toBe(true);

    const sort = grid.setSort([{ field: "computed" as never, direction: "asc" }]);
    expect(sort.ok).toBe(false);
    if (!sort.ok) expect(sort.error.kind).toBe("validation");
    grid.destroy();
  });

  it("rejects initialState that hides every normalized column", () => {
    expect(() =>
      createGrid({
        adapter: makeAdapter(),
        getRowId: (r) => r.id,
        scheduler: createManualScheduler(),
        enabled: false,
        initialState: {
          version: 3,
          columns: {
            order: ["amount", "name"],
            widths: {},
            hidden: ["amount", "name"],
            pinned: {},
          },
          sort: undefined,
          expandedGroups: [],
          expandedDetail: [],
          selection: EMPTY_SELECTION_STATE,
        },
      }),
    ).toThrow(GridConfigError);
  });

  it("setColumnVisibility rejects hiding the last visible column", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
      detailRows: true,
    });

    expect(grid.setColumnVisibility("amount", false).ok).toBe(true);
    const r = grid.setColumnVisibility("name", false);

    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe("validation");
    expect(grid.getSnapshot().columnLayout.visibleMain.map((c) => c.id)).toEqual(["name"]);
    grid.destroy();
  });
});

describe("createGrid state mutators", () => {
  it("applyState reorders columns + applies sort", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler,
    });
    await drain(scheduler);
    const r = grid.applyState({
      version: 3,
      columns: {
        order: ["name", "amount"],
        widths: { amount: 150 },
        hidden: [],
        pinned: {},
      },
      sort: [{ field: "amount", direction: "desc" }],
      expandedGroups: [],
      expandedDetail: [],
      selection: EMPTY_SELECTION_STATE,
    });
    expect(r.ok).toBe(true);
    await drain(scheduler);
    expect(grid.getSnapshot().columnLayout.widths.amount).toBe(150);
    grid.destroy();
  });

  it("applyState drops a state.sort referencing a view-only column", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
      columns: [{ id: "row-actions", type: "actions", actions: [] }],
    });
    const warnings: unknown[] = [];
    grid.events.warning.subscribe((event) => warnings.push(event));
    const r = grid.applyState({
      version: 3,
      columns: { order: [], widths: {}, hidden: [], pinned: {} },
      sort: [{ field: "row-actions" as never, direction: "asc" }],
      expandedGroups: [],
      expandedDetail: [],
      selection: EMPTY_SELECTION_STATE,
    });
    expect(r.ok).toBe(true);
    expect(grid.getState().sort).toEqual([]);
    expect(warnings).toMatchObject([{ facet: "sort", columnId: "row-actions" }]);
    grid.destroy();
  });

  it("setFilter rejects view-only columns before reaching the adapter", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    let fetchCount = 0;
    const orig = adapter.getRows.bind(adapter);
    adapter.getRows = (q, ctx) => {
      fetchCount += 1;
      return orig(q, ctx);
    };
    const grid = createGrid({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      filterDebounceMs: 0,
      columns: [{ id: "computed", type: "custom", valueGetter: (row) => row.amount * 2 }],
    });
    await drain(scheduler);
    const before = fetchCount;

    const r = grid.setFilter({
      kind: "predicate",
      predicate: { field: "computed" as never, op: Operator.Eq, value: 2 },
    });

    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe("validation");
    await drain(scheduler);
    expect(fetchCount).toBe(before);
    grid.destroy();
  });

  it("setFilter returns validation errors from canonical query validation", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    let fetchCount = 0;
    const orig = adapter.getRows.bind(adapter);
    adapter.getRows = (q, ctx) => {
      fetchCount += 1;
      return orig(q, ctx);
    };
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler, filterDebounceMs: 0 });
    await drain(scheduler);
    const before = fetchCount;

    const r = grid.setFilter({
      kind: "predicate",
      predicate: { field: "amount", op: Operator.Eq, value: (() => 1) as unknown },
    });

    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe("validation");
    await drain(scheduler);
    expect(fetchCount).toBe(before);
    grid.destroy();
  });

  it("applyState partial merges omitted fields with existing state", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler,
    });
    await drain(scheduler);
    grid.setSelection(Sel.fromIds(["1"]));

    const r = grid.applyState(
      {
        columns: { order: ["name", "amount"], widths: { amount: 180 }, hidden: [], pinned: {} },
      },
      { partial: true },
    );

    expect(r.ok).toBe(true);
    expect(grid.getSnapshot().columnLayout.widths.amount).toBe(180);
    // selection key absent -> left untouched.
    const selection = grid.getSnapshot().selection;
    expect(selection.base).toBe("none");
    if (selection.base === "none") {
      expect(selection.include.has("1")).toBe(true);
    }
    grid.destroy();
  });

  it("applyState accepts valid groupBy state without the temporary grouped rendering error", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });
    const r = grid.applyState({
      version: 3,
      columns: { order: [], widths: {}, hidden: [], pinned: {} },
      sort: undefined,
      groupBy: [{ field: "amount" }],
      expandedGroups: [],
      expandedDetail: [],
      selection: EMPTY_SELECTION_STATE,
    });
    expect(r.ok).toBe(true);
    expect(grid.getState().groupBy).toEqual([{ field: "amount" }]);
    grid.destroy();
  });

  it("applyState still validates groupBy capabilities and schema", () => {
    const adapter = makeAdapter();
    adapter.capabilities.grouping.enabled = false;
    const grid = createGrid({
      adapter,
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });
    const warnings: unknown[] = [];
    grid.events.warning.subscribe((event) => warnings.push(event));
    const r = grid.applyState({
      version: 3,
      columns: { order: [], widths: {}, hidden: [], pinned: {} },
      sort: undefined,
      groupBy: [{ field: "amount" }],
      expandedGroups: [],
      expandedDetail: [],
      selection: EMPTY_SELECTION_STATE,
    });
    expect(r.ok).toBe(true);
    expect(grid.getState().groupBy).toEqual([]);
    expect(warnings).toMatchObject([{ facet: "groupBy", columnId: "amount" }]);
    grid.destroy();
  });

  it("getState round-trips selection as array-backed and view query", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });
    grid.setSelection(Sel.fromIds(["1", "2"]));
    const state = grid.getState();
    expect(state.selection.base).toBe("none");
    if (state.selection.base === "none") {
      expect(state.selection.include).toEqual([
        ["1", null],
        ["2", null],
      ]);
    }
    grid.destroy();
  });

  it("getState returns v3 and preserves initial aggregations", () => {
    const aggregations = [{ field: "amount" as const, function: "sum" as const, as: "total" }];
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
      initialState: {
        version: 3,
        columns: { order: ["amount", "name"], widths: {}, hidden: [], pinned: {} },
        sort: undefined,
        expandedGroups: [],
        expandedDetail: [],
        selection: EMPTY_SELECTION_STATE,
        aggregations,
      },
    });

    const state = grid.getState();

    expect(state.version).toBe(3);
    expect(state.aggregations).toBe(aggregations);
    grid.destroy();
  });

  it("setGroupBy updates state and emits groupByChange", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });
    const events: unknown[] = [];
    grid.events.groupByChange.subscribe((event) => events.push(event));

    const result = grid.setGroupBy([{ field: "amount" }]);

    expect(result.ok).toBe(true);
    expect(grid.getState().groupBy).toEqual([{ field: "amount" }]);
    expect(events).toEqual([
      {
        groupBy: [{ field: "amount" }],
        previousGroupBy: undefined,
        source: "api",
      },
    ]);
    grid.destroy();
  });

  it("setGroupBy clears expanded groups and emits groupExpansionChange when grouping changes", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });
    const events: unknown[] = [];
    grid.setGroupBy([{ field: "name" }]);
    grid.setGroupExpansion(['group:name:string:"Alpha"']);
    grid.events.groupExpansionChange.subscribe((event) => events.push(event));

    const result = grid.setGroupBy([{ field: "amount" }]);

    expect(result.ok).toBe(true);
    expect(grid.getState().expandedGroups).toEqual([]);
    expect(events).toEqual([
      {
        expandedGroups: [],
        previousExpandedGroups: ['group:name:string:"Alpha"'],
        source: "api",
      },
    ]);
    grid.destroy();
  });

  it("setGroupBy preserves expanded parent groups when appending a level", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });
    const events: unknown[] = [];
    grid.setGroupBy([{ field: "name" }]);
    grid.setGroupExpansion(['group:name:string:"Alpha"']);
    grid.events.groupExpansionChange.subscribe((event) => events.push(event));

    const result = grid.setGroupBy([{ field: "name" }, { field: "amount" }]);

    expect(result.ok).toBe(true);
    expect(grid.getState().expandedGroups).toEqual(['group:name:string:"Alpha"']);
    expect(events).toEqual([]);
    grid.destroy();
  });

  it("setAggregations persists clauses and emits aggregationsChange", () => {
    const aggregations = [{ function: "sum" as const, field: "amount" as const, as: "amountSum" }];
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });
    const events: unknown[] = [];
    grid.events.aggregationsChange.subscribe((event) => events.push(event));

    const result = grid.setAggregations(aggregations);

    expect(result.ok).toBe(true);
    expect(grid.getState().aggregations).toEqual(aggregations);
    expect(events).toEqual([
      {
        aggregations,
        previousAggregations: undefined,
        source: "api",
      },
    ]);
    grid.destroy();
  });

  it("setGroupExpansion stores expandedGroups and emits groupExpansionChange", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });
    const events: unknown[] = [];
    grid.events.groupExpansionChange.subscribe((event) => events.push(event));

    const result = grid.setGroupExpansion(["group:amount:1"]);

    expect(result.ok).toBe(true);
    expect(grid.getState().expandedGroups).toEqual(["group:amount:1"]);
    expect(events).toEqual([
      {
        expandedGroups: ["group:amount:1"],
        previousExpandedGroups: [],
        source: "api",
      },
    ]);
    grid.destroy();
  });

  it("setDetailExpansion stores unique ids in input order and emits detailExpansionChange", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
      detailRows: true,
    });
    const events: DetailExpansionChangeEvent[] = [];
    grid.events.detailExpansionChange.subscribe((event) => events.push(event));

    const result = grid.setDetailExpansion(["2", "1", "2"]);

    expect(result.ok).toBe(true);
    expect(grid.getState().expandedDetail).toEqual(["2", "1"]);
    expect(events).toEqual([
      {
        expandedDetail: ["2", "1"],
        previousExpandedDetail: [],
        source: "api",
      },
    ]);
    grid.destroy();
  });

  it("applyState restores expandedDetail and emits detailExpansionChange from state", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
      detailRows: true,
    });
    const events: DetailExpansionChangeEvent[] = [];
    grid.events.detailExpansionChange.subscribe((event) => events.push(event));

    const result = grid.applyState({
      version: 3,
      columns: { order: [], widths: {}, hidden: [], pinned: {} },
      sort: undefined,
      expandedGroups: [],
      expandedDetail: ["4", "3", "4"],
      selection: EMPTY_SELECTION_STATE,
    });

    expect(result.ok).toBe(true);
    expect(grid.getState().expandedDetail).toEqual(["4", "3"]);
    expect(events).toEqual([
      {
        expandedDetail: ["4", "3"],
        previousExpandedDetail: [],
        source: "state",
      },
    ]);
    grid.destroy();
  });

  it("toggleDetail toggles expandedDetail only for loaded data rows", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler,
      detailRows: true,
    });
    await drain(scheduler);
    const firstId = grid.getSnapshot().rows.find((row) => row.kind === "data")?.rowId;
    if (firstId === undefined) throw new Error("expected loaded data row");

    expect(grid.toggleDetail(firstId).ok).toBe(true);
    expect(grid.getState().expandedDetail).toEqual([firstId]);
    expect(grid.toggleDetail(firstId).ok).toBe(true);
    expect(grid.getState().expandedDetail).toEqual([]);

    const missing = grid.toggleDetail("9999");
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.kind).toBe("validation");
    grid.destroy();
  });

  it("returns validation errors for detail APIs when detail rows are disabled", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({ adapter: makeAdapter(), getRowId: (r) => r.id, scheduler });
    await drain(scheduler);

    const firstId = grid.getSnapshot().rows.find((row) => row.kind === "data")?.rowId;
    if (firstId === undefined) throw new Error("expected loaded data row");

    for (const result of [
      grid.toggleDetail(firstId),
      grid.setDetailExpansion([firstId]),
      grid.setRenderRowHeight(`detail:${firstId}`, 88),
    ]) {
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.kind).toBe("validation");
    }
    expect(grid.getState().expandedDetail).toEqual([]);
    expect(grid.getSnapshot().rows.some((row) => row.kind === "detail")).toBe(false);
    grid.destroy();
  });

  it("setRenderRowHeight rejects invalid heights", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
      detailRows: true,
    });

    for (const height of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const result = grid.setRenderRowHeight("detail:1", height);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.kind).toBe("validation");
    }
    grid.destroy();
  });

  it("setRenderRowHeight stores measured detail heights in the snapshot but not GridState", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler,
      detailRows: true,
    });
    await drain(scheduler);
    const firstId = grid.getSnapshot().rows.find((row) => row.kind === "data")?.rowId;
    if (firstId === undefined) throw new Error("expected loaded data row");

    expect(grid.toggleDetail(firstId).ok).toBe(true);
    const detailId = `detail:${firstId}`;
    expect(grid.getSnapshot().renderRowMetrics?.heights.slice(0, 2)).toEqual([32, 96]);

    const result = grid.setRenderRowHeight(detailId, 88);

    expect(result.ok).toBe(true);
    expect(grid.getSnapshot().renderRowMetrics?.heights.slice(0, 2)).toEqual([32, 88]);
    expect(grid.getSnapshot().renderRowMetrics?.offsets.slice(0, 3)).toEqual([0, 32, 120]);
    expect(grid.getState().expandedDetail).toEqual([firstId]);
    expect("renderRowMetrics" in grid.getState()).toBe(false);
    grid.destroy();
  });

  it("keeps measured detail heights when the view query changes: nobody measures a row again that stays drawn", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler,
      detailRows: true,
      filterDebounceMs: 0,
    });
    await drain(scheduler);

    expect(grid.toggleDetail("0").ok).toBe(true);
    expect(grid.setRenderRowHeight("detail:0", 140).ok).toBe(true);
    expect(grid.getSnapshot().renderRowMetrics?.heights.slice(0, 2)).toEqual([32, 140]);

    expect(
      grid.setFilter({
        kind: "predicate",
        predicate: { field: "amount", op: Operator.Eq, value: 0 },
      }).ok,
    ).toBe(true);
    await drain(scheduler);

    expect(grid.getState().expandedDetail).toEqual(["0"]);
    expect(grid.getSnapshot().renderRowMetrics?.heights.slice(0, 2)).toEqual([32, 140]);
    grid.destroy();
  });

  it("toggleGroup returns validation error for unknown unloaded group id", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });

    const result = grid.toggleGroup("group:amount:1");

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("validation");
    grid.destroy();
  });

  it("setSelection rejects all-matching when the adapter cannot honor it", () => {
    const adapter = makeAdapter();
    adapter.capabilities.selectAllAcrossPages = false;
    const grid = createGrid({
      adapter,
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });

    const r = grid.setSelection(Sel.selectAll(Sel.empty<Row>({}, [])));

    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe("validation");
    grid.destroy();
  });

  // design §5 Phase 12 edge c: an all-matching restore is accepted only with
  // selectAllAcrossPages. A state/URL restore is resilient — on a missing capability the apply
  // SUCCEEDS but the selection auto-clears to empty explicit (only setSelection hard-rejects).
  it("applyState auto-clears all-matching selection when unsupported", () => {
    const adapter = makeAdapter();
    adapter.capabilities.selectAllAcrossPages = false;
    const grid = createGrid({
      adapter,
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });

    const r = grid.applyState({
      version: 3,
      columns: { order: ["amount", "name"], widths: {}, hidden: [], pinned: {} },
      sort: undefined,
      expandedGroups: [],
      expandedDetail: [],
      selection: Sel.serialize(Sel.selectAll(Sel.empty({}, []))),
    });

    expect(r.ok).toBe(true);
    expect(grid.getSnapshot().selection.base).toBe("none");
    grid.destroy();
  });

  it("applyState rejects state that hides every normalized column", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });

    const r = grid.applyState({
      version: 3,
      columns: { order: ["amount", "name"], widths: {}, hidden: ["amount", "name"], pinned: {} },
      sort: undefined,
      expandedGroups: [],
      expandedDetail: [],
      selection: EMPTY_SELECTION_STATE,
    });

    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe("validation");
    grid.destroy();
  });
});

describe("createGrid imperative commands", () => {
  it("focusCell writes pendingFocusRequest with first visible column id", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({ adapter: makeAdapter(), getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    const firstId = grid.getSnapshot().rowIdByIndex[0];
    expect(firstId).toBeDefined();
    if (firstId === undefined) throw new Error("no rows");
    grid.setColumnPinning("name", "start");
    const r = grid.focusCell(firstId);
    expect(r.ok).toBe(true);
    const req = grid.getSnapshot().pendingFocusRequest;
    expect(req?.rowId).toBe(firstId);
    expect(req?.columnId).toBe("name");
    expect(grid.getSnapshot().focusedCell).toEqual({ rowId: firstId, columnId: "name" });
    grid.destroy();
  });

  it("focusCell returns validation error when row is not loaded", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });
    const r = grid.focusCell("999");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe("validation");
    grid.destroy();
  });

  it("focusCell rejects hidden or unknown column ids", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({ adapter: makeAdapter(), getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    const firstId = grid.getSnapshot().rowIdByIndex[0];
    if (firstId === undefined) throw new Error("no rows");

    grid.setColumnVisibility("amount", false);
    const hidden = grid.focusCell(firstId, "amount");
    const unknown = grid.focusCell(firstId, "missing");
    const valid = grid.focusCell(firstId, "name");

    expect(hidden.ok).toBe(false);
    expect(unknown.ok).toBe(false);
    expect(valid.ok).toBe(true);
    if (!hidden.ok) expect(hidden.error.kind).toBe("validation");
    if (!unknown.ok) expect(unknown.error.kind).toBe("validation");
    expect(grid.getSnapshot().pendingFocusRequest?.id).toBe(1);
    grid.destroy();
  });

  it("_ackScrollRequest clears the pending request only when ids match", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({ adapter: makeAdapter(), getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    const firstId = grid.getSnapshot().rowIdByIndex[0];
    if (firstId === undefined) throw new Error("no rows");
    grid.scrollToRow(firstId);
    const req = grid.getSnapshot().pendingScrollRequest;
    expect(req).toBeDefined();
    if (!req) throw new Error("expected request");
    internalOf(grid)._ackScrollRequest(req.id + 100);
    expect(grid.getSnapshot().pendingScrollRequest?.id).toBe(req.id);
    internalOf(grid)._ackScrollRequest(req.id);
    expect(grid.getSnapshot().pendingScrollRequest).toBeUndefined();
    grid.destroy();
  });

  it("_ackFocusRequest clears the pending focus request", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({ adapter: makeAdapter(), getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    const firstId = grid.getSnapshot().rowIdByIndex[0];
    if (firstId === undefined) throw new Error("no rows");
    grid.focusCell(firstId);
    const req = grid.getSnapshot().pendingFocusRequest;
    if (!req) throw new Error("expected request");
    internalOf(grid)._ackFocusRequest(req.id);
    expect(grid.getSnapshot().pendingFocusRequest).toBeUndefined();
    grid.destroy();
  });

  it("_notifyRowFocus emits via events.rowFocus", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });
    const events: unknown[] = [];
    grid.events.rowFocus.subscribe((e) => events.push(e));
    internalOf(grid)._notifyRowFocus("r1", "keyboard");
    expect(events).toEqual([{ rowId: "r1", source: "keyboard" }]);
    grid.destroy();
  });
});

describe("createGrid query helpers", () => {
  it("getCellValue reads from cache and falls back to undefined for unknown rows", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({ adapter: makeAdapter(), getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    const firstId = grid.getSnapshot().rowIdByIndex[0];
    if (firstId === undefined) throw new Error("no rows");
    expect(grid.getCellValue(firstId, "amount")).toBe(0);
    expect(grid.getCellValue("9999", "amount")).toBeUndefined();
    expect(grid.getCellValue(firstId, "unknown")).toBeUndefined();
    grid.destroy();
  });

  it("getCellValue resolves loaded view-only valueGetter columns", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler,
      columns: [{ id: "double", type: "custom", valueGetter: (row) => row.amount * 2 }],
    });
    await drain(scheduler);
    const firstId = grid.getSnapshot().rowIdByIndex[0];
    if (firstId === undefined) throw new Error("no rows");
    expect(grid.getCellValue(firstId, "double")).toBe(0);
    grid.destroy();
  });

  it("exposes grid, cell, row, and viewport subscriptions through GridApi", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({ adapter: makeAdapter(), getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    const gridEvents: unknown[] = [];
    const cellEvents: unknown[] = [];
    const rowEvents: unknown[] = [];
    const viewportEvents: unknown[] = [];
    const offGrid = grid.subscribe(() => gridEvents.push("grid"));
    const firstId = grid.getSnapshot().rowIdByIndex[0];
    if (firstId === undefined) throw new Error("no rows");
    const offCell = grid.subscribeCell(firstId, "amount", () => cellEvents.push("cell"));
    const offRow = grid.subscribeRow(firstId, () => rowEvents.push("row"));
    const offViewport = grid.subscribeViewport(() => viewportEvents.push("viewport"));

    grid.setColumnWidth("amount", 250);
    grid.setViewport({ scrollLeft: 12 });
    // Scroll offsets are published by the next frame's projection (one publication per frame).
    expect(gridEvents).toEqual(["grid"]);
    await drain(scheduler);
    offGrid();
    offCell();
    offRow();
    offViewport();

    expect(gridEvents).toEqual(["grid", "grid"]);
    expect(cellEvents).toEqual([]);
    expect(rowEvents).toEqual([]);
    expect(viewportEvents).toEqual(["viewport"]);
    grid.destroy();
  });

  it("getFormattedCellValue uses defaultFormatValue", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler,
      columns: [{ id: "amount", numberFormat: { minimumFractionDigits: 2 } }],
    });
    await drain(scheduler);
    const firstId = grid.getSnapshot().rowIdByIndex[0];
    if (firstId === undefined) throw new Error("no rows");
    expect(grid.getFormattedCellValue(firstId, "amount")).toBe("0.00");
    expect(grid.getFormattedCellValue("9999", "amount")).toBe("");
    expect(grid.getFormattedCellValue(firstId, "missing")).toBe("");
    grid.destroy();
  });
});

describe("createGrid refetch + invalidate", () => {
  it("refetch clears cache for current view and re-fetches", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    let fetchCount = 0;
    const orig = adapter.getRows.bind(adapter);
    adapter.getRows = (q, ctx) => {
      fetchCount += 1;
      return orig(q, ctx);
    };
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    const before = fetchCount;
    const r = grid.refresh({ mode: "reset" });
    expect(r.ok).toBe(true);
    await drain(scheduler);
    expect(fetchCount).toBeGreaterThan(before);
    grid.destroy();
  });

  it("invalidate transitions to refreshing and re-fetches", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({ adapter: makeAdapter(), getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    const r = grid.invalidate("test");
    expect(r.ok).toBe(true);
    await drain(scheduler);
    expect(grid.getSnapshot().queryState.kind).toBe("success");
    grid.destroy();
  });
});

describe("createGrid filter/sort debounce", () => {
  it("coalesces three rapid setFilter calls into one fetch", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    let fetchCount = 0;
    const orig = adapter.getRows.bind(adapter);
    adapter.getRows = (q, ctx) => {
      fetchCount += 1;
      return orig(q, ctx);
    };
    const grid = createGrid({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      filterDebounceMs: 100,
    });
    await drain(scheduler);
    const before = fetchCount;
    for (let i = 0; i < 3; i += 1) {
      grid.setFilter({
        kind: "predicate",
        predicate: { field: "amount", op: Operator.Gt, value: i },
      });
      scheduler.advance(40);
    }
    scheduler.advance(110);
    await drain(scheduler);
    // Just the final filter fetch.
    expect(fetchCount - before).toBe(1);
    grid.destroy();
  });

  it("setSort with sortDebounceMs: 0 fires the fetch on the next frame", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    let fetchCount = 0;
    const orig = adapter.getRows.bind(adapter);
    adapter.getRows = (q, ctx) => {
      fetchCount += 1;
      return orig(q, ctx);
    };
    const grid = createGrid({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
    });
    await drain(scheduler);
    const before = fetchCount;
    grid.setSort([{ field: "amount", direction: "desc" }]);
    await drain(scheduler);
    expect(fetchCount).toBeGreaterThan(before);
    grid.destroy();
  });

  it("exposes row-level conditional-format config on the snapshot", () => {
    const rowFormat = {
      rowClassName: "bmesh-row-tone-neutral",
      rowClassRules: { "bmesh-row-tone-danger": (r: Row) => r.amount < 0 },
    };
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      enabled: false,
      rowClassName: rowFormat.rowClassName,
      rowClassRules: rowFormat.rowClassRules,
    });
    expect(grid.getSnapshot().rowFormat?.rowClassName).toBe("bmesh-row-tone-neutral");
    expect(grid.getSnapshot().rowFormat?.rowClassRules).toBe(rowFormat.rowClassRules);
    grid.destroy();
  });
});

describe("createGrid all-matching selection scope", () => {
  it("treats all-matching selections with equal scope filters as equal", () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    adapter.capabilities.selectAllAcrossPages = true;
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    const filter = {
      kind: "predicate" as const,
      predicate: { field: "amount" as const, op: Operator.Gt, value: 10 },
    };
    // T0.3: an all-matching scope is only accepted when its filter equals the active filter.
    grid.setFilter(filter);
    expect(grid.setSelection(Sel.selectAll(Sel.empty<Row>({ filter }, []))).ok).toBe(true);
    let emissions = 0;
    grid.events.selectionChange.subscribe(() => {
      emissions += 1;
    });
    // Same scope filter, structurally re-created: no change emitted.
    grid.setSelection(Sel.selectAll(Sel.empty<Row>({ filter: { ...filter } }, [])));
    expect(emissions).toBe(0);
    grid.destroy();
  });
});

describe("createGrid getEffectiveFilter", () => {
  it("getEffectiveFilter returns the merged programmatic and column filter", () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({ adapter: makeAdapter(), getRowId: (r) => r.id, scheduler });
    expect(grid.getEffectiveFilter()).toBeUndefined();
    const filter = {
      kind: "predicate" as const,
      predicate: { field: "amount" as const, op: Operator.Gt, value: 10 },
    };
    grid.setFilter(filter);
    expect(grid.getEffectiveFilter()).toEqual(filter);
    grid.destroy();
  });
});

describe("createGrid applyState overload", () => {
  it("accepts a ClearableGridStatePatch in partial mode and a full state otherwise", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });
    // Partial: a patch with no version and an explicit-undefined clear typechecks.
    expect(grid.applyState({ filter: undefined }, { partial: true }).ok).toBe(true);
    // Full: a versioned PersistedGridState typechecks.
    const full = grid.getState();
    expect(grid.applyState(full).ok).toBe(true);
    grid.destroy();
  });
});

describe("createGrid applyState partial clearing rule", () => {
  const setup = () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler,
      enabled: false,
    });
    return { grid, scheduler };
  };

  it("present-with-undefined clears the field; absent key leaves it untouched", () => {
    const { grid } = setup();
    grid.setSort([{ field: "amount", direction: "asc" }]);
    grid.setFilter({
      kind: "predicate",
      predicate: { field: "amount", op: Operator.Gt, value: 5 },
    });

    // Clear filter, leave sort untouched (key absent).
    expect(grid.applyState({ filter: undefined }, { partial: true }).ok).toBe(true);
    expect(grid.getState().filter).toBeUndefined();
    expect(grid.getState().sort).toEqual([{ field: "amount", direction: "asc" }]);

    // Clear sort.
    expect(grid.applyState({ sort: undefined }, { partial: true }).ok).toBe(true);
    expect(grid.getState().sort).toEqual([]);
    grid.destroy();
  });

  it("clears columns.widths as a whole record and resets order from the schema default", () => {
    const { grid } = setup();
    grid.setColumnWidth("amount", 200);
    grid.setColumnOrder(["name", "amount"]);

    expect(grid.applyState({ columns: { widths: undefined } }, { partial: true }).ok).toBe(true);
    expect(grid.getState().columns.widths).toEqual({});
    // order untouched (sub-key absent)
    expect(grid.getState().columns.order).toEqual(["name", "amount"]);

    expect(grid.applyState({ columns: { order: undefined } }, { partial: true }).ok).toBe(true);
    expect(grid.getState().columns.order).toEqual(["amount", "name"]);
    grid.destroy();
  });

  it("clears selection to empty explicit when selection is present-with-undefined", () => {
    const { grid } = setup();
    grid.setSelection(Sel.fromIds(["0", "1"]));
    expect(grid.applyState({ selection: undefined }, { partial: true }).ok).toBe(true);
    const sel = grid.getState().selection;
    expect(sel.base).toBe("none");
    if (sel.base === "none") expect(sel.include).toEqual([]);
    grid.destroy();
  });

  // Clearing Table (design §3 T0.1): groupBy and aggregations clear to [] (empty array),
  // not undefined, when present-with-undefined in partial mode.
  it("clears groupBy to [] when present-with-undefined", () => {
    const { grid } = setup();
    grid.setGroupBy([{ field: "name" }]);
    expect(grid.getState().groupBy).toEqual([{ field: "name" }]);
    expect(grid.applyState({ groupBy: undefined }, { partial: true }).ok).toBe(true);
    expect(grid.getState().groupBy).toEqual([]);
    grid.destroy();
  });

  it("clears aggregations to [] when present-with-undefined", () => {
    const { grid } = setup();
    grid.setAggregations([{ field: "amount", function: "sum", as: "amountSum" }]);
    expect(grid.getState().aggregations).toEqual([
      { field: "amount", function: "sum", as: "amountSum" },
    ]);
    expect(grid.applyState({ aggregations: undefined }, { partial: true }).ok).toBe(true);
    expect(grid.getState().aggregations).toEqual([]);
    grid.destroy();
  });
});

describe("createGrid applyState onUnknownRef", () => {
  const setup = () =>
    createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });

  it("'error' rejects an unknown sort ref", () => {
    const grid = setup();
    const result = grid.applyState(
      { sort: [{ field: "ghost" as never, direction: "asc" }] },
      { partial: true, onUnknownRef: "error" },
    );
    expect(result.ok).toBe(false);
    grid.destroy();
  });

  it("'drop' silently drops an unknown sort ref but keeps known ones", () => {
    const grid = setup();
    const result = grid.applyState(
      {
        sort: [
          { field: "ghost" as never, direction: "asc" },
          { field: "amount", direction: "desc" },
        ],
      },
      { partial: true, onUnknownRef: "drop" },
    );
    expect(result.ok).toBe(true);
    expect(grid.getState().sort).toEqual([{ field: "amount", direction: "desc" }]);
    grid.destroy();
  });

  it("'drop' silently drops an unknown groupBy ref but keeps known ones", () => {
    const grid = setup();
    const result = grid.applyState(
      { groupBy: [{ field: "ghost" as never }, { field: "name" }] },
      { partial: true, onUnknownRef: "drop" },
    );
    expect(result.ok).toBe(true);
    expect(grid.getState().groupBy).toEqual([{ field: "name" }]);
    grid.destroy();
  });

  it("'drop' silently drops an unknown aggregations ref but keeps known ones", () => {
    const grid = setup();
    const result = grid.applyState(
      {
        aggregations: [
          { field: "ghost" as never, function: "sum", as: "ghostSum" },
          { field: "amount", function: "sum", as: "amountSum" },
        ],
      },
      { partial: true, onUnknownRef: "drop" },
    );
    expect(result.ok).toBe(true);
    expect(grid.getState().aggregations).toEqual([
      { field: "amount", function: "sum", as: "amountSum" },
    ]);
    grid.destroy();
  });

  it("'drop' (default) drops an unknown filter ref, and names it", () => {
    const grid = setup();
    const warnings: unknown[] = [];
    grid.events.warning.subscribe((event) => warnings.push(event));
    const result = grid.applyState(
      {
        filter: {
          kind: "predicate",
          predicate: { field: "ghost" as never, op: Operator.Eq, value: 1 },
        },
      },
      { partial: true },
    );
    expect(result.ok).toBe(true);
    expect(grid.getState().filter).toBeUndefined();
    expect(warnings).toMatchObject([{ facet: "filter", columnId: "ghost" }]);
    grid.destroy();
  });

  // ADR-0011, note of 2026-12-28: a filter goes like any other clause, and is named.
  it("'error' rejects the whole apply on an unknown columnFilter ref", () => {
    const grid = setup();
    const result = grid.applyState(
      { columnFilters: { ghost: { op: "eq", value: 1 } } },
      { partial: true, onUnknownRef: "error" },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("validation");
    grid.destroy();
  });

  it("'drop' drops an unknown columnFilter ref, and names it", () => {
    const grid = setup();
    const warnings: unknown[] = [];
    grid.events.warning.subscribe((event) => warnings.push(event));
    const result = grid.applyState(
      { columnFilters: { ghost: { op: "eq", value: 1 } } },
      { partial: true, onUnknownRef: "drop" },
    );
    expect(result.ok).toBe(true);
    expect(grid.getState().columnFilters).toBeUndefined();
    expect(warnings).toMatchObject([{ facet: "columnFilters", columnId: "ghost" }]);
    grid.destroy();
  });
});

describe("createGrid all-matching ingress filter equality (T0.3)", () => {
  const filterA = {
    kind: "predicate" as const,
    predicate: { field: "amount" as const, op: Operator.Gt, value: 5 },
  };
  const filterB = {
    kind: "predicate" as const,
    predicate: { field: "amount" as const, op: Operator.Gt, value: 9 },
  };

  it("setSelection rejects an all-matching scope whose filter != active filter", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    grid.setFilter(filterA);
    const result = grid.setSelection(Sel.selectAll(Sel.empty<Row>({ filter: filterB }, [])));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("validation");
    grid.destroy();
  });

  it("setSelection accepts an all-matching scope whose filter == active filter", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    grid.setFilter(filterA);
    const result = grid.setSelection(Sel.selectAll(Sel.empty<Row>({ filter: filterA }, [])));
    expect(result.ok).toBe(true);
    grid.destroy();
  });

  it("applyState restore auto-clears an all-matching selection whose scope.filter != active filter", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    // Establish a real all-matching selection over filterA so the prior selection is non-empty.
    grid.setFilter(filterA);
    grid.selectAllMatching();
    expect(grid.getSnapshot().selection.base).toBe("all");
    const events: { source: string; kind: string }[] = [];
    grid.events.selectionChange.subscribe((e) =>
      events.push({ source: e.source, kind: e.selection.base }),
    );
    // Restore: active filter becomes filterB, but the restored selection scope carries filterA
    // -> mismatch -> auto-clear to empty explicit, emitting source 'view-change'.
    const result = grid.applyState({
      version: 3,
      columns: { order: ["amount", "name"], widths: {}, hidden: [], pinned: {} },
      filter: filterB,
      sort: undefined,
      expandedGroups: [],
      expandedDetail: [],
      selection: Sel.serialize(Sel.selectAll(Sel.empty({ filter: filterA }, []))),
    });
    expect(result.ok).toBe(true);
    expect(grid.getSnapshot().selection.base).toBe("none");
    expect(events.some((e) => e.source === "view-change" && e.kind === "none")).toBe(true);
    grid.destroy();
  });

  it("applyState restore keeps an all-matching selection whose scope.filter == active filter", async () => {
    const scheduler = createManualScheduler();
    const adapter = Object.assign(makeAdapter(), { sourceId: "books" });
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    const result = grid.applyState({
      version: 3,
      columns: { order: ["amount", "name"], widths: {}, hidden: [], pinned: {} },
      filter: filterB,
      sort: undefined,
      expandedGroups: [],
      expandedDetail: [],
      selection: {
        version: 1,
        source: "books",
        base: "all",
        scope: { filter: filterB } as never,
        groupBy: [],
        rules: [],
        include: [],
        exclude: [],
      },
    });
    expect(result.ok).toBe(true);
    expect(grid.getSnapshot().selection.base).toBe("all");
    grid.destroy();
  });
});

describe("createGrid default-state + normalized-column introspection", () => {
  it("getDefaultState derives column order from the schema with empty fields", () => {
    const grid = createGrid({ adapter: makeAdapter(), getRowId: (r) => r.id, enabled: false });
    const state = grid.getDefaultState();
    expect(state.version).toBe(3);
    expect(state.columns.order).toEqual(grid.getNormalizedColumns().map((c) => c.id));
    expect(state.sort).toEqual([]);
    expect(state.selection).toEqual(EMPTY_SELECTION_STATE);
    grid.destroy();
  });
});

describe("createGrid i18n setters", () => {
  it("setMessages re-snapshots with the new messages without refetching", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    let fetchCount = 0;
    const orig = adapter.getRows.bind(adapter);
    adapter.getRows = (q, ctx) => {
      fetchCount += 1;
      return orig(q, ctx);
    };
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    const before = fetchCount;
    const result = grid.setMessages({ "grid.loading": "Cargando" });
    await drain(scheduler);
    expect(result.ok).toBe(true);
    expect(fetchCount).toBe(before);
    expect(grid.getSnapshot().messages?.["grid.loading"]).toBe("Cargando");
    grid.destroy();
  });

  it("setLocale updates snapshot.locale and re-snapshots without refetch", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    let fetchCount = 0;
    const orig = adapter.getRows.bind(adapter);
    adapter.getRows = (q, ctx) => {
      fetchCount += 1;
      return orig(q, ctx);
    };
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    const before = fetchCount;
    const result = grid.setLocale("de-DE");
    await drain(scheduler);
    expect(result.ok).toBe(true);
    expect(fetchCount).toBe(before);
    expect(grid.getSnapshot().locale).toBe("de-DE");
    grid.destroy();
  });

  it("setLocale notifies subscribed cell channels so cells re-format", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    let cellNotifications = 0;
    grid.subscribeCell("0", "amount", () => (cellNotifications += 1));
    grid.subscribeRow("0", () => undefined);
    grid.setLocale("fr-FR");
    expect(cellNotifications).toBeGreaterThan(0);
    grid.destroy();
  });

  it("setLocale validates a non-empty string", () => {
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, enabled: false });
    const result = grid.setLocale("");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("validation");
    grid.destroy();
  });

  it("setMessages / setLocale on a destroyed grid return a lifecycle error", () => {
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, enabled: false });
    grid.destroy();
    const m = grid.setMessages({ "grid.loading": "x" });
    expect(m.ok).toBe(false);
    if (!m.ok) expect(m.error.kind).toBe("lifecycle");
  });
});

describe("createGrid scroll source + absolute-index scroll", () => {
  it("emits GridScrollEvent.source 'user' for a DOM-driven viewport scroll", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({ adapter: makeAdapter(), getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    const events: GridScrollEvent[] = [];
    grid.events.scroll.subscribe((event) => events.push(event));

    grid.setViewport({ scrollTop: 320 });
    await drain(scheduler);

    expect(events.at(-1)?.source).toBe("user");
    grid.destroy();
  });

  it("scrollToRow scrolls a cached-but-off-projection row to mount, sourced 'api'", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler,
      prefetchRows: 0,
      initialViewport: { containerHeight: 320, rowHeight: 32 },
    });
    await drain(scheduler);
    // Load a far window so row "45" is cached but not in the top projection.
    grid.setViewport({ scrollTop: 45 * 32 });
    await drain(scheduler);
    // Scroll back to the top so "45" is cached (rowById) but OUTSIDE the visible projection.
    grid.setViewport({ scrollTop: 0 });
    await drain(scheduler);
    expect(grid.getRow("45")).toBeDefined(); // cached
    expect(grid.getSnapshot().rowIdByIndex).not.toContain("45"); // but off the visible projection

    const events: GridScrollEvent[] = [];
    grid.events.scroll.subscribe((event) => events.push(event));

    const result = grid.scrollToRow("45");
    await drain(scheduler);

    expect(result.ok).toBe(true);
    expect(grid.getSnapshot().viewport.scrollTop).toBeGreaterThan(0);
    expect(grid.getSnapshot().pendingScrollRequest?.rowId).toBe("45");
    expect(events.at(-1)?.source).toBe("api");
    grid.destroy();
  });

  it("scrollToRow maps a flat+detail off-projection row through the projected (detail-inclusive) index", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler,
      prefetchRows: 0,
      maxRowsPerRequest: 100, // single contiguous window so the off-projection target stays cached
      detailRows: true,
      initialViewport: { containerHeight: 320, rowHeight: 32 },
    });
    await drain(scheduler);

    // Expand many detail rows above the target so inserted detail rows shift its projected index
    // by +14 vs the leaf-only cache coordinates — more than a window's worth. A leaf-coordinate
    // scrollTop then lands the target entirely OUTSIDE the projected window (the bug); the
    // projected (detail-inclusive) index lands it inside.
    const detailIds = Array.from({ length: 14 }, (_, i) => String(i));
    grid.setDetailExpansion(detailIds);
    await drain(scheduler);
    expect(grid.getSnapshot().rowIdByIndex).toContain("detail:0");

    // Row "20" is cached (contiguous window) but below the top projection.
    expect(grid.getRow("20")).toBeDefined();
    expect(grid.getSnapshot().rowIdByIndex).not.toContain("20");

    const result = grid.scrollToRow("20");
    await drain(scheduler);

    expect(result.ok).toBe(true);
    // The target must land inside the projected window — i.e. it actually mounted. With the
    // leaf-coordinate bug the scrollTop is short by N (the inserted detail rows) and "20" never
    // appears in the projection.
    expect(grid.getSnapshot().rowIdByIndex).toContain("20");
    grid.destroy();
  });

  it("scrollToRow rejects a truly-unknown rowId not in any cached window", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler,
      initialViewport: { containerHeight: 320, rowHeight: 32 },
    });
    await drain(scheduler);
    const result = grid.scrollToRow("does-not-exist");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("validation");
    grid.destroy();
  });

  it("scrollToRow on an in-projection row keeps scrollTop and sets the pending request", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler,
      initialViewport: { containerHeight: 320, rowHeight: 32 },
    });
    await drain(scheduler);
    const firstId = grid.getSnapshot().rowIdByIndex[0];
    if (firstId === undefined) throw new Error("no rows");
    const result = grid.scrollToRow(firstId);
    expect(result.ok).toBe(true);
    expect(grid.getSnapshot().viewport.scrollTop).toBe(0);
    expect(grid.getSnapshot().pendingScrollRequest?.rowId).toBe(firstId);
    grid.destroy();
  });
});
