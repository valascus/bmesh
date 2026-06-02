import { describe, expect, it, vi } from "vitest";
import { Operator } from "../filtering/operators";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import type { PatchObserver } from "../live/patch";
import { createManualScheduler } from "../testing/manual-scheduler";
import { createGrid } from "./create-grid";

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
    grid.setSelection({ kind: "explicit", rowIds: new Set(["0", "1"]) });
    const events: { source: string }[] = [];
    grid.events.selectionChange.subscribe((e) => events.push({ source: e.source }));

    adapter.setData(initial.filter((r) => r.id !== "0"));
    await drain(scheduler);

    const sel = grid.getSnapshot().selection;
    expect(sel.kind).toBe("explicit");
    if (sel.kind === "explicit") expect([...sel.rowIds]).toEqual(["1"]);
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
    grid.setSelection({
      kind: "all-matching",
      scope: {},
      excludedRowIds: new Set(["0"]),
    });

    adapter.setData(initial.filter((r) => r.id !== "0"));
    await drain(scheduler);

    const sel = grid.getSnapshot().selection;
    expect(sel.kind).toBe("all-matching");
    if (sel.kind === "all-matching") expect([...sel.excludedRowIds]).toEqual([]);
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
      events.push({ source: e.source, kind: e.selection.kind }),
    );

    const result = grid.selectAllMatching();

    expect(result.ok).toBe(true);
    expect(grid.getSnapshot().selection.kind).toBe("all-matching");
    expect(events).toEqual([{ source: "api", kind: "all-matching" }]);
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
      events.push({ source: e.source, kind: e.selection.kind }),
    );

    grid.setFilter({
      kind: "predicate",
      predicate: { field: "amount", op: Operator.Gt, value: 5 },
    });
    await drain(scheduler);

    const sel = grid.getSnapshot().selection;
    expect(sel.kind).toBe("explicit");
    expect(events.some((e) => e.source === "view-change" && e.kind === "explicit")).toBe(true);
    grid.destroy();
  });

  it("keeps an explicit selection across a filter change", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    const grid = createGrid({ adapter, getRowId: (r) => r.id, scheduler });
    await drain(scheduler);
    grid.setSelection({ kind: "explicit", rowIds: new Set(["0"]) });
    grid.setFilter({
      kind: "predicate",
      predicate: { field: "amount", op: Operator.Gt, value: 5 },
    });
    await drain(scheduler);
    const sel = grid.getSnapshot().selection;
    expect(sel.kind).toBe("explicit");
    if (sel.kind === "explicit") expect([...sel.rowIds]).toEqual(["0"]);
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
      events.push({ source: e.source, kind: e.selection.kind }),
    );

    grid.setSort([{ field: "amount", direction: "desc" }]);
    await drain(scheduler);

    expect(grid.getSnapshot().selection.kind).toBe("all-matching");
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
      events.push({ source: e.source, kind: e.selection.kind }),
    );

    grid.setGroupBy([{ field: "status" }]);
    await drain(scheduler);

    expect(grid.getSnapshot().selection.kind).toBe("all-matching");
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
      events.push({ source: e.source, kind: e.selection.kind }),
    );

    grid.setAggregations([{ field: "amount", function: "sum", as: "amountSum" }]);
    await drain(scheduler);

    expect(grid.getSnapshot().selection.kind).toBe("all-matching");
    expect(events).toEqual([]);
    grid.destroy();
  });
});
