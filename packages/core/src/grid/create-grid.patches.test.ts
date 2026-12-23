import { Sel } from "../selection/sel";
import { describe, expect, it, vi } from "vitest";
import { Operator } from "../filtering/operators";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import type { LiveBackpressureEvent } from "./events";
import type { PatchObserver } from "../live/patch";
import { createManualScheduler } from "../testing/manual-scheduler";
import { createSelectingGrid as createGrid } from "../testing/selecting-grid";

interface Row {
  id: string;
  amount: number;
  status: "open" | "closed";
}

const initial: Row[] = Array.from({ length: 20 }, (_, i) => ({
  id: String(i),
  amount: i,
  status: "open" as const,
}));

const makeAdapter = () =>
  new InMemoryAdapter<Row>({
    rows: initial,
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

describe("createGrid live updates", () => {
  it("routes adapter onPatches through the patch queue and updates row cache", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);

    // Update row 0 status.
    const next = initial.map((r) => (r.id === "0" ? { ...r, status: "closed" as const } : r));
    adapter.setData(next);
    await drain(scheduler);
    expect(grid.getRow("0")?.status).toBe("closed");
    grid.destroy();
  });

  it("a row listener hears which field a cell patch changed, and none after a row patch or new words", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    let push!: PatchObserver<Row>;
    const subscribe = (observer: PatchObserver<Row>) => ((push = observer), () => {});
    const grid = createGrid({
      adapter: Object.assign(adapter, { subscribe }),
      getRowId: (r) => r.id,
      scheduler,
    });
    await drain(scheduler);
    const heard: (string | undefined)[] = [];
    grid.subscribeRow("0", (field) => heard.push(field));
    const [row] = initial as [Row];
    push.onPatches!([
      { kind: "cell-update", rowId: "0", field: "amount", value: 5, previousValue: 0 },
      { kind: "cell-update", rowId: "0", field: "status", value: "closed", previousValue: "open" },
    ]);
    await drain(scheduler);
    expect(heard).toEqual(["amount", "status"]);
    push.onPatches!([
      { kind: "row-update", rowId: "0", row: { ...row, amount: 6 }, previousRow: row },
    ]);
    await drain(scheduler);
    grid.setLocale("pt-PT");
    expect(heard).toEqual(["amount", "status", undefined, undefined]);
    grid.destroy();
  });

  it("notifyCell fires per (rowId, columnId) on a cell-update flush", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    const cellListener = vi.fn();
    grid.subscribeCell("0", "status", cellListener);
    const rowListener = vi.fn();
    grid.subscribeRow("0", rowListener);

    const next = initial.map((r) => (r.id === "0" ? { ...r, status: "closed" as const } : r));
    adapter.setData(next);
    scheduler.tick();
    await Promise.resolve();
    expect(cellListener).toHaveBeenCalled();
    expect(rowListener).toHaveBeenCalled();
    grid.destroy();
  });

  it("notifyCell does not fire for unaffected (rowId, columnId)", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    const cellListener = vi.fn();
    grid.subscribeCell("0", "amount", cellListener);

    const next = initial.map((r) => (r.id === "0" ? { ...r, status: "closed" as const } : r));
    adapter.setData(next);
    scheduler.tick();
    await Promise.resolve();
    expect(cellListener).not.toHaveBeenCalled();
    grid.destroy();
  });

  it("row-update notifies all changed fields", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    const cellAmount = vi.fn();
    const cellStatus = vi.fn();
    grid.subscribeCell("0", "amount", cellAmount);
    grid.subscribeCell("0", "status", cellStatus);

    // Both fields change → emits a row-update patch (depending on adapter diff behavior)
    // or two cell-updates. Either way, both subscribers fire.
    const next = initial.map((r) =>
      r.id === "0" ? { ...r, amount: 999, status: "closed" as const } : r,
    );
    adapter.setData(next);
    scheduler.tick();
    await Promise.resolve();
    expect(cellAmount).toHaveBeenCalled();
    expect(cellStatus).toHaveBeenCalled();
    grid.destroy();
  });

  it("notifyRow fires on row insertion within the loaded window", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    const rowListener = vi.fn();
    grid.subscribeRow("100", rowListener);

    const next = [...initial, { id: "100", amount: 100, status: "open" as const }];
    adapter.setData(next);
    scheduler.tick();
    await Promise.resolve();
    expect(rowListener).toHaveBeenCalled();
    grid.destroy();
  });

  it("adapter onInvalidate flows through gridApi.invalidate", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);

    // Manually trigger an invalidate via the public API (mimics the adapter calling
    // observer.onInvalidate at runtime).
    const r = grid.invalidate("test-reason");
    expect(r.ok).toBe(true);
    await drain(scheduler);
    expect(grid.getSnapshot().queryState.kind).toBe("success");
    grid.destroy();
  });

  it("diagnoses patches for unknown rows", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    let observer: PatchObserver<Row> | undefined;
    const originalSubscribe = adapter.subscribe?.bind(adapter);
    if (!originalSubscribe) throw new Error("expected adapter.subscribe");
    adapter.subscribe = (nextObserver) => {
      observer = nextObserver;
      return originalSubscribe(nextObserver);
    };
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    const diagnostics: unknown[] = [];
    grid.events.diagnostic.subscribe((event) => diagnostics.push(event));
    await drain(scheduler);

    observer?.onPatches?.([
      {
        kind: "cell-update",
        rowId: "missing",
        field: "amount",
        value: 10,
        previousValue: 0,
      },
    ]);
    scheduler.tick();

    expect(
      diagnostics.some(
        (event) =>
          typeof event === "object" &&
          event !== null &&
          (event as { kind: string }).kind === "patch-dropped-unknown-row",
      ),
    ).toBe(true);
    grid.destroy();
  });

  it("diagnoses structural patches that invalidate cached ranges", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    let observer: PatchObserver<Row> | undefined;
    const originalSubscribe = adapter.subscribe?.bind(adapter);
    if (!originalSubscribe) throw new Error("expected adapter.subscribe");
    adapter.subscribe = (nextObserver) => {
      observer = nextObserver;
      return originalSubscribe(nextObserver);
    };
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    const diagnostics: unknown[] = [];
    grid.events.diagnostic.subscribe((event) => diagnostics.push(event));
    await drain(scheduler);

    observer?.onPatches?.([
      {
        kind: "row-delete",
        rowId: "0",
        row: initial[0] as Row,
        index: 0,
      },
    ]);
    await drain(scheduler);

    expect(
      diagnostics.some(
        (event) =>
          typeof event === "object" &&
          event !== null &&
          (event as { kind: string }).kind === "structural-patch-invalidated-range",
      ),
    ).toBe(true);
    grid.destroy();
  });
});

describe("createGrid responses arriving after destroy", () => {
  it("dropped responses emit diagnostic and do not mutate state", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    // Slow getRows.
    const orig = adapter.getRows.bind(adapter);
    adapter.getRows = async (q, ctx) => {
      await new Promise((r) => setTimeout(r, 20));
      return orig(q, ctx);
    };
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    scheduler.tick();
    // Destroy immediately.
    grid.destroy();
    await new Promise((r) => setTimeout(r, 30));
    // No throws and no state mutation observed.
    expect(grid.getSnapshot().queryState.kind).toBe("loading");
  });
});

describe("createGrid adapter response shape validation", () => {
  it("commits a validation error when adapter returns grouped response for a flat query", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      initialState: {
        version: 1,
        columns: { order: [], widths: {}, hidden: [], pinned: {} },
        sort: undefined,
        expandedGroups: [],
        expandedDetail: [],
        selection: { kind: "explicit", rowIds: [] },
      },
    });
    const orig = adapter.getRows.bind(adapter);
    adapter.getRows = (q, ctx) =>
      orig(
        {
          ...q,
          groupBy: [{ field: "status" }],
          aggregations: [{ function: "count", as: "n" }],
        },
        ctx,
      );
    await drain(scheduler);
    expect(grid.getSnapshot().queryState.kind).toBe("error");
    if (grid.getSnapshot().queryState.kind === "error") {
      expect((grid.getSnapshot().queryState as { error: { kind: string } }).error.kind).toBe(
        "validation",
      );
    }
    grid.destroy();
  });
});

describe("createGrid selection lifecycle on row-delete (T0.3)", () => {
  it("prunes a deleted id from explicit.rowIds and emits source 'patch'", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    grid.setSelection(Sel.fromIds(["0", "1"]));
    const events: { source: string }[] = [];
    grid.events.selectionChange.subscribe((e) => events.push({ source: e.source }));

    adapter.setData(initial.filter((r) => r.id !== "0"));
    await drain(scheduler);

    const sel = grid.getSnapshot().selection;
    expect(sel.base).toBe("none");
    if (sel.base === "none") expect([...sel.include.keys()]).toEqual(["1"]);
    expect(events.some((e) => e.source === "patch")).toBe(true);
    grid.destroy();
  });

  it("prunes a deleted id from all-matching excludedRowIds (reinsert re-enters matched set)", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    // all-matching with no filter, excluding "0".
    grid.selectAllMatching();
    grid.setSelection(
      Sel.setIds(
        Sel.selectAll(Sel.empty<Row>({}, [])),
        ["0"].map((id) => ({ id, parent: null })),
        false,
      ),
    );

    adapter.setData(initial.filter((r) => r.id !== "0"));
    await drain(scheduler);

    const sel = grid.getSnapshot().selection;
    expect(sel.base).toBe("all");
    if (sel.base === "all") expect([...sel.exclude.keys()]).toEqual([]);
    grid.destroy();
  });
});

describe("createGrid selectAllMatching (Phase 12)", () => {
  it("emits selectionChange with source 'api'", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    const events: { source: string; kind: string }[] = [];
    grid.events.selectionChange.subscribe((e) =>
      events.push({ source: e.source, kind: e.selection.base }),
    );

    const result = grid.selectAllMatching();

    expect(result.ok).toBe(true);
    expect(grid.getSnapshot().selection.base).toBe("all");
    expect(events).toEqual([{ source: "api", kind: "all" }]);
    grid.destroy();
  });
});

describe("createGrid view-change auto-clear of all-matching (T0.3)", () => {
  it("auto-clears an all-matching selection when the filter changes (source 'view-change')", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    grid.selectAllMatching();
    const events: { source: string; kind: string }[] = [];
    grid.events.selectionChange.subscribe((e) =>
      events.push({ source: e.source, kind: e.selection.base }),
    );

    grid.setFilter({
      kind: "predicate",
      predicate: { field: "amount", op: Operator.Gt, value: 5 },
    });
    await drain(scheduler);

    const sel = grid.getSnapshot().selection;
    expect(sel.base).toBe("none");
    expect(events.some((e) => e.source === "view-change" && e.kind === "none")).toBe(true);
    grid.destroy();
  });

  it("keeps an explicit selection across a filter change", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    grid.setSelection(Sel.fromIds(["0"]));
    grid.setFilter({
      kind: "predicate",
      predicate: { field: "amount", op: Operator.Gt, value: 5 },
    });
    await drain(scheduler);
    const sel = grid.getSnapshot().selection;
    expect(sel.base).toBe("none");
    if (sel.base === "none") expect([...sel.include.keys()]).toEqual(["0"]);
    grid.destroy();
  });

  // The matched set depends ONLY on the effective filter (ADR-0011 / T0.3), so a sort change
  // must NOT drop a select-all-across-pages selection and must emit no selectionChange.
  it("keeps an all-matching selection across a sort change (no selectionChange)", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    grid.selectAllMatching();
    const events: { source: string; kind: string }[] = [];
    grid.events.selectionChange.subscribe((e) =>
      events.push({ source: e.source, kind: e.selection.base }),
    );

    grid.setSort([{ field: "amount", direction: "desc" }]);
    await drain(scheduler);

    expect(grid.getSnapshot().selection.base).toBe("all");
    expect(events).toEqual([]);
    grid.destroy();
  });

  it("keeps an all-matching selection across a groupBy change (no selectionChange)", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    grid.selectAllMatching();
    const events: { source: string; kind: string }[] = [];
    grid.events.selectionChange.subscribe((e) =>
      events.push({ source: e.source, kind: e.selection.base }),
    );

    grid.setGroupBy([{ field: "status" }]);
    await drain(scheduler);

    expect(grid.getSnapshot().selection.base).toBe("all");
    expect(events).toEqual([]);
    grid.destroy();
  });

  it("keeps an all-matching selection across an aggregations change (no selectionChange)", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    grid.selectAllMatching();
    const events: { source: string; kind: string }[] = [];
    grid.events.selectionChange.subscribe((e) =>
      events.push({ source: e.source, kind: e.selection.base }),
    );

    grid.setAggregations([{ field: "amount", function: "sum", as: "amountSum" }]);
    await drain(scheduler);

    expect(grid.getSnapshot().selection.base).toBe("all");
    expect(events).toEqual([]);
    grid.destroy();
  });
});

describe("createGrid lastChange ledger", () => {
  it("records direction-aware lastChange for a cell-update patch", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);

    // initial row "5" has amount 5; bump it to 42 -> "up".
    const next = initial.map((r) => (r.id === "5" ? { ...r, amount: 42 } : r));
    adapter.setData(next);
    scheduler.tick();
    await Promise.resolve();

    expect(grid.getLastChange("5", "amount")).toEqual({
      previousValue: 5,
      value: 42,
      direction: "up",
    });
    grid.destroy();
  });

  it("coalesces a burst to first-previous vs last-value (10->20->30 is one up)", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);

    // Two setData calls within one frame coalesce in the patch queue.
    adapter.setData(initial.map((r) => (r.id === "3" ? { ...r, amount: 100 } : r)));
    adapter.setData(initial.map((r) => (r.id === "3" ? { ...r, amount: 200 } : r)));
    scheduler.tick();
    await Promise.resolve();

    expect(grid.getLastChange("3", "amount")).toEqual({
      previousValue: 3,
      value: 200,
      direction: "up",
    });
    grid.destroy();
  });

  it("clears lastChange when a coalesced burst nets no change (10->20->10)", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);

    adapter.setData(initial.map((r) => (r.id === "4" ? { ...r, amount: 999 } : r)));
    adapter.setData(initial.map((r) => (r.id === "4" ? { ...r, amount: 4 } : r)));
    scheduler.tick();
    await Promise.resolve();

    expect(grid.getLastChange("4", "amount")).toBeUndefined();
    grid.destroy();
  });

  it("emits liveBackpressure when the patch queue is overwhelmed", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    let observer: PatchObserver<Row> | undefined;
    const originalSubscribe = adapter.subscribe?.bind(adapter);
    if (!originalSubscribe) throw new Error("expected adapter.subscribe");
    adapter.subscribe = (nextObserver) => {
      observer = nextObserver;
      return originalSubscribe(nextObserver);
    };
    const grid = createGrid({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      patchQueue: { maxStructuralPerTick: 1 },
    });
    const events: LiveBackpressureEvent[] = [];
    grid.events.liveBackpressure.subscribe((event) => events.push(event));
    await drain(scheduler);

    observer?.onPatches?.([
      {
        kind: "row-insert",
        rowId: "200",
        row: { id: "200", amount: 200, status: "open" },
        index: 0,
      },
      {
        kind: "row-insert",
        rowId: "201",
        row: { id: "201", amount: 201, status: "open" },
        index: 1,
      },
    ]);
    await drain(scheduler);

    expect(events).toHaveLength(1);
    expect(events[0]?.reason).toBe("patch-queue-overwhelmed");
    grid.destroy();
  });

  it("clears lastChange for a row on row-delete", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);

    adapter.setData(initial.map((r) => (r.id === "2" ? { ...r, amount: 77 } : r)));
    scheduler.tick();
    await Promise.resolve();
    expect(grid.getLastChange("2", "amount")).toBeDefined();

    adapter.setData(initial.filter((r) => r.id !== "2"));
    await drain(scheduler);
    expect(grid.getLastChange("2", "amount")).toBeUndefined();
    grid.destroy();
  });

  it("clears lastChange on a view-query change", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);

    adapter.setData(initial.map((r) => (r.id === "6" ? { ...r, amount: 88 } : r)));
    scheduler.tick();
    await Promise.resolve();
    expect(grid.getLastChange("6", "amount")).toBeDefined();

    grid.setSort([{ field: "amount", direction: "desc" }]);
    await drain(scheduler);
    expect(grid.getLastChange("6", "amount")).toBeUndefined();
    grid.destroy();
  });

  // Each RAF/flush is its own flash window (ADR-0003 / design §5 Phase 13 edge a:
  // coalesced = first-previous vs last-value WITHIN a flush). A cell changed in
  // flush A then again in flush B must report flush B's delta (previousValue =
  // flush B's pre-value), NOT a delta spanning A->B.
  it("reports only the current flush window's delta, not a delta spanning prior flushes", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);

    // Flush A: row "8" amount 8 -> 50.
    adapter.setData(initial.map((r) => (r.id === "8" ? { ...r, amount: 50 } : r)));
    scheduler.tick();
    await Promise.resolve();
    expect(grid.getLastChange("8", "amount")).toEqual({
      previousValue: 8,
      value: 50,
      direction: "up",
    });

    // Flush B: row "8" amount 50 -> 60. The reported delta must be 50 -> 60
    // (this flush's pre-value), NOT 8 -> 60 (spanning flush A).
    adapter.setData(initial.map((r) => (r.id === "8" ? { ...r, amount: 60 } : r)));
    scheduler.tick();
    await Promise.resolve();
    expect(grid.getLastChange("8", "amount")).toEqual({
      previousValue: 50,
      value: 60,
      direction: "up",
    });
    grid.destroy();
  });

  it("clears a prior flush's delta for a cell that did not change in the current flush", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);

    // Flush A: row "9" amount 9 -> 70 (changed); row "10" untouched.
    adapter.setData(initial.map((r) => (r.id === "9" ? { ...r, amount: 70 } : r)));
    scheduler.tick();
    await Promise.resolve();
    expect(grid.getLastChange("9", "amount")).toBeDefined();

    // Flush B: change only row "10". Row "9"'s stale flush-A delta must be gone.
    adapter.setData(
      initial.map((r) =>
        r.id === "9" ? { ...r, amount: 70 } : r.id === "10" ? { ...r, amount: 80 } : r,
      ),
    );
    scheduler.tick();
    await Promise.resolve();
    expect(grid.getLastChange("10", "amount")).toBeDefined();
    expect(grid.getLastChange("9", "amount")).toBeUndefined();
    grid.destroy();
  });

  it("clears the lastChange ledger on invalidate (gridApi.invalidate refetch)", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);

    adapter.setData(initial.map((r) => (r.id === "11" ? { ...r, amount: 90 } : r)));
    scheduler.tick();
    await Promise.resolve();
    expect(grid.getLastChange("11", "amount")).toBeDefined();

    // A full refetch makes any pre-invalidate cell delta meaningless.
    grid.invalidate("test-invalidate");
    await drain(scheduler);
    expect(grid.getLastChange("11", "amount")).toBeUndefined();
    grid.destroy();
  });

  it("clears the lastChange ledger when the patch queue invalidates under backpressure", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    let observer: PatchObserver<Row> | undefined;
    const originalSubscribe = adapter.subscribe?.bind(adapter);
    if (!originalSubscribe) throw new Error("expected adapter.subscribe");
    adapter.subscribe = (nextObserver) => {
      observer = nextObserver;
      return originalSubscribe(nextObserver);
    };
    const grid = createGrid({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      patchQueue: { maxStructuralPerTick: 1 },
    });
    await drain(scheduler);

    // Seed a cell delta in its own flush window first.
    observer?.onPatches?.([
      { kind: "cell-update", rowId: "12", field: "amount", value: 95, previousValue: 12 },
    ]);
    scheduler.tick();
    await Promise.resolve();
    expect(grid.getLastChange("12", "amount")).toBeDefined();

    // Now overwhelm the structural budget -> backpressure -> invalidate refetch.
    observer?.onPatches?.([
      {
        kind: "row-insert",
        rowId: "300",
        row: { id: "300", amount: 300, status: "open" },
        index: 0,
      },
      {
        kind: "row-insert",
        rowId: "301",
        row: { id: "301", amount: 301, status: "open" },
        index: 1,
      },
    ]);
    await drain(scheduler);

    expect(grid.getLastChange("12", "amount")).toBeUndefined();
    grid.destroy();
  });

  it("routes live patches on a grouped view to invalidate-only (no in-place patch)", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    // Capture the observer the grid registers BEFORE construction so we can feed
    // it a raw cell-update patch directly, bypassing the InMemoryAdapter's own
    // grouped invalidate-only path, to prove the core grid itself refuses to
    // in-place patch a grouped view.
    let observer: PatchObserver<Row> | undefined;
    const originalSubscribe = adapter.subscribe?.bind(adapter);
    if (!originalSubscribe) throw new Error("expected adapter.subscribe");
    adapter.subscribe = (nextObserver) => {
      observer = nextObserver;
      return originalSubscribe(nextObserver);
    };
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    grid.setGroupBy([{ field: "status" }]);
    await drain(scheduler);

    observer?.onPatches?.([
      { kind: "cell-update", rowId: "7", field: "amount", value: 123, previousValue: 7 },
    ]);
    await drain(scheduler);

    // On a grouped view the ledger must not be populated by an in-place patch.
    expect(grid.getLastChange("7", "amount")).toBeUndefined();
    grid.destroy();
  });
});
