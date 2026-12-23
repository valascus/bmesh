import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdapterCapabilities } from "../adapter/capabilities";
import type { ComputedColumnRequest, FilterExpr } from "../adapter/query";
import type { ColumnDef } from "../columns/column-def";
import {
  createFetchHarness,
  describeReason,
  type FetchHarness,
} from "../fetch/fetch-determinism.harness";
import { Operator } from "../filtering/operators";
import type { CreateGridOptions } from "../grid/grid-api";
import { computeColumns } from "../in-memory-adapter/compute-columns";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { deferredLive } from "../live/deferred-live";
import { querySurface, type QuerySurfaceOptions } from "../query/query-surface";
import { Sel } from "../selection/sel";
import { scopedSelection } from "../selection/selection-store";
import { densityOf } from "../view/density";
import {
  decodeViewState,
  diffViewState,
  encodeViewState,
  type AppliedView,
  type ViewState,
  type ViewStateChange,
} from "./view-state";
import { viewState, type ViewStateOptions } from "./view-state-controller";

interface Row {
  id: string;
  name: string;
  /** Shown by the column `state`: its id is not its field. */
  status: string;
  amount: number;
  due: string;
  done: boolean;
}

const rows: readonly Row[] = Array.from({ length: 12 }, (_, i) => ({
  id: `r${i}`,
  name: `Name ${i}`,
  status: i % 3 === 0 ? "open" : "done",
  amount: i * 10,
  due: `2026-12-${String(i + 1).padStart(2, "0")}`,
  done: i % 2 === 0,
}));

const schema: readonly ColumnDef<Row>[] = [
  { id: "name", field: "name", type: "string", header: "Name" },
  { id: "state", field: "status", type: "enum", values: ["open", "done"] },
  { id: "amount", field: "amount", type: "number" },
  { id: "due", field: "due", type: "date" },
  { id: "done", field: "done", type: "boolean" },
];
const marker: ColumnDef<Row> = {
  id: "marker",
  type: "custom",
  system: true,
  valueGetter: () => "",
} as ColumnDef<Row>;

type Setup = Partial<Omit<CreateGridOptions<Row>, "adapter" | "scheduler" | "querySurface">> & {
  columnDefs?: readonly ColumnDef<Row>[];
  surface?: QuerySurfaceOptions<Row> | false;
  view?: ViewStateOptions;
  capabilities?: Partial<AdapterCapabilities>;
};

interface Harness extends FetchHarness<Row> {
  readonly source: InMemoryAdapter<Row>;
  /** Publications, `viewApplied` events and view changes since the last `reset`. */
  readonly seen: { publications: number; applied: AppliedView[]; changes: ViewStateChange[] };
  reset(): void;
  reasons(): readonly string[];
}

const open: Harness[] = [];
const setup = async ({
  columnDefs = schema,
  surface = {},
  view,
  capabilities,
  ...options
}: Setup = {}): Promise<Harness> => {
  const source = new InMemoryAdapter<Row>({
    rows,
    columns: columnDefs,
    getRowId: (r) => r.id,
    computedColumns: computeColumns((column: ComputedColumnRequest, row: Row) =>
      column.id === "twice" ? row.amount * 2 : row.name.toUpperCase(),
    ),
  });
  const base = createFetchHarness<Row>({
    adapter: capabilities
      ? {
          capabilities: { ...source.capabilities, ...capabilities },
          columns: source.columns,
          getRows: (query, ctx) => source.getRows(query, ctx),
        }
      : source,
    getRowId: (r) => r.id,
    selection: scopedSelection(),
    viewState: viewState(view),
    ...(surface && { querySurface: querySurface(surface) }),
    ...options,
  });
  const seen: Harness["seen"] = { publications: 0, applied: [], changes: [] };
  const h: Harness = {
    ...base,
    source,
    seen,
    reset() {
      base.adapter.resetCalls();
      Object.assign(seen, { publications: 0, applied: [], changes: [] });
    },
    reasons: () => base.adapter.calls.map((c) => describeReason(c.reason)),
  };
  h.grid.subscribe(() => (seen.publications += 1));
  h.grid.events.viewApplied!.subscribe((event) => seen.applied.push(event));
  h.grid.subscribeViewState((_, change) => seen.changes.push(change));
  await h.settle();
  h.reset();
  open.push(h);
  return h;
};
afterEach(() => {
  for (const h of open.splice(0)) h.destroy();
  vi.restoreAllMocks();
});

const eq = (field: string, value: unknown): FilterExpr<unknown> => ({
  kind: "predicate",
  predicate: { field: field as never, op: Operator.Eq, value },
});
const twice = { id: "twice", expression: "amount * 2", dataType: "number" } as const;

type ViewPatch = Omit<Partial<ViewState>, "columns"> & { columns?: Partial<ViewState["columns"]> };
const changed = (h: Harness, { columns, ...patch }: ViewPatch): ViewState => {
  const view = h.grid.getViewState();
  return { ...view, ...patch, columns: { ...view.columns, ...columns } };
};
const applied = (h: Harness, view: unknown): AppliedView => {
  const result = h.grid.applyViewState(view);
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};
/** Every facet at once, but for the density. */
const everything = {
  columns: {
    order: ["due", "name", "twice", "state", "amount", "done"],
    widths: { name: 222 },
    hidden: ["done"],
    pinned: { due: "start" },
  },
  computedColumns: [twice],
  sort: [{ columnId: "twice", direction: "desc" }],
  groupBy: [{ columnId: "state", direction: "desc" }],
  expansionDefaults: ["expanded"],
  filters: { amount: { op: "gte", value: 20 } },
  filterSlots: { user: eq("done", true), "quick:open": eq("status", "done") },
} as const satisfies ViewPatch;

describe("T-VS-01 a view is applied in one step", () => {
  it("every facet: 1 request, 1 publication, 1 event", async () => {
    const h = await setup();
    const result = applied(
      h,
      changed(h, { ...everything, density: { rowHeight: 44, headerHeight: 50 } }),
    );
    expect(h.seen.publications).toBe(1);
    expect(h.seen.applied).toEqual([result]);
    expect(h.seen.changes).toHaveLength(1);
    expect(h.seen.changes[0]!.origin).toBe("api");
    expect(result).toMatchObject({ dropped: [], ignored: [], applied: everything });
    await h.settle();
    expect(h.reasons().filter((r) => r.startsWith("query-changed"))).toEqual([
      "query-changed:computedColumns,filter,groupBy,sort",
    ]);
    expect(h.adapter.callsOf("row")).toHaveLength(1);
    expect(h.grid.getViewState()).toBe(result.applied);
    expect(densityOf(h.grid).getDensity()).toMatchObject({ rowHeight: 44, headerHeight: 50 });
  });

  it("expansion alone and density alone: 1 publication each, and no query change", async () => {
    const h = await setup();
    applied(h, changed(h, { groupBy: [{ columnId: "state" }] }));
    await h.settle();
    h.reset();
    applied(h, changed(h, { expansionDefaults: ["expanded"] }));
    expect([h.seen.publications, h.seen.changes.length]).toEqual([1, 1]);
    await h.settle();
    expect(h.reasons().filter((r) => r.startsWith("query-changed"))).toEqual([]);
    h.reset();
    applied(h, changed(h, { density: { rowHeight: 48 } }));
    expect([h.seen.publications, h.seen.changes.length]).toEqual([1, 1]);
    expect(h.grid.getSnapshot().viewport.rowHeight).toBe(48);
  });

  it("the view on screen again: 0 requests, 0 publications, and the event says what is applied", async () => {
    const h = await setup();
    applied(h, changed(h, everything));
    await h.settle();
    h.reset();
    const result = applied(h, encodeViewState(h.grid.getViewState()));
    await h.settle();
    expect([h.seen.publications, h.adapter.calls.length, h.seen.changes.length]).toEqual([0, 0, 0]);
    expect(h.seen.applied).toEqual([result]);
  });

  it("a search or filter that waits goes in the same request, also with an equal view", async () => {
    const h = await setup({ surface: { searchDebounceMs: 250 } });
    h.grid.setSearch("name 1");
    applied(h, changed(h, { sort: [{ columnId: "amount", direction: "desc" }] }));
    await h.advance(1000);
    expect(h.reasons()).toEqual(["query-changed:search,sort"]);
    h.reset();
    h.grid.setSearch("name 2");
    applied(h, h.grid.getViewState());
    await h.settle();
    expect(h.reasons()).toEqual(["query-changed:search"]);
    await h.advance(1000);
    expect(h.adapter.calls).toHaveLength(1);
  });

  it("a view applied by a listener of the first one is not lost", async () => {
    const h = await setup();
    let once = true;
    h.grid.events.sortChange.subscribe(() => {
      if (!once) return;
      once = false;
      applied(h, changed(h, { columns: { widths: { name: 300 } } }));
    });
    applied(h, changed(h, { sort: [{ columnId: "amount", direction: "desc" }] }));
    expect(h.seen.publications).toBeGreaterThan(0);
    expect(h.grid.getSnapshot().columnLayout.widths.name).toBe(300);
    expect(h.grid.getViewState().sort).toHaveLength(1);
  });
});

describe("T-VS-02 nothing is half applied", () => {
  const all = ["name", "state", "amount", "due", "done", "twice"];
  it.each<[string, ViewPatch]>([
    ["no visible column", { columns: { hidden: all } }],
    ["a filter that is none", { filters: { amount: { op: "nope", value: 1 } as never } }],
    ["a slot that is none", { filterSlots: { user: { kind: "and" } as never } }],
  ])("%s: refused, and the grid is as it was", async (_, patch) => {
    const h = await setup();
    const now = () => [h.grid.getViewState(), h.grid.getState(), h.grid.getNormalizedColumns()];
    const before = now();
    const result = h.grid.applyViewState(
      changed(h, {
        computedColumns: [twice],
        sort: [{ columnId: "twice", direction: "desc" }],
        density: { rowHeight: 50 },
        ...patch,
        columns: { widths: { name: 99 }, ...patch.columns },
      }),
    );
    await h.settle();
    expect(result).toMatchObject({ ok: false, error: { kind: "validation" } });
    expect(now()).toEqual(before);
    expect(h.grid.getViewState()).toBe(before[0]);
    expect(h.grid.getNormalizedColumns()).toBe(before[2]);
    expect(h.grid.getSnapshot().viewport.rowHeight).toBe(32);
    expect([h.seen.publications, h.adapter.calls.length]).toEqual([0, 0]);
    expect([h.seen.applied, h.seen.changes]).toEqual([[], []]);
  });

  it('onUnknownRef "error" refuses whatever would be dropped', async () => {
    const h = await setup();
    for (const patch of [
      { sort: [{ columnId: "gone", direction: "asc" }] },
      { filterSlots: { user: eq("gone", 1) } },
      { computedColumns: [{ ...twice, id: "name" }] },
    ] as const) {
      const result = h.grid.applyViewState(changed(h, patch), { onUnknownRef: "error" });
      expect(result).toMatchObject({ ok: false, error: { kind: "validation" } });
    }
    await h.settle();
    expect([h.seen.publications, h.adapter.calls.length, h.seen.applied]).toEqual([0, 0, []]);
  });
});

describe("T-VS-03 the dirty marker says which facets differ", () => {
  it.each(Object.entries(everything))("%s", async (name, value) => {
    const h = await setup();
    const { applied: baseline } = applied(h, h.grid.getViewState());
    const patch = name === "sort" ? { sort: [{ columnId: "name", direction: "asc" }] } : null;
    applied(h, changed(h, (patch ?? { [name]: value }) as ViewPatch));
    const facets = diffViewState(baseline, h.grid.getViewState());
    expect(facets).toContain(name === "columns" ? "widths" : name);
    applied(h, baseline);
    expect(diffViewState(baseline, h.grid.getViewState())).toEqual([]);
  });

  it("ticked values, and the parts of a filter, have no order; the bounds of a range do", () => {
    const view = (filters: ViewState["filters"], user?: FilterExpr<unknown>): ViewState => ({
      version: 1,
      columns: { order: [], widths: {}, hidden: [], pinned: {} },
      sort: [],
      groupBy: [],
      filters,
      ...(user && { filterSlots: { user } }),
    });
    const ticked = (...values: string[]) => view({ s: { op: "in", values } });
    expect(diffViewState(ticked("a", "b"), ticked("b", "a"))).toEqual([]);
    expect(diffViewState(ticked("a", "b"), ticked("a"))).toEqual(["filters"]);
    const range = (from: number, to: number) => view({ s: { op: "between", value: [from, to] } });
    expect(diffViewState(range(1, 2), range(2, 1))).toEqual(["filters"]);
    const both = (kind: "and" | "or", ...children: FilterExpr<unknown>[]) =>
      view({}, { kind, children });
    const [a, b] = [eq("x", 1), eq("y", 2)];
    expect(diffViewState(both("and", a, b), both("and", b, a))).toEqual([]);
    expect(diffViewState(both("and", a, b), both("or", a, b))).toEqual(["filterSlots"]);
  });
});

describe("T-VS-04 a view survives JSON", () => {
  it("dates and numbers that come back as text are no change", async () => {
    const h = await setup();
    const due = new Date("2026-12-05T00:00:00.000Z");
    const { applied: baseline } = applied(
      h,
      changed(h, {
        filters: { amount: { op: "between", value: [10, 50] } },
        filterSlots: { user: eq("due", due) },
      }),
    );
    for (const saved of [JSON.stringify(baseline), encodeViewState(baseline)]) {
      const decoded = decodeViewState(saved);
      if (!decoded.ok) throw new Error(decoded.error.message);
      expect(diffViewState(decoded.value.state, h.grid.getViewState())).toEqual([]);
    }
    // What `encodeViewState` wrote is a date again.
    const decoded = decodeViewState(encodeViewState(baseline));
    expect(decoded.ok && decoded.value.state.filterSlots).toEqual({ user: eq("due", due) });
    const asText = JSON.parse(JSON.stringify(baseline)) as { filters: object };
    asText.filters = { amount: { op: "between", value: ["10", "50"] } };
    expect(diffViewState(asText as unknown as ViewState, h.grid.getViewState())).toEqual([]);
  });

  it("text becomes a number or a boolean again where the column has them", async () => {
    const h = await setup();
    const { applied: view } = applied(
      h,
      changed(h, {
        filters: {
          amount: { op: "in", values: ["10", "20"] },
          done: { op: "eq", value: "true" },
          name: { op: "contains", value: "1" },
        },
      }),
    );
    expect(view.filters).toEqual({
      amount: { op: "in", values: [10, 20] },
      done: { op: "eq", value: true },
      name: { op: "contains", value: "1" },
    });
  });
});

describe("T-VS-05 who changed the view", () => {
  it("user, api and link; one notification for each change", async () => {
    const h = await setup();
    h.grid.setColumnWidth("name", 200);
    applied(h, changed(h, { sort: [{ columnId: "name", direction: "asc" }] }));
    h.grid.applyColumnState({ hidden: ["done"], widths: { name: 90 } }, { origin: "link" });
    h.grid.applyState({ sort: [], columns: { widths: {} } }, { partial: true });
    densityOf(h.grid).setDensity({ rowHeight: 50, headerHeight: 60 });
    h.grid.setFilterSlot("user", eq("done", true) as never);
    expect(h.seen.changes).toEqual([
      { facets: ["widths"], origin: "user" },
      { facets: ["sort"], origin: "api" },
      { facets: ["widths", "hidden"], origin: "link" },
      { facets: ["widths", "sort"], origin: "user" },
      { facets: ["density"], origin: "user" },
      { facets: ["filterSlots"], origin: "user" },
    ]);
  });
});

describe("T-VS-06 what the grid cannot have is reported", () => {
  it("a dropped filter widens the result (E-102), and the rest is applied", async () => {
    const h = await setup();
    const { applied: view, dropped } = applied(
      h,
      changed(h, {
        columns: { widths: { gone: 10, name: 150 } },
        sort: [
          { columnId: "gone", direction: "asc" },
          { columnId: "amount", direction: "desc" },
        ],
        filters: {
          gone: { op: "eq", value: 1 },
          // The boolean column cannot do this.
          done: { op: "contains", value: "x" },
          amount: { op: "gte", value: 50 },
        },
        filterSlots: { user: eq("gone", 1), "quick:x": eq("done", true) },
      }),
    );
    expect(dropped).toEqual([
      { facet: "widths", ref: "gone", widensResult: false },
      { facet: "sort", ref: "gone", widensResult: false },
      { facet: "filters", ref: "gone", widensResult: true },
      { facet: "filters", ref: "done", widensResult: true },
      { facet: "filterSlots", ref: "user", widensResult: true },
    ]);
    expect(h.seen.applied[0]!.dropped).toBe(dropped);
    expect(view).toMatchObject({
      columns: { widths: { name: 150 } },
      sort: [{ columnId: "amount" }],
      filters: { amount: { op: "gte", value: 50 } },
      filterSlots: { "quick:x": eq("done", true) },
    });
    await h.settle();
    expect(h.adapter.calls).toHaveLength(1);
  });

  it("a filter on a computed column that is gone too", async () => {
    const h = await setup();
    const { dropped } = applied(
      h,
      changed(h, { filterSlots: { user: eq("twice", 40) }, columns: { hidden: ["twice"] } }),
    );
    expect(dropped.map((d) => [d.facet, d.ref, d.widensResult])).toEqual([
      ["hidden", "twice", false],
      ["filterSlots", "user", true],
    ]);
  });

  it("without `querySurface` its facets are dropped, not forgotten", async () => {
    const h = await setup({ surface: false });
    const { dropped, applied: view } = applied(
      h,
      changed(h, { computedColumns: [twice], filterSlots: { user: eq("done", true) } }),
    );
    expect(dropped).toEqual([
      { facet: "computedColumns", ref: "twice", widensResult: false },
      { facet: "filterSlots", ref: "user", widensResult: true },
    ]);
    expect(diffViewState(view, h.grid.getViewState())).toEqual([]);
  });

  it("levels that the adapter cannot group by, and a locked column that a view hides", async () => {
    const columnDefs = schema.map((c) => (c.id === "name" ? { ...c, lockVisible: true } : c));
    const h = await setup({
      columnDefs,
      capabilities: { grouping: { enabled: true, maxDepth: 1 } },
    });
    const { dropped } = applied(
      h,
      changed(h, {
        columns: { hidden: ["name", "due"] },
        groupBy: [{ columnId: "state" }, { columnId: "done" }],
      }),
    );
    expect(dropped.map((d) => `${d.facet}:${d.ref}`)).toEqual(["hidden:name", "groupBy:done"]);
    expect(h.grid.getViewState().columns.hidden).toEqual(["due"]);
  });

  it("facets that an option decides are ignored, and are no part of the view", async () => {
    const h = await setup();
    const controlled = densityOf(h.grid).setControlGuard((name) => name === "density");
    const { ignored, applied: view } = applied(
      h,
      changed(h, { density: { rowHeight: 60 }, columns: { labels: { name: "Title" } } }),
    );
    expect(ignored).toEqual(["labels", "density"]);
    expect(view).toEqual(h.grid.getDefaultViewState());
    expect(h.grid.getSnapshot().viewport.rowHeight).not.toBe(60);
    controlled();
  });
});

describe("T-VS-07 columns that the view does not know (E-104)", () => {
  it("are appended in schema order, visible", async () => {
    const h = await setup();
    const { applied: view, dropped } = applied(h, {
      version: 1,
      columns: { order: ["amount", "name"], hidden: ["name"] },
    });
    expect(view.columns.order).toEqual(["amount", "name", "state", "due", "done"]);
    expect(view.columns.hidden).toEqual(["name"]);
    expect(dropped).toEqual([]);
  });

  it("a column whose id is not its field can be sorted and grouped by", async () => {
    const h = await setup();
    h.grid.setSort([{ field: "status", direction: "desc" }]);
    const saved = h.grid.getViewState();
    expect(saved.sort).toEqual([{ columnId: "state", direction: "desc" }]);
    applied(h, h.grid.getDefaultViewState());
    const { dropped } = applied(h, { ...saved, groupBy: [{ columnId: "state" }] });
    expect(dropped).toEqual([]);
    expect(h.grid.getState()).toMatchObject({
      sort: [{ field: "status", direction: "desc" }],
      groupBy: [{ field: "status" }],
    });
    expect(h.grid.applyState(h.grid.getState()).ok).toBe(true);
  });
});

describe("T-VS-08 what is not part of a view", () => {
  it("system columns: they keep their place, width and pin, and no view names them (R-APP-13)", async () => {
    const h = await setup({ columnDefs: [marker, ...schema] });
    h.grid.setColumnWidth("marker", 30);
    h.grid.setColumnPinning("marker", "start");
    expect(h.seen.changes).toEqual([]);
    expect(JSON.stringify([h.grid.getViewState(), h.grid.getDefaultViewState()])).not.toContain(
      "marker",
    );
    const { dropped, applied: view } = applied(h, {
      version: 1,
      columns: { order: ["done", "marker", "name"], hidden: ["marker"], widths: { name: 80 } },
    });
    expect(dropped).toEqual([]);
    expect(view.columns.order).toEqual(["done", "name", "state", "amount", "due"]);
    expect(h.grid.getState().columns).toMatchObject({
      order: ["marker", "done", "name", "state", "amount", "due"],
      widths: { marker: 30, name: 80 },
      pinned: { marker: "start" },
      hidden: [],
    });
    applied(h, h.grid.getDefaultViewState());
    expect(h.grid.getState().columns.widths).toEqual({ marker: 30 });
  });

  it("the scope slot, search, params, quick slots set with persist: false, selection, focus", async () => {
    const h = await setup();
    const start = h.grid.getViewState();
    h.grid.setFilterSlot("scope", eq("status", "done") as never);
    h.grid.setFilterSlot("quick:mine", eq("done", true) as never, { persist: false });
    h.grid.setSearch("name");
    h.grid.setParams({ mode: 2 });
    await h.settle();
    h.grid.setSelection(Sel.fromIds(["r1", "r2"]));
    h.grid.focusCell("r2", "name");
    expect(h.grid.getViewState()).toBe(start);
    applied(h, changed(h, { columns: { widths: { name: 99 } }, filterSlots: {} }));
    expect(Object.keys(h.grid.getFilterSlots())).toEqual(["scope", "quick:mine"]);
    expect(h.grid.getSearch()?.text).toBe("name");
    expect(h.grid.getParams()).toEqual({ mode: 2 });
    expect(h.grid.isRowSelected("r1")).toBe(true);
    expect(h.grid.getSnapshot().focusedCell).toMatchObject({ rowId: "r2" });

    const { dropped } = applied(h, changed(h, { filterSlots: { scope: eq("done", false) } }));
    expect(dropped).toEqual([{ facet: "filterSlots", ref: "scope", widensResult: true }]);
    expect(h.grid.getFilterSlots()).toMatchObject({ scope: eq("status", "done") });
    // Set again without `persist: false` it is one that views keep.
    h.grid.setFilterSlot("quick:mine", eq("done", true) as never);
    expect(h.grid.getViewState().filterSlots).toEqual({ "quick:mine": eq("done", true) });
  });

  it("a new query follows the rule of the selection; a view of the columns leaves it alone", async () => {
    const h = await setup({ selection: scopedSelection({ onQueryChange: { filter: "clear" } }) });
    h.grid.setSelection(Sel.fromIds(["r1"]));
    applied(h, changed(h, { columns: { hidden: ["due"] } }));
    expect(h.grid.isRowSelected("r1")).toBe(true);
    applied(h, changed(h, { filterSlots: { user: eq("done", true) } }));
    expect(h.grid.isRowSelected("r1")).toBe(false);
  });
});

describe('T-VS-09 "auto" widths (R-APP-41)', () => {
  const view = { min: 90, measure: (text: string) => text.length * 10 };
  const widthOf = (h: Harness, id: string) => h.grid.getSnapshot().columnLayout.widths[id];

  it("are measured once from the header and the first rows, and stay `auto` until a resize", async () => {
    const h = await setup({ view: { autoWidth: view } });
    const { applied: baseline } = applied(
      h,
      changed(h, { columns: { widths: { name: "auto", done: "auto", state: 70 } } }),
    );
    expect(h.seen.publications).toBe(1);
    expect([widthOf(h, "name"), widthOf(h, "done"), widthOf(h, "state")]).toEqual([94, 90, 70]);
    expect(baseline.columns.widths).toEqual({ name: "auto", done: "auto", state: 70 });

    h.source.setData(rows.map((r) => ({ ...r, name: `${r.name} is much longer now` })));
    await h.settle();
    h.grid.setColumnVisibility("due", false);
    expect(widthOf(h, "name")).toBe(94);
    h.grid.setColumnVisibility("due", true);
    expect(diffViewState(baseline, h.grid.getViewState())).toEqual([]);
    expect(h.adapter.calls).toEqual([]);

    h.grid.setColumnWidth("name", 130);
    expect(diffViewState(baseline, h.grid.getViewState())).toEqual(["widths"]);
    h.grid.setColumnWidth("name", "auto");
    expect(widthOf(h, "name")).toBe(94);
    expect(diffViewState(baseline, h.grid.getViewState())).toEqual([]);
  });

  it("a formatter of the app that throws does not stop a view", async () => {
    const formatValue = () => {
      throw new Error("no");
    };
    const h = await setup({ columns: [{ id: "name", formatValue }], view: { autoWidth: view } });
    applied(h, changed(h, { columns: { widths: { name: "auto" }, hidden: ["due"] } }));
    expect(widthOf(h, "name")).toBe(90);
    expect(h.grid.getViewState().columns.hidden).toEqual(["due"]);
  });

  it("of the view that the grid opens with wait for its first rows", async () => {
    const saved = { version: 1, columns: { widths: { name: "auto" } } };
    const h = await setup({ view: { initial: saved, autoWidth: view }, enabled: false });
    expect(widthOf(h, "name")).toBe(120);
    h.grid.start();
    await h.settle();
    expect(widthOf(h, "name")).toBe(94);
    expect(h.reasons()).toEqual(["initial"]);
    expect(h.grid.getViewState().columns.widths).toEqual({ name: "auto" });
  });
});

describe("T-VS-15 views of another version (E-103)", () => {
  it("an older one is migrated: the view part of a saved GridState", async () => {
    const h = await setup();
    const { applied: view, dropped } = applied(h, {
      version: 0,
      columns: { order: ["due", "name"], widths: { due: 90 }, hidden: [], pinned: {} },
      sort: [{ field: "amount", direction: "desc" }],
      groupBy: [{ field: "done" }],
      columnFilters: { amount: { op: "gte", value: 30 } },
    });
    expect(dropped).toEqual([]);
    expect(view).toMatchObject({
      version: 1,
      sort: [{ columnId: "amount", direction: "desc" }],
      groupBy: [{ columnId: "done" }],
      filters: { amount: { op: "gte", value: 30 } },
    });
  });

  it("a newer one is an error that says so", async () => {
    const h = await setup();
    const result = h.grid.applyViewState({ ...h.grid.getViewState(), version: 2 });
    expect(result).toMatchObject({ ok: false, error: { kind: "validation" } });
    if (!result.ok) expect(result.error.message).toContain("newer");
  });

  it("garbage never throws, and is never an empty view", async () => {
    const h = await setup();
    const deep = JSON.parse(`${'{"kind":"not","child":'.repeat(3000)}{}${"}".repeat(3000)}`);
    const cyclic: Record<string, unknown> = { version: 1, filterSlots: {} };
    (cyclic.filterSlots as Record<string, unknown>).user = cyclic;
    const thrower = Object.defineProperty({ version: 1 }, "columns", {
      get() {
        throw new Error("no");
      },
    });
    const start = h.grid.getViewState();
    for (const raw of [
      null,
      undefined,
      "",
      "{",
      "[]",
      42,
      [],
      {},
      { version: "1" },
      { version: 1.5 },
      { version: -1 },
      { version: 1, columns: [] },
      { version: 1, sort: {} },
      { version: 0, sort: [null] },
      { version: 1, filterSlots: { user: deep } },
      { version: 1, filterSlots: { user: { kind: "predicate", predicate: { field: 1 } } } },
      { version: 1, filterSlots: { user: { kind: "id-in", ids: "x" } } },
      { version: 1, filters: { amount: { op: "eq", value: { $bmeshBigInt: "x" } } } },
      { version: 1, density: { rowHeight: 40 }, filters: { amount: { op: "eq", value: NaN } } },
      cyclic,
      thrower,
    ]) {
      expect(h.grid.applyViewState(raw)).toMatchObject({
        ok: false,
        error: { kind: "validation" },
      });
    }
    expect(h.grid.getViewState()).toBe(start);
    expect(h.seen.publications).toBe(0);
  });

  it("a column named like a member of Object is a column like any other", async () => {
    const h = await setup();
    const { dropped } = applied(
      h,
      JSON.parse(
        '{"version":1,"columns":{"widths":{"constructor":10}},"filters":{"__proto__":{"op":"eq","value":1}}}',
      ),
    );
    expect(dropped).toEqual([
      { facet: "widths", ref: "constructor", widensResult: false },
      { facet: "filters", ref: "__proto__", widensResult: true },
    ]);
  });
});

describe("T-VS-17 the baseline is `applied` (E-169)", () => {
  it("a view that lacks columns, facets and types is not dirty after it was applied", async () => {
    const h = await setup();
    for (const saved of [
      { version: 1, columns: { order: ["due"], widths: { name: "auto" } } },
      { version: 1, sort: [{ columnId: "amount", direction: "asc" }], filters: {} },
      { version: 1, filters: { amount: { op: "eq", value: "30" }, gone: { op: "isNull" } } },
      { version: 1, expansionDefaults: ["expanded", "expanded"], groupBy: [{ columnId: "state" }] },
      { version: 1, expansionDefaults: ["expanded"] },
      {
        version: 1,
        filters: { name: { op: "contains", value: "" }, amount: { op: "in", values: [] } },
      },
      { version: 1, density: { rowHeight: 40, headerHeight: 36, groupRowHeight: 40 } },
      { version: 1, density: { rowHeight: 32 } },
      { version: 1, computedColumns: [twice], sort: [{ columnId: "twice", direction: "asc" }] },
      changed(h, everything),
    ]) {
      const { applied: baseline } = applied(h, saved);
      expect(diffViewState(baseline, h.grid.getViewState())).toEqual([]);
      await h.settle();
      expect(diffViewState(baseline, h.grid.getViewState())).toEqual([]);
      const stored = decodeViewState(JSON.stringify(baseline));
      expect(stored.ok && diffViewState(stored.value.state, h.grid.getViewState())).toEqual([]);
      // Applied once more it asks for nothing.
      h.reset();
      applied(h, JSON.parse(JSON.stringify(baseline)));
      await h.settle();
      expect([h.seen.publications, h.adapter.calls.length]).toEqual([0, 0]);
    }
  });

  it("a facet that a view leaves out is as the grid was created", async () => {
    const h = await setup({
      surface: { filterSlots: { user: eq("done", true) as never }, computedColumns: [twice] },
    });
    const start = h.grid.getViewState();
    expect(start).toEqual(h.grid.getDefaultViewState());
    applied(h, changed(h, { filterSlots: {}, computedColumns: [], density: { rowHeight: 60 } }));
    expect(h.grid.getFilterSlots()).toEqual({});
    const { applied: view } = applied(h, { version: 1 });
    expect(view).toEqual(start);
    expect(h.grid.getSnapshot().viewport.rowHeight).toBe(32);
    expect(h.grid.resetViewState()).toMatchObject({ ok: true, value: { applied: start } });
  });
});

describe("a view meets what waits", () => {
  it("live changes: a view of the columns leaves them waiting, a new query reads them", async () => {
    const h = await setup({ live: deferredLive({ mode: "defer" }) });
    h.source.setData(rows.map((r) => (r.id === "r1" ? { ...r, name: "New" } : r)));
    await h.settle();
    expect(h.grid.getSnapshot().live).toMatchObject({ stale: true, pendingCount: 1 });
    applied(h, changed(h, { columns: { hidden: ["due"] } }));
    await h.settle();
    expect(h.grid.getSnapshot().live).toMatchObject({ stale: true, pendingCount: 1 });
    expect(h.grid.getRow("r1")!.name).toBe("Name 1");
    h.reset();
    applied(h, changed(h, { sort: [{ columnId: "name", direction: "asc" }] }));
    await h.settle();
    expect(h.adapter.calls).toHaveLength(1);
    expect(h.grid.getSnapshot().live).toMatchObject({ stale: false, pendingCount: 0 });
    expect(h.grid.getRow("r1")!.name).toBe("New");
  });

  it("a view that is taken back before its answer costs what a sort taken back costs (D-P3-35)", async () => {
    const run = async (there: (h: Harness) => void, back: (h: Harness) => void) => {
      const h = await setup();
      there(h);
      h.scheduler.tick();
      back(h);
      await h.settle();
      return [h.reasons(), h.grid.getLoadedRowIds(), h.grid.getSnapshot().queryState.kind];
    };
    const bySetter = await run(
      (h) => h.grid.setSort([{ field: "amount", direction: "desc" }]),
      (h) => h.grid.setSort([]),
    );
    const byView = await run(
      (h) => applied(h, changed(h, { sort: [{ columnId: "amount", direction: "desc" }] })),
      (h) => applied(h, h.grid.getDefaultViewState()),
    );
    expect(byView).toEqual(bySetter);
    expect(byView[1]).toEqual(rows.map((r) => r.id));
  });
});

/** A small seeded generator (mulberry32). */
const random = (seed: number) => {
  let a = seed;
  const next = (): number => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const one = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
  const some = <T>(list: readonly T[]): T[] =>
    list.filter(() => next() < 0.4).sort(() => next() - 0.5);
  return { next, one, some };
};

describe("T-VS-17 whatever the view", () => {
  it.each([1, 2, 3, 4, 5, 6])("seed %i: one step, and never dirty after it", async (seed) => {
    const { next, one, some } = random(seed);
    const h = await setup({ columnDefs: [marker, ...schema] });
    const ids = ["name", "state", "amount", "due", "done", "twice", "marker", "gone"];
    const record = <V>(value: () => V) => Object.fromEntries(some(ids).map((id) => [id, value()]));
    const clause = (columnId: string) => ({ columnId, direction: one(["asc", "desc"] as const) });
    const model = () =>
      one<unknown>([
        { op: "in", values: some(["10", 20, "open", "done", true]) },
        { op: "eq", value: one(["10", 10, "true", "open", ""]) },
        { op: "between", value: [one([0, "10"]), 60] },
        { op: "isNotNull" },
        { op: "contains", value: "1" },
      ]);
    const maybe = <K extends string, V>(key: K, value: () => V) =>
      (next() < 0.5 ? { [key]: value() } : {}) as Partial<Record<K, V>>;
    const randomView = () => ({
      version: 1,
      columns: {
        order: some(ids),
        widths: record(() => one([50, 180, "auto" as const])),
        hidden: some(ids).slice(0, 3),
        pinned: record(() => one(["start", "end"] as const)),
        ...maybe("labels", () => record(() => "Label")),
      },
      ...maybe("computedColumns", () => [twice]),
      sort: some(ids).map(clause),
      groupBy: some(ids).slice(0, 2).map(clause),
      ...maybe("expansionDefaults", () => [one(["collapsed", "expanded"] as const)]),
      filters: record(model),
      ...maybe("filterSlots", () => ({
        [one(["user", "quick:a", "scope"])]: eq(one(["status", "done", "twice", "gone"]), "open"),
      })),
      ...maybe("density", () => ({ rowHeight: one([24, 32, 44]) })),
    });
    const byUser: readonly (() => unknown)[] = [
      () => h.grid.setSort([{ field: "status", direction: "asc" }]),
      () => h.grid.setColumnWidth("name", 77),
      () => h.grid.expandAllGroups(),
      () => h.grid.setSearch(one(["1", ""])),
      () => h.grid.setFilterSlot("scope", eq("done", true) as never),
      () => h.source.setData(rows.slice(0, 5 + Math.floor(next() * 7))),
      () => (one([true, false]) ? h.grid.stop() : h.grid.start()),
    ];
    for (let step = 0; step < 40; step += 1) {
      one(byUser)();
      if (next() < 0.5) await h.settle();
      h.reset();
      const before = h.grid.getViewState();
      const result = h.grid.applyViewState(randomView());
      expect(h.seen.publications).toBeLessThanOrEqual(1);
      expect(h.seen.changes.length).toBeLessThanOrEqual(1);
      expect(h.seen.applied).toHaveLength(result.ok ? 1 : 0);
      if (!result.ok) {
        expect(h.grid.getViewState()).toBe(before);
        expect(h.seen.publications).toBe(0);
        continue;
      }
      const { applied: baseline, dropped } = result.value;
      for (const { facet, widensResult } of dropped) {
        expect(widensResult).toBe(facet === "filters" || facet === "filterSlots");
      }
      expect(JSON.stringify(baseline)).not.toMatch(/"(marker|gone|scope)"/);
      await h.settle();
      expect(h.reasons().filter((r) => r.startsWith("query-changed")).length).toBeLessThan(2);
      expect(diffViewState(baseline, h.grid.getViewState())).toEqual([]);
      h.reset();
      for (const again of [JSON.parse(JSON.stringify(baseline)), encodeViewState(baseline)]) {
        const repeated = h.grid.applyViewState(again);
        expect(repeated).toMatchObject({ ok: true, value: { dropped: [], ignored: [] } });
      }
      await h.settle();
      expect([h.seen.publications, h.adapter.calls.length]).toEqual([0, 0]);
    }
  });
});
