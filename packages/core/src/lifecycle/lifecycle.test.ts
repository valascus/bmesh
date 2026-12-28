import { Sel } from "../selection/sel";
import { describe, expect, it } from "vitest";
import type { Adapter, GetRowsResult } from "../adapter/adapter";
import type { Query } from "../adapter/query";
import type { PatchObserver } from "../live/patch";
import { Operator } from "../filtering/operators";
import { createSelectingGrid as createGrid } from "../testing/selecting-grid";
import type { GridApi } from "../grid/grid-api";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { createManualScheduler } from "../testing/manual-scheduler";
import { createLifecycleMachine } from "./lifecycle";

interface Row {
  id: string;
  amount: number;
}

const rows: Row[] = Array.from({ length: 100 }, (_, i) => ({ id: String(i), amount: i }));
const getRowId = (row: Row): string => row.id;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

/** InMemory-backed adapter that counts requests, aborts and live (un)subscribes. */
const makeCountingAdapter = (opts: { hang?: boolean; columns?: "amount" | "other" } = {}) => {
  const inner = new InMemoryAdapter<Row>({
    rows,
    columns:
      opts.columns === "other"
        ? [{ id: "other", field: "id", type: "string" }]
        : [{ id: "amount", field: "amount", type: "number" }],
    getRowId,
  });
  const stats = { requests: 0, aborted: 0, subscribes: 0, unsubscribes: 0, observers: 0 };
  const queries: Query<Row>[] = [];
  const adapter: Adapter<Row> = {
    capabilities: inner.capabilities,
    columns: inner.columns,
    getRows(query, ctx) {
      stats.requests += 1;
      queries.push(query);
      ctx?.signal?.addEventListener("abort", () => {
        stats.aborted += 1;
      });
      if (opts.hang) return new Promise<GetRowsResult<Row>>(() => undefined);
      return inner.getRows(query, ctx);
    },
    subscribe(_observer: PatchObserver<Row>) {
      stats.subscribes += 1;
      stats.observers += 1;
      return () => {
        stats.unsubscribes += 1;
        stats.observers -= 1;
      };
    },
  };
  return { adapter, stats, queries };
};

const expectLifecycleError = (result: { ok: boolean; error?: { kind: string } }) => {
  expect(result.ok).toBe(false);
  expect(result.error?.kind).toBe("lifecycle");
};

describe("lifecycle machine", () => {
  it("walks created → running → stopped → running → destroyed; transitions are idempotent", () => {
    const m = createLifecycleMachine();
    expect(m.status).toBe("created");
    expect(m.stop()).toBe(false);
    expect(m.start()).toBe(true);
    expect(m.start()).toBe(false);
    expect(m.status).toBe("running");
    expect(m.stop()).toBe(true);
    expect(m.stop()).toBe(false);
    expect(m.status).toBe("stopped");
    expect(m.start()).toBe(true);
    expect(m.destroy()).toBe(true);
    expect(m.destroy()).toBe(false);
    expect(m.start()).toBe(false);
    expect(m.status).toBe("destroyed");
  });
});

describe("grid lifecycle (INV-2, INV-13)", () => {
  it("constructs side-effect free with enabled: false (no frames, timers, requests, subscriptions)", () => {
    const scheduler = createManualScheduler();
    const { adapter, stats } = makeCountingAdapter();
    const grid = createGrid({ adapter, getRowId, scheduler, enabled: false });
    expect(grid.status).toBe("created");
    expect(scheduler.pendingFrameCount()).toBe(0);
    expect(scheduler.pendingTimerCount()).toBe(0);
    expect(stats.requests).toBe(0);
    expect(stats.subscribes).toBe(0);
    grid.destroy();
  });

  it("created/stopped: setters work without fetching; adapter-bound methods return lifecycle; start fetches once", async () => {
    const scheduler = createManualScheduler();
    const { adapter, stats, queries } = makeCountingAdapter();
    const grid = createGrid({ adapter, getRowId, scheduler, enabled: false, filterDebounceMs: 0 });

    expect(grid.setSort([{ field: "amount", direction: "desc" }]).ok).toBe(true);
    expect(grid.setColumnWidth("amount", 200).ok).toBe(true);
    expect(grid.setSelection(Sel.fromIds(["1"])).ok).toBe(true);
    expectLifecycleError(grid.refresh({ mode: "reset" }));
    expectLifecycleError(grid.invalidate());
    expectLifecycleError(await grid.exportData({ format: "csv" }));
    scheduler.tick();
    scheduler.advance(1_000);
    expect(stats.requests).toBe(0);

    expect(grid.start().ok).toBe(true);
    expect(grid.start().ok).toBe(true); // idempotent
    scheduler.tick();
    await flush();
    expect(stats.requests).toBe(1);
    expect(queries[0]?.sort).toEqual([{ field: "amount", direction: "desc" }]);
    expect(grid.getSnapshot().queryState.kind).toBe("success");

    // stop keeps state and cache; setters still accepted without fetching.
    expect(grid.stop().ok).toBe(true);
    expect(grid.stop().ok).toBe(true);
    expect(grid.status).toBe("stopped");
    const rowsBefore = grid.getSnapshot().rows.length;
    expect(rowsBefore).toBeGreaterThan(0);
    expect(grid.setColumnWidth("amount", 150).ok).toBe(true);
    expectLifecycleError(grid.refresh({ mode: "reset" }));
    scheduler.tick();
    await flush();
    expect(stats.requests).toBe(1);
    expect(grid.getSnapshot().rows.length).toBe(rowsBefore);

    // The adapter sends live patches, and none were heard meanwhile: the window is read again, once.
    grid.start();
    expect(grid.getSnapshot().rows.length).toBe(rowsBefore);
    scheduler.tick();
    await flush();
    expect(stats.requests).toBe(2);
    scheduler.advance(1_000);
    await flush();
    expect(stats.requests).toBe(2);
    grid.destroy();
  });

  it("restart with a warm cache fetches nothing when the adapter sends no live patches", async () => {
    const scheduler = createManualScheduler();
    const { adapter, stats } = makeCountingAdapter();
    delete adapter.subscribe;
    const grid = createGrid({ adapter, getRowId, scheduler });
    scheduler.tick();
    await flush();
    grid.stop();
    grid.start();
    scheduler.tick();
    await flush();
    scheduler.advance(1_000);
    await flush();
    expect(stats.requests).toBe(1);
    grid.destroy();
  });

  it("start → stop before the first frame → start issues exactly one request (StrictMode shape)", async () => {
    const scheduler = createManualScheduler();
    const { adapter, stats } = makeCountingAdapter();
    const grid = createGrid({ adapter, getRowId, scheduler, enabled: false });
    grid.start();
    grid.stop();
    grid.start();
    scheduler.tick();
    await flush();
    scheduler.tick();
    await flush();
    expect(stats.requests).toBe(1);
    expect(stats.subscribes - stats.unsubscribes).toBe(1);
    grid.destroy();
  });

  it("stop aborts in-flight and detaches the live subscription; a restart re-requests", async () => {
    const scheduler = createManualScheduler();
    const { adapter, stats } = makeCountingAdapter({ hang: true });
    const grid = createGrid({ adapter, getRowId, scheduler, enabled: false });
    grid.start();
    scheduler.tick();
    expect(stats.requests).toBe(1);
    expect(stats.observers).toBe(1);
    grid.stop();
    expect(stats.aborted).toBe(1);
    expect(stats.observers).toBe(0);
    grid.start();
    scheduler.tick();
    expect(stats.requests).toBe(2);
    grid.destroy();
  });

  it("re-entrant start() from inside a subscription callback is a no-op", () => {
    const scheduler = createManualScheduler();
    const { adapter, stats } = makeCountingAdapter();
    const grid: GridApi<Row> = createGrid({ adapter, getRowId, scheduler, enabled: false });
    let nested: { ok: boolean } | undefined;
    grid.subscribe(() => {
      nested ??= grid.start();
    });
    grid.start();
    expect(nested?.ok).toBe(true);
    expect(scheduler.pendingFrameCount()).toBe(1);
    expect(stats.subscribes).toBe(1);
    grid.destroy();
  });

  it("T-LC-02 a destroyed api returns the lifecycle error from every method and never throws", async () => {
    const scheduler = createManualScheduler();
    const { adapter } = makeCountingAdapter();
    const grid = createGrid({ adapter, getRowId, scheduler });
    grid.destroy();
    expect(grid.status).toBe("destroyed");
    const { adapter: other } = makeCountingAdapter();
    const results = [
      grid.start(),
      grid.stop(),
      grid.setAdapter(other),
      grid.refresh({ mode: "reset" }),
      grid.invalidate(),
      grid.setFilter(undefined),
      grid.setColumnFilter("amount", null),
      grid.clearAllColumnFilters(),
      grid.setSort([]),
      grid.setGroupBy([]),
      grid.setAggregations([]),
      grid.toggleGroup("g"),
      grid.setGroupExpansion([]),
      grid.toggleDetail("1"),
      grid.setDetailExpansion([]),
      grid.setRenderRowHeight("1", 10),
      grid.setMessages({}),
      grid.setLocale("en-GB"),
      grid.setColumnOverlays([]),
      grid.setColumnOrder([]),
      grid.setColumnWidth("amount", 10),
      grid.setColumnVisibility("amount", true),
      grid.setColumnPinning("amount", null),
      grid.applyState(grid.getDefaultState()),
      grid.setSelection(Sel.fromIds([])),
      grid.selectAllMatching(),
      grid.setViewport({ scrollTop: 10 }),
      grid.scrollToRow("1"),
      grid.focusCell("1"),
      await grid.exportData({ format: "csv" }),
    ];
    for (const result of results) expectLifecycleError(result);
    expect(() => {
      grid.destroy();
      grid.highlight(["1"], "x");
      grid.clearHighlight();
      grid.getSnapshot();
      grid.getState();
      grid.subscribe(() => undefined)();
    }).not.toThrow();
  });

  it("T-LC-05 destroy aborts in-flight requests; 0 listeners, frames and timers remain", async () => {
    const scheduler = createManualScheduler();
    const { adapter, stats } = makeCountingAdapter({ hang: true });
    const grid = createGrid({
      adapter,
      getRowId,
      scheduler,
      enabled: false,
      filterDebounceMs: 150,
    });
    grid.start();
    scheduler.tick();
    expect(stats.requests).toBe(1);
    grid.setFilter({
      kind: "predicate",
      predicate: { field: "amount", op: Operator.Gt, value: 5 },
    }); // arms a debounce timer
    grid.setViewport({ scrollTop: 400 }); // arms a plan frame
    expect(scheduler.pendingTimerCount() + scheduler.pendingFrameCount()).toBeGreaterThan(0);

    grid.destroy();
    expect(stats.aborted).toBe(1);
    expect(stats.observers).toBe(0);
    expect(stats.unsubscribes).toBe(stats.subscribes);
    expect(scheduler.pendingFrameCount()).toBe(0);
    expect(scheduler.pendingTimerCount()).toBe(0);
  });

  describe("setAdapter (D-4)", () => {
    it("swaps in place: aborts, clears cache + selection, keeps view state, scrolls to top, one fetch", async () => {
      const scheduler = createManualScheduler();
      const a = makeCountingAdapter();
      const grid = createGrid({ adapter: a.adapter, getRowId, scheduler, enabled: false });
      grid.start();
      scheduler.tick();
      await flush();
      grid.setSort([{ field: "amount", direction: "desc" }]);
      grid.setColumnWidth("amount", 222);
      grid.setSelection(Sel.fromIds(["1", "2"]));
      grid.setViewport({ scrollTop: 320 });
      scheduler.tick();
      await flush();
      const api = grid;

      const b = makeCountingAdapter();
      expect(grid.setAdapter(b.adapter).ok).toBe(true);
      expect(grid).toBe(api);
      expect(a.stats.observers).toBe(0);
      expect(b.stats.observers).toBe(1);
      const snap = grid.getSnapshot();
      expect(snap.viewport.scrollTop).toBe(0);
      expect(snap.selection.include.size).toBe(0);
      expect(grid.getState().sort).toEqual([{ field: "amount", direction: "desc" }]);
      expect(grid.getState().columns.widths["amount"]).toBe(222);

      scheduler.tick();
      await flush();
      expect(b.stats.requests).toBe(1);
      expect(b.queries[0]?.sort).toEqual([{ field: "amount", direction: "desc" }]);
      expect(grid.getSnapshot().queryState.kind).toBe("success");

      // Same identity: no-op.
      expect(grid.setAdapter(b.adapter).ok).toBe(true);
      scheduler.tick();
      await flush();
      expect(b.stats.requests).toBe(1);
      grid.destroy();
    });

    it("takes a schema without the sorted column: the sort goes, by name", async () => {
      const scheduler = createManualScheduler();
      const a = makeCountingAdapter();
      const grid = createGrid({ adapter: a.adapter, getRowId, scheduler, enabled: false });
      const warnings: unknown[] = [];
      grid.events.warning.subscribe((event) => warnings.push(event));
      grid.setSort([{ field: "amount", direction: "asc" }]);
      const b = makeCountingAdapter({ columns: "other" });
      expect(grid.setAdapter(b.adapter).ok).toBe(true);
      expect(warnings).toMatchObject([{ facet: "sort", columnId: "amount" }]);
      grid.start();
      scheduler.tick();
      await flush();
      expect(a.stats.requests).toBe(0);
      expect(b.queries.map(({ sort }) => sort)).toEqual([[]]);
      grid.destroy();
    });

    it("rejects a schema that the columns do not fit with validation and leaves the grid untouched", async () => {
      const scheduler = createManualScheduler();
      const a = makeCountingAdapter();
      const grid = createGrid({
        adapter: a.adapter,
        getRowId,
        scheduler,
        enabled: false,
        columns: [{ id: "amount", header: "Amount" }],
      });
      grid.setSort([{ field: "amount", direction: "asc" }]);
      const b = makeCountingAdapter({ columns: "other" });
      const result = grid.setAdapter(b.adapter);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.kind).toBe("validation");
      grid.start();
      scheduler.tick();
      await flush();
      expect(a.stats.requests).toBe(1);
      expect(b.stats.requests).toBe(0);
      grid.destroy();
    });

    it("on a created grid it swaps without fetching; start fetches from the new adapter", async () => {
      const scheduler = createManualScheduler();
      const a = makeCountingAdapter();
      const grid = createGrid({ adapter: a.adapter, getRowId, scheduler, enabled: false });
      const b = makeCountingAdapter();
      expect(grid.setAdapter(b.adapter).ok).toBe(true);
      scheduler.tick();
      await flush();
      expect(a.stats.requests + b.stats.requests).toBe(0);
      grid.start();
      scheduler.tick();
      await flush();
      expect(a.stats.requests).toBe(0);
      expect(b.stats.requests).toBe(1);
      grid.destroy();
    });
  });
});

describe("environment safety (INV-13)", () => {
  it("T-LC-09 @bmesh/core imports without window/document (node env)", async () => {
    expect(typeof (globalThis as { window?: unknown }).window).toBe("undefined");
    expect(typeof (globalThis as { document?: unknown }).document).toBe("undefined");
    const core = await import("../index");
    expect(typeof core.createGrid).toBe("function");
  });
});
