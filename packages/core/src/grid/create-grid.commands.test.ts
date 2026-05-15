import { describe, expect, it } from "vitest";
import { Operator } from "../filtering/operators";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { createManualScheduler } from "../testing/manual-scheduler";
import { createGrid } from "./create-grid";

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
    const r = grid.setColumnOverlays([
      { id: "amount", type: "currency" } as unknown as never,
    ]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe("validation");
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
      version: 1,
      columns: {
        order: ["name", "amount"],
        widths: { amount: 150 },
        hidden: [],
        pinned: {},
      },
      sort: [{ field: "amount", direction: "desc" }],
      expandedGroups: [],
      expandedDetail: [],
      selection: { kind: "explicit", rowIds: [] },
    });
    expect(r.ok).toBe(true);
    await drain(scheduler);
    expect(grid.getSnapshot().columnLayout.widths.amount).toBe(150);
    grid.destroy();
  });

  it("applyState rejects state.sort referencing a view-only column", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
      columns: [{ id: "row-actions", type: "actions", actions: [] }],
    });
    const r = grid.applyState({
      version: 1,
      columns: { order: [], widths: {}, hidden: [], pinned: {} },
      sort: [{ field: "row-actions" as never, direction: "asc" }],
      expandedGroups: [],
      expandedDetail: [],
      selection: { kind: "explicit", rowIds: [] },
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe("validation");
    grid.destroy();
  });

  it("applyState rejects non-empty groupBy", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });
    const r = grid.applyState({
      version: 1,
      columns: { order: [], widths: {}, hidden: [], pinned: {} },
      sort: undefined,
      groupBy: [{ field: "amount" }],
      expandedGroups: [],
      expandedDetail: [],
      selection: { kind: "explicit", rowIds: [] },
    });
    expect(r.ok).toBe(false);
    grid.destroy();
  });

  it("getState round-trips selection as array-backed and view query", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });
    grid.setSelection({ kind: "explicit", rowIds: new Set(["1", "2"]) });
    const state = grid.getState();
    expect(state.selection.kind).toBe("explicit");
    if (state.selection.kind === "explicit") {
      expect(Array.isArray(state.selection.rowIds)).toBe(true);
    }
    grid.destroy();
  });
});

describe("createGrid imperative commands", () => {
  it("focusRow writes pendingFocusRequest with first visible field", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({ adapter: makeAdapter(), getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    const firstId = grid.getSnapshot().rowIdByIndex[0];
    expect(firstId).toBeDefined();
    if (firstId === undefined) throw new Error("no rows");
    const r = grid.focusRow(firstId);
    expect(r.ok).toBe(true);
    const req = grid.getSnapshot().pendingFocusRequest;
    expect(req?.rowId).toBe(firstId);
    expect(req?.field).toBe("amount");
    grid.destroy();
  });

  it("focusRow returns validation error when row is not loaded", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (r) => r.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });
    const r = grid.focusRow("999");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe("validation");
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
    grid._ackScrollRequest(req.id + 100);
    expect(grid.getSnapshot().pendingScrollRequest?.id).toBe(req.id);
    grid._ackScrollRequest(req.id);
    expect(grid.getSnapshot().pendingScrollRequest).toBeUndefined();
    grid.destroy();
  });

  it("_ackFocusRequest clears the pending focus request", async () => {
    const scheduler = createManualScheduler();
    const grid = createGrid({ adapter: makeAdapter(), getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    const firstId = grid.getSnapshot().rowIdByIndex[0];
    if (firstId === undefined) throw new Error("no rows");
    grid.focusRow(firstId);
    const req = grid.getSnapshot().pendingFocusRequest;
    if (!req) throw new Error("expected request");
    grid._ackFocusRequest(req.id);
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
    grid._notifyRowFocus("r1", "keyboard");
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
    const r = grid.refetch();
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
      sortDebounceMs: 0,
    });
    await drain(scheduler);
    const before = fetchCount;
    grid.setSort([{ field: "amount", direction: "desc" }]);
    await drain(scheduler);
    expect(fetchCount).toBeGreaterThan(before);
    grid.destroy();
  });
});
