import { Sel } from "../selection/sel";
import { describe, expect, it, vi } from "vitest";
import type { Query } from "../adapter/query";
import { Operator } from "../filtering/operators";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { createManualScheduler } from "../testing/manual-scheduler";
import {
  type ViewFacet,
  type ViewState,
  decodeViewState,
  encodeViewState,
} from "../view-state/view-state";
import { viewState } from "../view-state/view-state-controller";
import { createSelectingGrid as createGrid } from "../testing/selecting-grid";

interface Row {
  id: string;
  amount: number;
  account: string;
  status: "open" | "closed";
}

const rows: Row[] = [
  { id: "1", amount: 10, account: "Cash", status: "open" },
  { id: "2", amount: 20, account: "Revenue", status: "closed" },
  { id: "3", amount: 30, account: "Cash", status: "open" },
];

const getRowId = (row: Row): string => row.id;

const makeAdapter = () =>
  new InMemoryAdapter<Row>({
    rows,
    columns: [
      { id: "amount", field: "amount", type: "number" },
      { id: "account", field: "account", type: "string" },
      { id: "status", field: "status", type: "enum", values: ["open", "closed"] },
    ],
    getRowId,
  });

const drain = async (scheduler: ReturnType<typeof createManualScheduler>): Promise<void> => {
  for (let i = 0; i < 5; i += 1) {
    scheduler.tick();
    await Promise.resolve();
    await Promise.resolve();
  }
};

const setup = async (opts?: { detailRows?: boolean }) => {
  const adapter = makeAdapter();
  const queries: Query<Row>[] = [];
  const original = adapter.getRows.bind(adapter);
  adapter.getRows = (query, context) => {
    queries.push(query);
    return original(query, context);
  };
  const scheduler = createManualScheduler();
  const api = createGrid<Row>({
    adapter,
    getRowId,
    scheduler,
    filterDebounceMs: 0,
    viewState: viewState(),
    ...(opts?.detailRows ? { detailRows: true } : {}),
  });
  await drain(scheduler);
  let publications = 0;
  api.subscribe(() => {
    publications += 1;
  });
  return {
    api,
    scheduler,
    queries,
    fetchesSince: (start: number) => queries.length - start,
    publications: () => publications,
    drain: () => drain(scheduler),
  };
};

const view =
  (patch: Omit<Partial<ViewState>, "columns"> & { columns?: Partial<ViewState["columns"]> }) =>
  (base: ViewState): ViewState => ({
    ...base,
    ...patch,
    columns: { ...base.columns, ...patch.columns },
  });

describe("createGrid view state", () => {
  it("getViewState projects the view facets and getDefaultViewState derives from the columns", async () => {
    const { api } = await setup();
    expect(api.getDefaultViewState()!).toEqual({
      version: 1,
      columns: { order: ["amount", "account", "status"], widths: {}, hidden: [], pinned: {} },
      sort: [],
      groupBy: [],
      filters: {},
    });
    expect(api.getViewState()!).toEqual(api.getDefaultViewState()!);
    api.destroy();
  });

  it("applies sort + filters + groupBy as one update: exactly 1 getRows call (1)", async () => {
    const t = await setup();
    const start = t.queries.length;
    const result = t.api.applyViewState(
      view({
        sort: [{ columnId: "amount", direction: "desc" }],
        groupBy: [{ columnId: "account" }],
        filters: { status: { op: "eq", value: "open" } },
      })(t.api.getViewState()!),
    );
    await t.drain();
    expect(result).toEqual({
      ok: true,
      value: { applied: t.api.getViewState()!, dropped: [], ignored: [] },
    });
    expect(t.fetchesSince(start)).toBe(1);
    const state = t.api.getState();
    expect(state.sort).toEqual([{ field: "amount", direction: "desc" }]);
    expect(state.groupBy).toEqual([{ field: "account" }]);
    expect(state.columnFilters).toEqual({ status: { op: "eq", value: "open" } });
    t.api.destroy();
  });

  it("short-circuits an unchanged view: no applyState, 0 fetches, 0 publications (2, 8)", async () => {
    const t = await setup();
    t.api.applyViewState(
      view({ sort: [{ columnId: "amount", direction: "asc" }] })(t.api.getViewState()!),
    );
    await t.drain();
    const start = t.queries.length;
    const pubs = t.publications();
    const applyState = vi.spyOn(t.api, "applyState");
    // Same reference, and an equal copy through the codec.
    expect(t.api.applyViewState(t.api.getViewState()!).ok).toBe(true);
    const copy = decodeViewState(encodeViewState(t.api.getViewState()!));
    expect(copy.ok && t.api.applyViewState(copy.value.state).ok).toBe(true);
    await t.drain();
    expect(applyState).not.toHaveBeenCalled();
    expect(t.fetchesSince(start)).toBe(0);
    expect(t.publications()).toBe(pubs);
    t.api.destroy();
  });

  it("column-only changes never fetch (3, INV-11)", async () => {
    const t = await setup();
    const start = t.queries.length;
    const result = t.api.applyViewState(
      view({
        columns: {
          order: ["status", "amount", "account"],
          widths: { amount: 180 },
          hidden: ["account"],
          pinned: { status: "start" },
        },
      })(t.api.getViewState()!),
    );
    await t.drain();
    expect(result.ok).toBe(true);
    expect(t.fetchesSince(start)).toBe(0);
    expect(t.api.getState().columns).toEqual({
      order: ["status", "amount", "account"],
      widths: { amount: 180 },
      hidden: ["account"],
      pinned: { status: "start" },
    });
    t.api.destroy();
  });

  it("reports unknown refs across all facets and applies the rest (4, report)", async () => {
    const t = await setup();
    const start = t.queries.length;
    const result = t.api.applyViewState({
      version: 1,
      columns: {
        order: ["gone", "status"],
        widths: { gone: 10 },
        hidden: ["gone"],
        pinned: { gone: "end" },
      },
      sort: [
        { columnId: "gone", direction: "asc" },
        { columnId: "amount", direction: "desc" },
      ],
      groupBy: [{ columnId: "gone" }],
      filters: { gone: { op: "isNull" }, status: { op: "eq", value: "open" } },
    });
    await t.drain();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.dropped).toEqual([
      { facet: "order", ref: "gone", widensResult: false },
      { facet: "widths", ref: "gone", widensResult: false },
      { facet: "hidden", ref: "gone", widensResult: false },
      { facet: "pinned", ref: "gone", widensResult: false },
      { facet: "sort", ref: "gone", widensResult: false },
      { facet: "groupBy", ref: "gone", widensResult: false },
      { facet: "filters", ref: "gone", widensResult: true },
    ]);
    expect(t.api.getViewState()!).toEqual({
      version: 1,
      columns: { order: ["status", "amount", "account"], widths: {}, hidden: [], pinned: {} },
      sort: [{ columnId: "amount", direction: "desc" }],
      groupBy: [],
      filters: { status: { op: "eq", value: "open" } },
    });
    expect(t.fetchesSince(start)).toBe(1);
    t.api.destroy();
  });

  it("rejects unknown refs and changes nothing under onUnknownRef 'error' (4, error)", async () => {
    const t = await setup();
    const before = t.api.getViewState()!;
    const pubs = t.publications();
    const start = t.queries.length;
    const result = t.api.applyViewState(
      view({
        sort: [{ columnId: "amount", direction: "desc" }],
        filters: { gone: { op: "isNull" } },
      })(before),
      { onUnknownRef: "error" },
    );
    await t.drain();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("validation");
    expect(t.api.getViewState()!).toBe(before);
    expect(t.publications()).toBe(pubs);
    expect(t.fetchesSince(start)).toBe(0);
    t.api.destroy();
  });

  it("rejects malformed input without throwing", async () => {
    const t = await setup();
    const result = t.api.applyViewState({ version: 7 });
    expect(result.ok).toBe(false);
    t.api.destroy();
  });

  it("never touches session/app state: filter, aggregations, selection, expansion (5)", async () => {
    const t = await setup({ detailRows: true });
    const programmatic = {
      kind: "predicate",
      predicate: { field: "amount", op: Operator.Gt, value: 5 },
    } as const;
    expect(t.api.setFilter(programmatic).ok).toBe(true);
    expect(t.api.setAggregations([{ field: "amount", function: "sum", as: "total" }]).ok).toBe(
      true,
    );
    await t.drain();
    expect(t.api.setSelection(Sel.fromIds(["1"])).ok).toBe(true);
    expect(t.api.toggleDetail("2").ok).toBe(true);
    expect(t.api.setGroupExpansion(["g1"]).ok).toBe(true);
    const before = t.api.getState();

    const result = t.api.applyViewState(
      view({
        columns: { order: ["account", "amount", "status"], hidden: ["status"] },
        sort: [{ columnId: "amount", direction: "desc" }],
      })(t.api.getViewState()!),
    );
    await t.drain();
    expect(result.ok).toBe(true);
    const after = t.api.getState();
    expect(after.sort).toEqual([{ field: "amount", direction: "desc" }]);
    expect(after.filter).toEqual(before.filter);
    expect(after.aggregations).toEqual(before.aggregations);
    expect(after.selection).toEqual(before.selection);
    expect(after.expandedDetail).toEqual(["2"]);
    expect(after.expandedGroups).toEqual(["g1"]);
    expect(Object.keys(t.api.getViewState()!).sort()).toEqual([
      "columns",
      "filters",
      "groupBy",
      "sort",
      "version",
    ]);
    t.api.destroy();
  });

  it("resetViewState restores the default view (6)", async () => {
    const t = await setup();
    t.api.setSort([{ field: "amount", direction: "desc" }]);
    t.api.setGroupBy([{ field: "account" }]);
    t.api.setColumnFilter("status", { op: "eq", value: "open" });
    t.api.setColumnOrder(["status", "account", "amount"]);
    t.api.setColumnWidth("amount", 250);
    t.api.setColumnVisibility("account", false);
    t.api.setColumnPinning("status", "end");
    await t.drain();
    expect(t.api.getViewState()!).not.toEqual(t.api.getDefaultViewState()!);

    const result = t.api.resetViewState();
    await t.drain();
    expect(result).toEqual({
      ok: true,
      value: { applied: t.api.getViewState()!, dropped: [], ignored: [] },
    });
    expect(t.api.getViewState()!).toEqual(t.api.getDefaultViewState()!);
    const state = t.api.getState();
    expect(state.sort).toEqual([]);
    expect(state.groupBy ?? []).toEqual([]);
    expect(state.columnFilters ?? {}).toEqual({});
    t.api.destroy();
  });

  it("subscribeViewState fires once per effective change, with origin (7)", async () => {
    const t = await setup();
    const calls: { facets: readonly ViewFacet[]; origin: string; state: ViewState }[] = [];
    const unsubscribe = t.api.subscribeViewState((state, change) => {
      calls.push({ ...change, state });
    });

    t.api.setViewport({ scrollTop: 40 });
    t.api.setSelection(Sel.fromIds(["1"]));
    t.api.focusCell("1", "amount");
    t.api.refresh({ mode: "reset" });
    await t.drain();
    expect(calls).toEqual([]);

    t.api.setSort([{ field: "amount", direction: "desc" }]);
    await t.drain();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ facets: ["sort"], origin: "user" });

    t.api.applyViewState(
      view({
        columns: { widths: { amount: 90 } },
        groupBy: [{ columnId: "account" }],
        filters: { status: { op: "eq", value: "open" } },
      })(t.api.getViewState()!),
    );
    await t.drain();
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({ facets: ["widths", "groupBy", "filters"], origin: "api" });
    expect(calls[1]?.state).toBe(t.api.getViewState()!);

    // An equal sort (new array) is not an effective change.
    t.api.setSort([{ field: "amount", direction: "desc" }]);
    t.api.applyViewState(t.api.getViewState()!);
    await t.drain();
    expect(calls).toHaveLength(2);

    unsubscribe();
    t.api.setSort([]);
    expect(calls).toHaveLength(2);
    t.api.destroy();
  });

  it("getViewState is referentially stable between view changes", async () => {
    const t = await setup();
    const first = t.api.getViewState()!;
    t.api.setViewport({ scrollTop: 80 });
    t.api.setSort([]);
    await t.drain();
    expect(t.api.getViewState()!).toBe(first);
    t.api.setColumnWidth("amount", 140);
    const second = t.api.getViewState()!;
    expect(second).not.toBe(first);
    expect(second.columns.widths).toEqual({ amount: 140 });
    t.api.destroy();
  });

  it("round-trips the live view through the codec (8)", async () => {
    const t = await setup();
    t.api.setSort([{ field: "amount", direction: "desc" }]);
    t.api.setColumnFilter("amount", { op: "between", value: [5, 25] });
    t.api.setColumnPinning("account", "start");
    await t.drain();
    const decoded = decodeViewState(encodeViewState(t.api.getViewState()!));
    expect(decoded.ok && decoded.value.state).toEqual(t.api.getViewState()!);
    t.api.destroy();
  });
});
