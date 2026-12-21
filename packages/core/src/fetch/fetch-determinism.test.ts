import { describe, expect, it, vi } from "vitest";
import type { Adapter, GetRowsResult } from "../adapter/adapter";
import type { FilterExpr } from "../adapter/query";
import { Operator } from "../filtering/operators";
import type { DevWarning } from "../diagnostics/fetch-reason";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { createFetchHarness, expectRequests, flushMicrotasks } from "./fetch-determinism.harness";

interface Row {
  id: string;
  amount: number;
  region: string;
}

const rows: Row[] = Array.from({ length: 2_000 }, (_, i) => ({
  id: String(i),
  amount: i,
  region: i % 2 === 0 ? "EU" : "US",
}));

const adapter = () =>
  new InMemoryAdapter<Row>({
    rows,
    columns: [
      { id: "amount", field: "amount", type: "number" },
      { id: "region", field: "region", type: "string" },
    ],
    getRowId: (r) => r.id,
  });

describe("fetch determinism harness (P1.0 smoke)", () => {
  it("mount issues exactly one initial row request", async () => {
    const h = createFetchHarness({ adapter: adapter(), getRowId: (r) => r.id });
    await h.settle();
    expect(h.grid.getSnapshot().queryState.kind).toBe("success");
    expectRequests(h.adapter, { rows: 1, groups: 0, reasons: ["initial"] });
    h.destroy();
  });

  it("a scroll inside the loaded block and column-only changes fetch nothing", async () => {
    const h = createFetchHarness({ adapter: adapter(), getRowId: (r) => r.id });
    await h.settle();
    h.adapter.resetCalls();
    h.grid.setViewport({ scrollTop: 32 * 5 });
    h.grid.setColumnWidth("amount", 200);
    h.grid.setColumnVisibility("region", false);
    h.grid.setColumnOrder(["region", "amount"]);
    await h.settle();
    expectRequests(h.adapter, { rows: 0, groups: 0, reasons: [] });
    h.destroy();
  });

  it("a sort change issues one query-changed request", async () => {
    const h = createFetchHarness({ adapter: adapter(), getRowId: (r) => r.id });
    await h.settle();
    h.adapter.resetCalls();
    h.grid.setSort([{ field: "amount", direction: "desc" }]);
    await h.settle();
    expectRequests(h.adapter, { rows: 1, reasons: ["query-changed:sort"] });
    h.destroy();
  });

  it("a debounced (input) filter change issues one request after the debounce", async () => {
    const h = createFetchHarness({ adapter: adapter(), getRowId: (r) => r.id });
    await h.settle();
    h.adapter.resetCalls();
    h.grid.setColumnFilter("region", { op: "eq", value: "EU" }, { debounce: true });
    await h.settle();
    expectRequests(h.adapter, { rows: 0 });
    await h.advance(150);
    expectRequests(h.adapter, { rows: 1, reasons: ["query-changed:filter"] });
    h.destroy();
  });

  it("refetch and invalidate each issue one request with their reason", async () => {
    const h = createFetchHarness({ adapter: adapter(), getRowId: (r) => r.id });
    await h.settle();
    h.adapter.resetCalls();
    h.grid.refetch();
    await h.settle();
    expectRequests(h.adapter, { rows: 1, reasons: ["refresh:reset"] });
    h.grid.invalidate("test");
    await h.settle();
    expectRequests(h.adapter, { rows: 1, reasons: ["invalidate:adapter"] });
    h.destroy();
  });

  it("expanding a group issues at most one group request", async () => {
    const h = createFetchHarness({
      adapter: adapter(),
      getRowId: (r) => r.id,
      initialState: {
        version: 3,
        columns: { order: [], widths: {}, hidden: [], pinned: {} },
        sort: [],
        groupBy: [{ field: "region" }],
        expandedGroups: [],
        expandedDetail: [],
        selection: { kind: "explicit", rowIds: [] },
      },
    });
    await h.settle();
    // Baseline as of P1.0 (behaviour unchanged): a grouped mount plans one extra `window` request
    // after the initial block. Recorded here so the fetch streams see the change when they fix it.
    expectRequests(h.adapter, { rows: 2, groups: 0, reasons: ["initial", "window:down"] });
    const firstGroup = h.grid.getSnapshot().rows.find((r) => r.kind === "group");
    expect(firstGroup).toBeDefined();
    if (firstGroup?.kind !== "group") return;
    // The in-memory adapter may inline the children; then the expand needs no request.
    const childrenLoaded = firstGroup.group.children !== undefined;
    expect(h.grid.toggleGroup(firstGroup.group.id).ok).toBe(true);
    await h.settle();
    expectRequests(
      h.adapter,
      childrenLoaded
        ? { rows: 0, groups: 0, reasons: [] }
        : { rows: 0, groups: 1, reasonKinds: ["group-expand"] },
    );
    h.destroy();
  });
});

// ─── P1 b2: query controller + fetch scheduler (phase v2-01 §5 items 1–3, D-P1-1) ────────────

/** An adapter whose `getRows` resolves only when the test releases it (a deferred source). */
const deferredAdapter = () => {
  const inner = adapter();
  const held: { release: () => Promise<void> }[] = [];
  const deferred: Adapter<Row> = {
    get capabilities() {
      return inner.capabilities;
    },
    get columns() {
      return inner.columns;
    },
    getRows(query, ctx) {
      return new Promise<GetRowsResult<Row>>((resolve) => {
        held.push({
          release: async () => resolve(await inner.getRows(query, ctx)),
        });
      });
    },
  };
  return {
    adapter: deferred,
    held,
    async releaseAll(): Promise<void> {
      for (const h of held.splice(0)) await h.release();
      await flushMicrotasks();
    },
  };
};

const regionEu: FilterExpr<Row> = {
  kind: "predicate",
  predicate: { field: "region", op: Operator.Eq, value: "EU" },
};

describe("P1 b2 fetch determinism", () => {
  it("T-FD-09 a filter change and a sort change in one frame issue exactly one query-changed request", async () => {
    const h = createFetchHarness({ adapter: adapter(), getRowId: (r) => r.id });
    await h.settle();
    h.adapter.resetCalls();
    // An input-driven (debounced) filter; setSort is immediate and commits the pending filter.
    h.grid.setFilter(regionEu, { debounce: true });
    h.grid.setSort([{ field: "amount", direction: "desc" }]);
    await h.settle();
    const [call] = h.adapter.calls;
    expect(call?.reason).toEqual({ kind: "query-changed", facets: ["filter", "sort"] });
    expect(call?.query.filter).toEqual(regionEu);
    expect(call?.query.sort).toEqual([{ field: "amount", direction: "desc" }]);
    expectRequests(h.adapter, { rows: 1, groups: 0, reasons: ["query-changed:filter,sort"] });
    // The debounce timer was consumed by the commit: nothing fires later.
    await h.advance(1_000);
    expectRequests(h.adapter, { rows: 0, groups: 0 });
    h.destroy();
  });

  it("T-FD-09 an immediate API filter change flushes a pending debounced filter into one fetch", async () => {
    const h = createFetchHarness({ adapter: adapter(), getRowId: (r) => r.id });
    await h.settle();
    h.adapter.resetCalls();
    // The editor's debounced column filter is pending; a programmatic setFilter commits both now.
    h.grid.setColumnFilter("amount", { op: "gt", value: 10 }, { debounce: true });
    h.grid.setFilter(regionEu);
    expect(h.grid.getEffectiveFilter()).toBeDefined();
    await h.settle();
    const [call] = h.adapter.calls;
    expect(call?.query.filter?.kind).toBe("and");
    expectRequests(h.adapter, { rows: 1, groups: 0, reasons: ["query-changed:filter"] });
    await h.advance(1_000);
    expectRequests(h.adapter, { rows: 0, groups: 0 });
    h.destroy();
  });

  it("an API filter change commits immediately: one fetch, no debounce wait", async () => {
    const h = createFetchHarness({ adapter: adapter(), getRowId: (r) => r.id });
    await h.settle();
    h.adapter.resetCalls();
    h.grid.setColumnFilter("region", { op: "eq", value: "EU" });
    expect(h.grid.getEffectiveFilter()).toEqual(regionEu);
    await h.settle();
    expectRequests(h.adapter, { rows: 1, reasons: ["query-changed:filter"] });
    await h.advance(1_000);
    expectRequests(h.adapter, { rows: 0 });
    h.destroy();
  });

  it("T-FD-09 two immediate changes in one frame merge their facets into one plan", async () => {
    const h = createFetchHarness({ adapter: adapter(), getRowId: (r) => r.id });
    await h.settle();
    h.adapter.resetCalls();
    h.grid.setSort([{ field: "amount", direction: "desc" }]);
    h.grid.setSort([{ field: "region", direction: "asc" }]);
    h.grid.applyState({ filter: regionEu }, { partial: true });
    await h.settle();
    expectRequests(h.adapter, { rows: 1, reasons: ["query-changed:filter,sort"] });
    h.destroy();
  });

  it("T-FD-10 a canonically equal change fetches nothing and warns no-op-query-change", async () => {
    const h = createFetchHarness({
      adapter: adapter(),
      getRowId: (r) => r.id,
      filterDebounceMs: 0,
    });
    await h.settle();
    h.grid.setFilter(regionEu);
    h.grid.setSort([{ field: "amount", direction: "asc" }]);
    await h.settle();
    h.adapter.resetCalls();
    const warnings: DevWarning[] = [];
    h.grid.diagnostics.subscribeWarnings((w) => warnings.push(w));
    // Structurally re-created filter; a sort whose `nulls` is the default "last" (D-23).
    h.grid.setFilter({ ...regionEu, predicate: { ...regionEu.predicate } });
    h.grid.setSort([{ field: "amount", direction: "asc", nulls: "last" }]);
    await h.advance(500);
    expectRequests(h.adapter, { rows: 0, groups: 0, reasons: [] });
    expect(warnings.filter((w) => w.kind === "no-op-query-change")).toHaveLength(2);
    h.destroy();
  });

  it("T-FD-11 focus, visibility and online events fetch nothing; core registers no window listeners", async () => {
    const g = globalThis as { window?: unknown; document?: unknown };
    const savedWindow = g.window;
    const savedDocument = g.document;
    const win = new EventTarget();
    const doc = new EventTarget();
    const winAdd = vi.spyOn(win, "addEventListener");
    const docAdd = vi.spyOn(doc, "addEventListener");
    g.window = win;
    g.document = doc;
    try {
      const h = createFetchHarness({ adapter: adapter(), getRowId: (r) => r.id });
      await h.settle();
      h.adapter.resetCalls();
      for (const type of ["focus", "blur", "online", "pageshow"])
        win.dispatchEvent(new Event(type));
      doc.dispatchEvent(new Event("visibilitychange"));
      await h.advance(60_000);
      expectRequests(h.adapter, { rows: 0, groups: 0, reasons: [] });
      expect(winAdd).not.toHaveBeenCalled();
      expect(docAdd).not.toHaveBeenCalled();
      h.destroy();
    } finally {
      g.window = savedWindow;
      g.document = savedDocument;
    }
  });

  it("T-FD-02 callback and renderer identity changes issue 0 fetches", async () => {
    const h = createFetchHarness({ adapter: adapter(), getRowId: (r) => r.id });
    await h.settle();
    h.adapter.resetCalls();
    for (let i = 0; i < 100; i += 1) {
      h.grid.setColumnOverlays([
        { id: "amount", formatValue: (v) => `#${String(v)}`, cellClassName: () => `c${i}` },
        { id: "region", valueGetter: (row) => row.region },
      ]);
      h.scheduler.tick();
    }
    await h.settle();
    expectRequests(h.adapter, { rows: 0, groups: 0, reasons: [] });
    h.destroy();
  });

  it("scroll during a pending debounce fetches the committed key, then one query-changed request", async () => {
    const h = createFetchHarness({ adapter: adapter(), getRowId: (r) => r.id });
    await h.settle();
    h.adapter.resetCalls();
    h.grid.setColumnFilter("region", { op: "eq", value: "EU" }, { debounce: true });
    // A scroll inside the loaded block during the debounce: the committed key is cached, so 0.
    h.grid.setViewport({ scrollTop: 32 * 10 });
    await h.settle();
    expectRequests(h.adapter, { rows: 0 });
    // A jump to an unloaded block during the debounce fetches the COMMITTED (unfiltered) key.
    h.grid.setViewport({ scrollTop: 32 * 1_500 });
    await h.settle();
    const windowCalls = h.adapter.calls;
    expect(windowCalls.map((c) => c.reason?.kind)).toEqual(["window"]);
    expect(windowCalls[0]?.query.filter).toBeUndefined();
    h.adapter.resetCalls();
    await h.advance(150);
    // Exactly one query-changed request, with the filter. (A later `window` request for the
    // scroll position against the new extent is a legitimate viewport fetch.)
    const queryChanged = h.adapter.calls.filter((c) => c.reason?.kind === "query-changed");
    expect(queryChanged).toHaveLength(1);
    expect(queryChanged[0]?.reason).toEqual({ kind: "query-changed", facets: ["filter"] });
    expect(queryChanged[0]?.query.filter).toBeDefined();
    expect(h.adapter.calls[0]).toBe(queryChanged[0]);
    h.destroy();
  });

  it("D-P1-1 three plan frames inside one in-flight block issue one request that commits", async () => {
    const source = deferredAdapter();
    const h = createFetchHarness({ adapter: source.adapter, getRowId: (r) => r.id });
    h.scheduler.tick(); // start frame: the initial request goes out and is held
    await flushMicrotasks();
    expect(h.adapter.calls).toHaveLength(1);
    for (let i = 1; i <= 3; i += 1) {
      h.grid.setViewport({ scrollTop: 32 * i });
      h.scheduler.tick();
      await flushMicrotasks();
    }
    expect(h.adapter.calls).toHaveLength(1);
    await source.releaseAll();
    await h.settle();
    const counters = h.grid.diagnostics.getCounters();
    expect(counters.staleDropped).toBe(0);
    expect(h.grid.getSnapshot().queryState.kind).toBe("success");
    expect(h.grid.getLoadedRows().length).toBeGreaterThan(0);
    expectRequests(h.adapter, { rows: 1, reasons: ["initial"] });
    h.destroy();
  });

  it("D-P1-1 a response landing after invalidate() is still dropped", async () => {
    const source = deferredAdapter();
    const h = createFetchHarness({ adapter: source.adapter, getRowId: (r) => r.id });
    h.scheduler.tick();
    await flushMicrotasks();
    await source.releaseAll();
    await h.settle();
    h.adapter.resetCalls();
    // A jump to an unloaded block: its request is held in flight.
    h.grid.setViewport({ scrollTop: 32 * 1_500 });
    h.scheduler.tick();
    await flushMicrotasks();
    expect(source.held).toHaveLength(1);
    const stale = source.held.splice(0);
    h.grid.invalidate("test");
    await stale[0]!.release();
    await flushMicrotasks();
    expect(
      h.grid.diagnostics.getCounters().staleDropped + h.grid.diagnostics.getCounters().aborted,
    ).toBe(1);
    h.destroy();
  });

  it("setAggregations on a flat grid fetches no rows (row-block key excludes aggregations)", async () => {
    const h = createFetchHarness({ adapter: adapter(), getRowId: (r) => r.id });
    await h.settle();
    h.adapter.resetCalls();
    expect(h.grid.setAggregations([{ function: "sum", field: "amount", as: "total" }]).ok).toBe(
      true,
    );
    await h.advance(500);
    expectRequests(h.adapter, { rows: 0, groups: 0, reasons: [] });
    expect(h.grid.getState().aggregations).toEqual([
      { function: "sum", field: "amount", as: "total" },
    ]);
    h.destroy();
  });
});
