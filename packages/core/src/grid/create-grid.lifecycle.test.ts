import { Sel } from "../selection/sel";
import { EMPTY_SELECTION_STATE } from "../selection/sel";
import { describe, expect, it } from "vitest";
import { Operator } from "../filtering/operators";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import type { Range } from "../adapter/query";
import { createManualScheduler } from "../testing/manual-scheduler";
import { createSelectingGrid as createGrid } from "../testing/selecting-grid";
import { GridConfigError } from "./create-grid";
import { internalOf } from "./internal-grid-api";

interface Row {
  id: string;
  amount: number;
}

const rows: Row[] = Array.from({ length: 200 }, (_, i) => ({ id: String(i), amount: i }));

const baseAdapter = () =>
  new InMemoryAdapter<Row>({
    rows,
    columns: [{ id: "amount", field: "amount", type: "number" }],
    getRowId: (r) => r.id,
  });

describe("createGrid (construction + eager fetch)", () => {
  it("eagerly issues the initial fetch and reaches success", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({ adapter: baseAdapter(), getRowId: (r) => r.id, scheduler });
    expect(grid.getSnapshot().queryState.kind).toBe("loading");
    // Initial fetch scheduled on a frame.
    scheduler.tick();
    // Allow the adapter promise to resolve (it settles through the RequestScheduler, P3).
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(grid.getSnapshot().queryState.kind).toBe("success");
    expect(grid.getSnapshot().rows.length).toBeGreaterThan(0);
    grid.destroy();
  });

  it("uses options.initialRange for the first request when provided", async () => {
    const scheduler = createManualScheduler();
    const adapter = baseAdapter();
    const calls: Range[] = [];
    const originalGetRows = adapter.getRows.bind(adapter);
    adapter.getRows = (q, ctx) => {
      calls.push(q.range);
      return originalGetRows(q, ctx);
    };
    const grid = createGrid({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      // Block-aligned (P3): a range of whole blocks (2 x 50) is requested as given.
      initialRange: { kind: "offset", offset: 0, limit: 100 },
    });
    scheduler.tick();
    await Promise.resolve();
    await Promise.resolve();
    expect(calls[0]).toEqual({ kind: "offset", offset: 0, limit: 100 });
    grid.destroy();
  });

  it("stays idle when enabled: false and transitions on start()", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({
      adapter: baseAdapter(),
      getRowId: (r) => r.id,
      scheduler,
      enabled: false,
    });
    expect(grid.getSnapshot().queryState.kind).toBe("idle");
    grid.start();
    expect(grid.getSnapshot().queryState.kind).toBe("loading");
    grid.destroy();
  });

  it("throws GridConfigError on normalization failure", () => {
    const adapter = baseAdapter();
    expect(() =>
      createGrid({
        adapter,
        getRowId: (r) => r.id,
        columns: [{ id: "amount", type: "currency" } as unknown as never],
      }),
    ).toThrow(GridConfigError);
  });

  it("accepts valid non-empty groupBy in initialState", () => {
    const grid = createGrid({
      adapter: baseAdapter(),
      getRowId: (r) => r.id,
      enabled: false,
      initialState: {
        version: 3,
        columns: { order: [], widths: {}, hidden: [], pinned: {} },
        sort: undefined,
        groupBy: [{ field: "amount" }],
        expandedGroups: [],
        expandedDetail: [],
        selection: EMPTY_SELECTION_STATE,
      },
    });

    expect(grid.getState().groupBy).toEqual([{ field: "amount" }]);
    grid.destroy();
  });

  // design §5 Phase 12 edge c: an all-matching restore is accepted only with
  // selectAllAcrossPages. A state/URL restore is resilient — on a missing capability it
  // auto-clears the selection rather than throwing (only setSelection hard-rejects).
  it("auto-clears all-matching initial selection when unsupported", () => {
    const adapter = baseAdapter();
    adapter.capabilities.selectAllAcrossPages = false;
    const grid = createGrid({
      adapter,
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
      initialState: {
        version: 3,
        columns: { order: ["amount"], widths: {}, hidden: [], pinned: {} },
        sort: undefined,
        expandedGroups: [],
        expandedDetail: [],
        selection: Sel.serialize(Sel.selectAll(Sel.empty({}, []))),
      },
    });
    expect(grid.getSnapshot().selection.base).toBe("none");
    grid.destroy();
  });

  it("does not schedule fetch or subscribe when enabled: false", () => {
    const scheduler = createManualScheduler();
    let subscribeCallCount = 0;
    const adapter = baseAdapter();
    const originalSubscribe = adapter.subscribe?.bind(adapter);
    if (originalSubscribe) {
      adapter.subscribe = (observer) => {
        subscribeCallCount += 1;
        return originalSubscribe(observer);
      };
    }
    createGrid({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      enabled: false,
    });
    expect(subscribeCallCount).toBe(0);
    expect(scheduler.pendingFrameCount()).toBe(0);
    expect(scheduler.pendingTimerCount()).toBe(0);
  });

  it("destroy() is idempotent and cancels pending scheduler tasks", () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({ adapter: baseAdapter(), getRowId: (r) => r.id, scheduler });
    grid.setFilter(
      { kind: "predicate", predicate: { field: "amount", op: "gt", value: 10 } },
      { debounce: true },
    );
    expect(scheduler.pendingTimerCount()).toBeGreaterThan(0);
    grid.destroy();
    grid.destroy();
    expect(scheduler.pendingTimerCount()).toBe(0);
    expect(scheduler.pendingFrameCount()).toBe(0);
  });

  it("public mutators return lifecycle error after destroy", () => {
    const grid = createGrid({ adapter: baseAdapter(), getRowId: (r) => r.id });
    grid.destroy();
    const r = grid.setFilter(undefined);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe("lifecycle");
  });

  it("does not emit context-menu or warning events after destroy", () => {
    const grid = createGrid({ adapter: baseAdapter(), getRowId: (r) => r.id });
    const contextMenuEvents: unknown[] = [];
    const warnings: unknown[] = [];
    grid.events.cellContextMenu.subscribe((e) => contextMenuEvents.push(e));
    grid.events.warning.subscribe((e) => warnings.push(e));
    grid.destroy();

    const handled = internalOf(grid)._notifyContextMenu({
      target: "cell",
      rowId: "0",
      columnId: "amount",
      anchor: { x: 0, y: 0, width: 0, height: 0 },
    });
    internalOf(grid)._emitWarning({
      kind: "action-failed",
      actionId: "x",
      scope: "row",
      reason: "rejected",
      message: "x",
    });

    expect(handled).toBe(false);
    expect(contextMenuEvents).toEqual([]);
    expect(warnings).toEqual([]);
  });
});

describe("createGrid all-matching initialState ingress (T0.3)", () => {
  it("auto-clears an all-matching initialState whose scope.filter != active filter", () => {
    const grid = createGrid({
      adapter: baseAdapter(),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
      initialState: {
        version: 3,
        columns: { order: ["amount"], widths: {}, hidden: [], pinned: {} },
        sort: undefined,
        expandedGroups: [],
        expandedDetail: [],
        // active filter is undefined, but the scope carries a filter -> mismatch.
        selection: Sel.serialize(
          Sel.selectAll(
            Sel.empty(
              {
                filter: {
                  kind: "predicate",
                  predicate: { field: "amount", op: Operator.Gt, value: 5 },
                },
              },
              [],
            ),
          ),
        ),
      },
    });
    expect(grid.getSnapshot().selection.base).toBe("none");
    grid.destroy();
  });

  it("keeps an all-matching initialState whose scope.filter == active filter", () => {
    const filter = {
      kind: "predicate" as const,
      predicate: { field: "amount" as const, op: Operator.Gt, value: 5 },
    };
    const grid = createGrid({
      adapter: Object.assign(baseAdapter(), { sourceId: "books" }),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
      initialState: {
        version: 3,
        columns: { order: ["amount"], widths: {}, hidden: [], pinned: {} },
        filter,
        sort: undefined,
        expandedGroups: [],
        expandedDetail: [],
        selection: {
          version: 1,
          source: "books",
          base: "all",
          scope: { filter } as never,
          groupBy: [],
          rules: [],
          include: [],
          exclude: [],
        },
      },
    });
    expect(grid.getSnapshot().selection.base).toBe("all");
    grid.destroy();
  });

  // design §5 Phase 12 edge c: even when scope.filter == active filter, an all-matching restore
  // is accepted ONLY with selectAllAcrossPages; a missing capability auto-clears the selection.
  it("auto-clears an all-matching initialState (filter matches) when selectAllAcrossPages is off", () => {
    const filter = {
      kind: "predicate" as const,
      predicate: { field: "amount" as const, op: Operator.Gt, value: 5 },
    };
    const adapter = Object.assign(baseAdapter(), { sourceId: "books" });
    adapter.capabilities.selectAllAcrossPages = false;
    const grid = createGrid({
      adapter,
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
      initialState: {
        version: 3,
        columns: { order: ["amount"], widths: {}, hidden: [], pinned: {} },
        filter,
        sort: undefined,
        expandedGroups: [],
        expandedDetail: [],
        selection: {
          version: 1,
          source: "books",
          base: "all",
          scope: { filter } as never,
          groupBy: [],
          rules: [],
          include: [],
          exclude: [],
        },
      },
    });
    expect(grid.getSnapshot().selection.base).toBe("none");
    grid.destroy();
  });
});
