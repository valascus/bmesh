import { describe, expect, it } from "vitest";
import type { Adapter } from "../adapter/adapter";
import type { AdapterCapabilities } from "../adapter/capabilities";
import type { ComputedColumnRequest, FilterExpr, Query } from "../adapter/query";
import type { ColumnDef } from "../columns/column-def";
import {
  createFetchHarness,
  describeReason,
  expectRequests,
  flushMicrotasks,
  type FetchHarness,
} from "../fetch/fetch-determinism.harness";
import { Operator } from "../filtering/operators";
import type { CreateGridOptions } from "../grid/grid-api";
import { toggleGroupSelection } from "../selection/group-selection";
import { materialiseSelection } from "../selection/materialise";
import { Sel } from "../selection/sel";
import { canSelectAllMatching } from "../selection/selection-host";
import { scopedSelection } from "../selection/selection-store";
import { computeColumns } from "../in-memory-adapter/compute-columns";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { formatMoney, parseDecimal } from "../values/money";
import { viewState } from "../view-state/view-state-controller";
import { querySurface, type QuerySurfaceOptions } from "./query-surface";

interface Row {
  id: string;
  name: string;
  ref: string;
  status: string;
  amount: string;
}

const rows: readonly Row[] = [
  { id: "a", name: "Acme", ref: "X-1", status: "open", amount: "10.10" },
  { id: "b", name: "Bolt", ref: "ACME-2", status: "open", amount: "0.20" },
  { id: "c", name: "Core", ref: "X-3", status: "done", amount: "9.00" },
  { id: "d", name: "Dyn", ref: "X-4", status: "done", amount: "100.00" },
];

const columns: readonly ColumnDef<Row>[] = [
  { id: "name", field: "name", type: "string" },
  { id: "ref", field: "ref", type: "string" },
  { id: "status", field: "status", type: "enum", values: ["open", "done"] },
  { id: "amount", field: "amount", type: "currency", currency: "EUR" },
];

/** "amount * 2" in exact minor units (INV-10). */
const evaluate = (column: ComputedColumnRequest, row: Row): unknown => {
  const factor = BigInt(/\* (\d+)$/.exec(column.expression)?.[1] ?? "1");
  if (column.expression.startsWith("upper")) return row.name.toUpperCase();
  const parsed = parseDecimal(row.amount, 2);
  if (!parsed.ok) return null;
  const minor = parsed.value.minor * factor;
  return `${minor / 100n}.${String(minor % 100n).padStart(2, "0")}`;
};

const memory = (o: { columns?: readonly ColumnDef<Row>[] } = {}): InMemoryAdapter<Row> =>
  new InMemoryAdapter<Row>({
    rows,
    columns: o.columns ?? columns,
    getRowId: (r) => r.id,
    computedColumns: computeColumns(evaluate),
  });

/** The in-memory adapter behind a wrapper: a remote adapter as far as the grid knows. */
const remote = (
  capabilities: Partial<AdapterCapabilities> = {},
  schema: readonly ColumnDef<Row>[] = columns,
): Adapter<Row> => {
  const inner = memory({ columns: schema });
  return {
    capabilities: { ...inner.capabilities, ...capabilities },
    columns: inner.columns,
    getRows: (query, ctx) => inner.getRows(query, ctx),
    exportRows: (request, ctx) => inner.exportRows(request, ctx),
  };
};

const withoutSearch = (): Adapter<Row> => {
  const adapter = remote();
  const { search: _search, ...capabilities } = adapter.capabilities;
  return { ...adapter, capabilities };
};

type Setup = Partial<Omit<CreateGridOptions<Row>, "adapter" | "scheduler" | "querySurface">> & {
  surface?: QuerySurfaceOptions<Row>;
};

const setup = async (
  adapter: Adapter<Row> = remote(),
  { surface, ...options }: Setup = {},
): Promise<FetchHarness<Row>> => {
  const h = createFetchHarness<Row>({
    adapter,
    getRowId: (r) => r.id,
    querySurface: querySurface(surface),
    selection: scopedSelection(),
    viewState: viewState(),
    ...options,
  });
  await h.settle();
  h.adapter.resetCalls();
  return h;
};

const is = (
  field: "status" | "name" | "ref" | "shout" | "twice",
  value: string,
): FilterExpr<Row> => ({
  kind: "predicate",
  predicate: { field: field as never, op: Operator.Eq, value },
});
const ids = (h: FetchHarness<Row>): readonly string[] => h.grid.getLoadedRowIds();
const lastQuery = (h: FetchHarness<Row>): Query<Row> => h.adapter.calls.at(-1)!.query;
const reasons = (h: FetchHarness<Row>): readonly string[] =>
  h.adapter.calls.map((c) => describeReason(c.reason));
const requested = (h: FetchHarness<Row>): readonly string[] | undefined =>
  lastQuery(h).computedColumns?.map((c) => c.id);

const twice: ComputedColumnRequest = {
  id: "twice",
  expression: "amount * 2",
  dataType: "currency",
};
const shout: ComputedColumnRequest = { id: "shout", expression: "upper(name)", dataType: "string" };

describe("search", () => {
  it("T-QS-01 typing is one request, 250 ms after the last key", async () => {
    const h = await setup();
    for (const text of ["a", "ac", " acm "]) {
      h.grid.setSearch(text);
      await h.advance(100);
    }
    expectRequests(h.adapter, { rows: 0 });
    expect(h.grid.getSearch()?.text).toBe("acm");
    await h.advance(149);
    expectRequests(h.adapter, { rows: 0 });
    await h.advance(1);
    expect(lastQuery(h).search).toEqual({
      text: "acm",
      fields: ["name", "ref"],
      mode: "contains",
    });
    expect(lastQuery(h).filter).toBeUndefined();
    expectRequests(h.adapter, { rows: 1, reasons: ["query-changed:search"] });
    expect(ids(h)).toEqual(["a", "b"]);
  });

  it("T-QS-01 an adapter in memory is searched at once", async () => {
    const h = await setup(remote(), { surface: { searchDebounceMs: 0 } });
    h.grid.setSearch("acme");
    await h.settle();
    expectRequests(h.adapter, { rows: 1 });

    const adapter = memory();
    const { createGrid } = await import("../grid/create-grid");
    const { createManualScheduler } = await import("../testing/manual-scheduler");
    const scheduler = createManualScheduler();
    const grid = createGrid<Row>({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      querySurface: querySurface(),
    });
    grid.setSearch("bolt");
    for (let i = 0; i < 5; i += 1) {
      scheduler.tick();
      await flushMicrotasks();
    }
    expect(grid.getLoadedRowIds()).toEqual(["b"]);
    grid.destroy();
  });

  it("T-QS-01 E-145 spaces, the same text and a change undone in time ask for nothing", async () => {
    const h = await setup();
    h.grid.setSearch("   ");
    await h.advance(250);
    expectRequests(h.adapter, { rows: 0 });
    h.grid.setSearch("acme");
    h.grid.setSearch("");
    await h.advance(250);
    expectRequests(h.adapter, { rows: 0 });
    h.grid.setSearch("acme");
    await h.advance(250);
    h.adapter.resetCalls();
    h.grid.setSearch(" acme ");
    await h.advance(250);
    expectRequests(h.adapter, { rows: 0 });
  });

  it("T-QS-01 flushQuery sends the text now, and only once", async () => {
    const h = await setup();
    h.grid.setSearch("acme");
    h.grid.flushQuery();
    await h.settle();
    expectRequests(h.adapter, { rows: 1, reasons: ["query-changed:search"] });
    await h.advance(250);
    expectRequests(h.adapter, { rows: 0 });
  });

  it("T-QS-01 a search set before start is part of the first request", async () => {
    const h = await setup(remote(), { enabled: false });
    h.grid.setSearch("acme");
    h.grid.start();
    await h.settle();
    await h.advance(250);
    expect(lastQuery(h).search?.text).toBe("acme");
    expectRequests(h.adapter, { rows: 1 });
  });

  it("T-QS-01 clearing a search before its answer shows the rows from the cache", async () => {
    let hold = false;
    const inner = remote();
    const h = await setup({
      ...inner,
      getRows: (query, ctx) => (hold ? new Promise(() => {}) : inner.getRows(query, ctx)),
    });
    hold = true;
    h.grid.setSearch("acme");
    await h.advance(250);
    expectRequests(h.adapter, { rows: 1 });
    h.grid.setSearch("");
    await h.advance(250);
    expectRequests(h.adapter, { rows: 0 });
    expect(ids(h)).toEqual(["a", "b", "c", "d"]);
    expect(h.grid.getSnapshot().queryState.kind).toBe("success");
  });

  it("T-QS-02 without a search of its own, the adapter gets contains filters", async () => {
    const h = await setup(withoutSearch());
    h.grid.setFilterSlot("user", is("status", "open"));
    h.grid.setSearch("X-");
    h.grid.flushQuery();
    await h.settle();
    const contains = (field: "name" | "ref"): FilterExpr<Row> => ({
      kind: "predicate",
      predicate: { field, op: Operator.Contains, value: "X-" },
    });
    const { search, filter } = lastQuery(h);
    expect(search).toBeUndefined();
    expect(filter).toEqual({
      kind: "and",
      children: [
        is("status", "open"),
        { kind: "or", children: [contains("name"), contains("ref")] },
      ],
    });
    expect(h.grid.getEffectiveFilter()).toEqual(filter);
    expect(h.grid.getFilterSlots()).toEqual({ user: is("status", "open") });
    expectRequests(h.adapter, { rows: 1, reasons: ["query-changed:filter,search"] });
    expect(ids(h)).toEqual(["a"]);

    h.grid.setSearch("ACME");
    h.grid.flushQuery();
    await h.settle();
    // The filter slots did not change: only the search did.
    expectRequests(h.adapter, { rows: 1, reasons: ["query-changed:search"] });
  });

  it("T-QS-02 a search that no column can answer is refused", async () => {
    const adapter = withoutSearch();
    const h = await setup({
      ...adapter,
      capabilities: {
        ...adapter.capabilities,
        filtering: { enabled: true, operators: [Operator.Eq] },
      },
    });
    const result = h.grid.setSearch("acme");
    expect(result).toMatchObject({ ok: false, error: { kind: "validation" } });
    expect(h.grid.getSearch()).toBeUndefined();
    await h.advance(250);
    expectRequests(h.adapter, { rows: 0 });
  });

  it("T-QS-03 the search is in no saved state, and applying one keeps it", async () => {
    const h = await setup();
    const saved = h.grid.getState();
    h.grid.setSearch("acme");
    h.grid.flushQuery();
    await h.settle();
    expect(JSON.stringify([h.grid.getState(), h.grid.getViewState()])).not.toContain("acme");
    h.adapter.resetCalls();
    h.grid.applyState({ ...saved, sort: [{ field: "name", direction: "desc" }] });
    await h.settle();
    expect(lastQuery(h).search?.text).toBe("acme");
    expectRequests(h.adapter, { rows: 1, reasons: ["query-changed:sort"] });
    expect(ids(h)).toEqual(["b", "a"]);
  });

  it("a column's serverKey is what a remote adapter searches; actions and money are not", async () => {
    const h = await setup(
      remote({ search: { fields: "any" } }, [
        { id: "label", type: "custom", valueGetter: (r) => r.name, serverKey: "name" },
        { id: "local", type: "custom", valueGetter: (r) => r.ref },
        ...columns.slice(1),
      ]),
    );
    h.grid.setSearch("acme");
    expect(h.grid.getSearch()?.fields).toEqual(["name", "ref"]);
  });
});

describe("filter slots", () => {
  it("T-QS-04 slots and column filters are ANDed; undefined clears one", async () => {
    const h = await setup();
    h.grid.setFilterSlot("scope", is("status", "open"));
    h.grid.setFilterSlot("quick:acme", is("name", "Acme"));
    h.grid.setColumnFilter("ref", { op: "contains", value: "X" });
    await h.settle();
    expectRequests(h.adapter, { rows: 1, reasons: ["query-changed:filter"] });
    expect(ids(h)).toEqual(["a"]);
    h.grid.setFilterSlot("quick:acme", undefined);
    h.grid.clearAllColumnFilters();
    await h.settle();
    expect(ids(h)).toEqual(["a", "b"]);
    expect(h.grid.getEffectiveFilter()).toEqual(is("status", "open"));
    expect(h.grid.getFilterSlots()).toEqual({ scope: is("status", "open") });
  });

  it("T-QS-04 view and search have their own setters, and an unknown field is refused", async () => {
    const h = await setup();
    const refused = { ok: false, error: { kind: "validation" } };
    expect(h.grid.setFilterSlot("view", is("status", "open"))).toMatchObject(refused);
    expect(h.grid.setFilterSlot("search", is("status", "open"))).toMatchObject(refused);
    const unknown = is("nope" as "status", "x");
    expect(h.grid.setFilterSlot("user", unknown)).toMatchObject(refused);
    expect(h.grid.validateFilter(unknown)).toMatchObject(refused);
    expect(h.grid.validateFilter(is("status", "open"))).toMatchObject({ ok: true });
    await h.settle();
    expectRequests(h.adapter, { rows: 0 });
  });

  it("T-QS-04 a slot with the filter of another one asks for nothing, and its listeners hear", async () => {
    const h = await setup();
    h.grid.setFilterSlot("user", is("status", "open"));
    await h.settle();
    h.adapter.resetCalls();
    let heard = 0;
    h.grid.subscribe(() => (heard += 1));
    const warnings: string[] = [];
    h.grid.diagnostics.subscribeWarnings((w) => warnings.push(w.kind));
    h.grid.setFilterSlot("quick:open", is("status", "open"));
    expect(Object.keys(h.grid.getFilterSlots())).toEqual(["user", "quick:open"]);
    await h.settle();
    expect(heard).toBe(1);
    expect(warnings).toEqual(["no-op-query-change"]);
    expectRequests(h.adapter, { rows: 0 });
  });

  it("T-QS-04 validateFilter refuses what setFilterSlot refuses", async () => {
    const h = await setup();
    const predicate = (op: Operator, value?: unknown): FilterExpr<Row> => ({
      kind: "predicate",
      predicate: { field: "name", op, ...(value === undefined ? {} : { value }) },
    });
    const refusals: FilterExpr<Row>[] = [
      { kind: "and", children: [] },
      predicate(Operator.Eq),
      predicate(Operator.In, "open"),
      predicate(Operator.Eq, new Date(Number.NaN)),
    ];
    for (const filter of refusals) {
      expect(h.grid.validateFilter(filter)).toMatchObject({ ok: false });
      expect(h.grid.setFilterSlot("user", filter)).toMatchObject({ ok: false });
    }
  });

  it("T-QS-05 params are a facet of their own, not a filter", async () => {
    const h = await setup();
    h.grid.setParams({ mode: 2, nested: { b: 1, a: [1] } });
    await h.settle();
    expect(lastQuery(h)).toMatchObject({ params: { mode: 2, nested: { b: 1, a: [1] } } });
    expect(lastQuery(h).filter).toBeUndefined();
    expect(h.grid.getParams()).toEqual({ mode: 2, nested: { b: 1, a: [1] } });
    expectRequests(h.adapter, { rows: 1, reasons: ["query-changed:params"] });
    h.grid.setParams({ nested: { a: [1], b: 1 }, mode: 2 });
    await h.settle();
    expectRequests(h.adapter, { rows: 0 });
    h.grid.setParams({});
    await h.settle();
    expect(h.grid.getParams()).toBeUndefined();
    expectRequests(h.adapter, { rows: 1 });
    expect(h.grid.setParams({ bad: (() => 1) as never })).toMatchObject({ ok: false });
  });

  it("T-QS-06 several facets in one turn are one request", async () => {
    const h = await setup();
    h.grid.setSearch("acme"); // waits, and is taken along by the immediate changes
    h.grid.setFilterSlot("user", is("status", "open"));
    h.grid.setFilterSlot("quick:x", is("ref", "X-1"));
    h.grid.setParams({ mode: 1 });
    h.grid.setSort([{ field: "name", direction: "asc" }]);
    await h.settle();
    await h.advance(250);
    expectRequests(h.adapter, { rows: 1, reasons: ["query-changed:filter,params,search,sort"] });
    expect(ids(h)).toEqual(["a"]);
  });

  it("T-QS-06 a filter editor waits; the same filter again asks for nothing", async () => {
    const h = await setup();
    h.grid.setFilterSlot("user", is("status", "open"), { debounce: true });
    await h.advance(149);
    expectRequests(h.adapter, { rows: 0 });
    await h.advance(1);
    expectRequests(h.adapter, { rows: 1 });
    h.grid.setFilterSlot("user", is("status", "open"));
    await h.settle();
    expectRequests(h.adapter, { rows: 0 });
  });

  it("slots, params and computed columns can be given at creation", async () => {
    const h = createFetchHarness<Row>({
      adapter: remote(),
      getRowId: (r) => r.id,
      columns: [{ id: "twice", header: "Twice" }],
      querySurface: querySurface({
        filterSlots: { scope: is("status", "open") },
        params: { mode: 1 },
        computedColumns: [twice],
      }),
    });
    await h.settle();
    expect(lastQuery(h)).toMatchObject({
      filter: is("status", "open"),
      params: { mode: 1 },
      computedColumns: [twice],
    });
    expectRequests(h.adapter, { rows: 1, reasons: ["initial"] });
  });
});

describe("computed columns", () => {
  it("T-QS-10 a new computed column is one request, and its values sort as money", async () => {
    const h = await setup();
    expect(h.grid.setComputedColumns([{ ...twice, header: "Twice" }])).toMatchObject({ ok: true });
    await h.settle();
    expect(lastQuery(h).computedColumns).toEqual([twice]);
    expectRequests(h.adapter, { rows: 1, reasons: ["query-changed:computedColumns"] });
    expect(h.grid.getCellValue("a", "twice")).toBe("20.20");
    expect(
      h.grid
        .getSnapshot()
        .columnLayout.visibleMain.some((c) => c.kind === "schema" && c.column.header === "Twice"),
    ).toBe(true);
    h.grid.setSort([{ field: "twice" as never, direction: "asc" }]);
    await h.settle();
    expect(ids(h)).toEqual(["b", "c", "a", "d"]);
    expect(formatMoney(h.grid.getCellValue("d", "twice") as string, { currency: "EUR" })).toBe(
      "200.00",
    );
  });

  it("T-QS-10 visible or referenced is requested; showing asks once, hiding never", async () => {
    const h = await setup(remote(), { surface: { computedColumns: [twice, shout] } });
    h.grid.setColumnVisibility("shout", false);
    await h.settle();
    expectRequests(h.adapter, { rows: 0 });
    // The set shrinks with the next change of the query.
    h.grid.setSort([{ field: "name", direction: "desc" }]);
    await h.settle();
    expect(requested(h)).toEqual(["twice"]);
    h.adapter.resetCalls();
    h.grid.setColumnVisibility("shout", true);
    await h.settle();
    expect(requested(h)).toEqual(["shout", "twice"]);
    expectRequests(h.adapter, { rows: 1, reasons: ["query-changed:computedColumns"] });

    h.grid.setColumnVisibility("shout", false);
    h.grid.setFilterSlot("user", {
      kind: "predicate",
      predicate: { field: "shout" as never, op: Operator.Eq, value: "ACME" },
    });
    await h.settle();
    expect(requested(h)).toEqual(["shout", "twice"]);
    expect(ids(h)).toEqual(["a"]);
    // Shown while it is already requested: nothing new to ask for.
    h.adapter.resetCalls();
    h.grid.setColumnVisibility("shout", true);
    await h.settle();
    expectRequests(h.adapter, { rows: 0 });
  });

  it("T-QS-10 equal definitions change nothing; a changed expression is one request", async () => {
    const h = await setup(remote(), { surface: { computedColumns: [twice] } });
    const before = h.grid.getNormalizedColumns();
    h.grid.setComputedColumns([{ ...twice }]);
    await h.settle();
    expectRequests(h.adapter, { rows: 0 });
    expect(h.grid.getNormalizedColumns()).toBe(before);
    h.grid.setComputedColumns([{ ...twice, expression: "amount * 3" }]);
    await h.settle();
    expectRequests(h.adapter, { rows: 1 });
    expect(h.grid.getCellValue("a", "twice")).toBe("30.30");
  });

  it("T-QS-10 a definition in use cannot be removed, and a plain column cannot be replaced", async () => {
    const h = await setup(remote(), { surface: { computedColumns: [twice, shout] } });
    const refused = { ok: false, error: { kind: "validation" } };
    h.grid.setSort([{ field: "twice" as never, direction: "asc" }]);
    h.grid.setFilterSlot("user", {
      kind: "predicate",
      predicate: { field: "shout" as never, op: Operator.Neq, value: "ACME" },
    });
    await h.settle();
    h.adapter.resetCalls();
    expect(h.grid.setComputedColumns([shout])).toMatchObject(refused);
    expect(h.grid.setComputedColumns([twice])).toMatchObject(refused);
    expect(h.grid.setComputedColumns([twice, shout, { ...shout, id: "name" }])).toMatchObject(
      refused,
    );
    expect(h.grid.setComputedColumns([twice, shout, shout])).toMatchObject(refused);
    await h.settle();
    expectRequests(h.adapter, { rows: 0 });
    expect(h.grid.getNormalizedColumns().map((c) => c.id)).toContain("shout");
    expect(h.grid.getCellValue("b", "twice")).toBe("0.40");
  });

  it("T-QS-10 a filter on a field without a column does not keep them from changing", async () => {
    const h = await setup(remote(), { surface: { computedColumns: [twice, shout] } });
    h.grid.setFilter(is("serverOnly" as "status", "x"));
    expect(h.grid.setComputedColumns([twice])).toMatchObject({ ok: true });
  });

  it("T-QS-10 an adapter that cannot compute refuses them", async () => {
    const h = await setup(remote({ computedColumns: false }));
    expect(h.grid.setComputedColumns([twice])).toMatchObject({
      ok: false,
      error: { kind: "validation" },
    });
  });

  it("T-QS-10 the export has the search, the slots and the computed columns", async () => {
    const h = await setup(remote(), { surface: { computedColumns: [twice] } });
    h.grid.setSearch("acme");
    const result = await h.grid.exportData({ format: "csv" });
    expect(result.ok && String(result.value.content).trim().split(/\r?\n/)).toEqual([
      "name,ref,status,amount,twice",
      "Acme,X-1,open,10.10,20.20",
      "Bolt,ACME-2,open,0.20,0.40",
    ]);
  });

  it("T-QS-10 live changes of the in-memory rows carry the computed value", async () => {
    const adapter = memory();
    const { createGrid } = await import("../grid/create-grid");
    const { createManualScheduler } = await import("../testing/manual-scheduler");
    const scheduler = createManualScheduler();
    const grid = createGrid<Row>({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      querySurface: querySurface({ computedColumns: [twice] }),
    });
    const settle = async (): Promise<void> => {
      for (let i = 0; i < 5; i += 1) {
        scheduler.tick();
        await flushMicrotasks();
      }
    };
    await settle();
    adapter.setData(rows.map((r) => (r.id === "a" ? { ...r, amount: "1.00" } : r)));
    await settle();
    expect(grid.getCellValue("a", "twice")).toBe("2.00");
    expect(grid.getCellValue("a", "amount")).toBe("1.00");
    expect(grid.getCellValue("b", "twice")).toBe("0.40");
    grid.destroy();
  });

  it("an adapter swap keeps the slots, the search and the computed columns, or is refused", async () => {
    const h = await setup(remote(), { surface: { computedColumns: [twice] } });
    h.grid.setFilterSlot("user", is("status", "open"));
    h.grid.setSearch("acme");
    h.grid.flushQuery();
    await h.settle();
    const { calls } = h.adapter;
    const count = calls.length;
    expect(h.grid.setAdapter(remote({ computedColumns: false }))).toMatchObject({ ok: false });
    expect(h.adapter.calls.length).toBe(count);

    const seen: Query<Row>[] = [];
    const next = withoutSearch();
    expect(
      h.grid.setAdapter({
        ...next,
        getRows: (query, ctx) => {
          seen.push(query);
          return next.getRows(query, ctx);
        },
      }),
    ).toMatchObject({ ok: true });
    await h.settle();
    expect(seen).toHaveLength(1);
    expect(seen[0]?.search).toBeUndefined();
    expect(seen[0]?.computedColumns).toEqual([twice]);
    expect(h.grid.getSearch()?.text).toBe("acme");
  });
});

describe("T-QS-14 hide and show during a search", () => {
  it("E-175 a searchable column stays searched: no request", async () => {
    const h = await setup();
    h.grid.setSearch("acme");
    h.grid.flushQuery();
    await h.settle();
    h.adapter.resetCalls();
    h.grid.setColumnVisibility("ref", false);
    await h.settle();
    h.grid.setColumnVisibility("ref", true);
    await h.settle();
    expectRequests(h.adapter, { rows: 0 });
    expect(ids(h)).toEqual(["a", "b"]);
  });

  it("E-175 a computed column that is hidden stays searched until the query changes", async () => {
    const h = await setup(remote(), { surface: { computedColumns: [shout] } });
    h.grid.setSearch("ACME");
    h.grid.flushQuery();
    await h.settle();
    expect(lastQuery(h).search?.fields).toEqual(["name", "ref", "shout"]);
    h.adapter.resetCalls();
    h.grid.setColumnVisibility("shout", false);
    await h.settle();
    h.grid.setColumnVisibility("shout", true);
    await h.settle();
    h.grid.setColumnVisibility("shout", false);
    await h.settle();
    expectRequests(h.adapter, { rows: 0 });
    h.grid.setSearch("bolt");
    h.grid.flushQuery();
    await h.settle();
    expect(lastQuery(h).search?.fields).toEqual(["name", "ref"]);
    expect(lastQuery(h).computedColumns).toBeUndefined();
  });

  it("E-175 hiding a column does not send a search that still waits", async () => {
    const h = await setup();
    h.grid.setSearch("acme");
    h.grid.setColumnVisibility("ref", false);
    await h.settle();
    expectRequests(h.adapter, { rows: 0 });
  });
});

describe("grouped views", () => {
  it("the search and the computed columns reach the rows of a group", async () => {
    const h = await setup(remote(), { surface: { computedColumns: [twice] } });
    h.grid.setGroupBy([{ field: "status" }]);
    h.grid.setSearch("acme");
    h.grid.flushQuery();
    await h.settle();
    h.adapter.resetCalls();
    h.grid.expandAllGroups();
    await h.settle();
    expect(lastQuery(h)).toMatchObject({ search: { text: "acme" }, computedColumns: [twice] });
    expect(ids(h)).toEqual(["a", "b"]);
  });
});

describe("a grid without the option", () => {
  it("refuses the setters and has nothing set", async () => {
    const h = createFetchHarness<Row>({ adapter: remote(), getRowId: (r) => r.id });
    await h.settle();
    h.adapter.resetCalls();
    const refused = { ok: false, error: { kind: "validation" } };
    expect(h.grid.setSearch("x")).toMatchObject(refused);
    expect(h.grid.setFilterSlot("user", undefined)).toMatchObject(refused);
    expect(h.grid.setParams({})).toMatchObject(refused);
    expect(h.grid.setComputedColumns([])).toMatchObject(refused);
    expect(h.grid.getSearch()).toBeUndefined();
    expect(h.grid.getParams()).toBeUndefined();
    expect(h.grid.getFilterSlots()).toEqual({});
    await h.settle();
    expectRequests(h.adapter, { rows: 0 });
  });
});

describe("T-QS-17 what happens while a search waits", () => {
  const cases: [string, (h: FetchHarness<Row>) => unknown, number][] = [
    ["sort", (h) => h.grid.setSort([{ field: "name", direction: "asc" }]), 1],
    ["filter", (h) => h.grid.setFilter(is("status", "open")), 1],
    ["params", (h) => h.grid.setParams({ m: 1 }), 1],
    ["applyState", (h) => h.grid.applyState(h.grid.getState()), 1],
    [
      "applyViewState",
      (h) =>
        h.grid.applyViewState({
          ...h.grid.getViewState(),
          sort: [{ columnId: "name", direction: "desc" }] as never,
        }),
      1,
    ],
    ["getEffectiveFilter", (h) => h.grid.getEffectiveFilter(), 1],
  ];
  for (const [name, act, count] of cases) {
    it(`${name}: ${count} request with the search, and no late one`, async () => {
      const h = await setup();
      h.grid.setSearch("acme");
      act(h);
      await h.settle();
      await h.advance(1000);
      expect(reasons(h)).toHaveLength(count);
      expect(lastQuery(h).search?.text).toBe("acme");
    });
  }
  for (const mode of ["revalidate", "reset"] as const) {
    it(`refresh (${mode}): one request, with the search`, async () => {
      const h = await setup();
      h.grid.setSearch("acme");
      h.grid.refresh({ mode });
      await h.settle();
      await h.advance(1000);
      expect(reasons(h)).toHaveLength(1);
      expect(lastQuery(h).search?.text).toBe("acme");
      expect(ids(h)).toEqual(["a", "b"]);
    });
  }
  it("stop and start: one request, with the search", async () => {
    const h = await setup();
    h.grid.setSearch("acme");
    h.grid.stop();
    await h.advance(1000);
    expect(reasons(h)).toEqual([]);
    h.grid.start();
    await h.settle();
    await h.advance(1000);
    expect(reasons(h)).toHaveLength(1);
    expect(lastQuery(h).search?.text).toBe("acme");
  });
  it("destroy: nothing", async () => {
    const h = await setup();
    h.grid.setSearch("acme");
    h.grid.destroy();
    await h.advance(1000);
    expect(reasons(h)).toEqual([]);
    expect(h.grid.setSearch("acme")).toMatchObject({ ok: false, error: { kind: "lifecycle" } });
    expect(h.grid.setComputedColumns([twice])).toMatchObject({ ok: false });
  });
  it("setAdapter: nothing to the old adapter, one to the new", async () => {
    const h = await setup();
    h.grid.setSearch("acme");
    const seen: Query<Row>[] = [];
    const next = remote();
    h.grid.setAdapter({ ...next, getRows: (q, c) => (seen.push(q), next.getRows(q, c)) });
    await h.settle();
    await h.advance(1000);
    expect(reasons(h)).toEqual([]);
    expect(seen.map((q) => q.search?.text)).toEqual(["acme"]);
  });
});

describe("T-QS-18 an equal value is no change", () => {
  it("no request, no notification and the same objects", async () => {
    const h = await setup(remote(), { surface: { computedColumns: [{ ...twice, header: "2x" }] } });
    const params = { mode: 1, nested: { a: [1] } };
    h.grid.setFilterSlot("user", is("status", "open"));
    h.grid.setParams(params);
    h.grid.setSearch("acme");
    h.grid.flushQuery();
    await h.settle();
    h.adapter.resetCalls();
    const read = () => [
      h.grid.getFilterSlots(),
      h.grid.getParams(),
      h.grid.getSearch(),
      h.grid.getEffectiveFilter(),
      h.grid.getNormalizedColumns(),
      h.grid.getSnapshot(),
    ];
    const before = read();
    let heard = 0;
    h.grid.subscribe(() => (heard += 1));
    h.grid.setFilterSlot("user", is("status", "open"));
    h.grid.setFilterSlot("quick:none", undefined);
    h.grid.setParams({ nested: { a: [1] }, mode: 1 });
    h.grid.setSearch(" acme ");
    h.grid.setComputedColumns([{ ...twice, header: "2x" }]);
    h.grid.flushQuery();
    await h.advance(1000);
    expect(heard).toBe(0);
    read().forEach((value, i) => expect(value).toBe(before[i]));
    // Another facet changes: what did not change keeps its identity.
    h.grid.setSort([{ field: "name", direction: "asc" }]);
    await h.settle();
    read()
      .slice(0, 5)
      .forEach((value, i) => expect(value).toBe(before[i]));
    expect(reasons(h)).toEqual(["query-changed:sort"]);
  });

  it("the computed columns of the adapter itself, set again, are no change", async () => {
    const own = { ...shout, field: "shout", type: "string", header: "Loud" } as const;
    const { expression, ...column } = own;
    const schema = [
      ...columns,
      { ...column, source: { kind: "computed", expression } } as unknown as ColumnDef<Row>,
    ];
    const h = await setup(remote({}, schema));
    const before = h.grid.getNormalizedColumns();
    let heard = 0;
    h.grid.subscribe(() => (heard += 1));
    h.grid.setComputedColumns([{ ...shout, header: "Loud" }]);
    await h.settle();
    expect({ heard, requests: reasons(h) }).toEqual({ heard: 0, requests: [] });
    expect(h.grid.getNormalizedColumns()).toBe(before);
  });

  it("other capitals are the same search only where the adapter says so", async () => {
    for (const ignoresCase of [true, false]) {
      const h = await setup(remote({ search: { fields: "any", ignoresCase } }));
      h.grid.setSearch("acme");
      await h.advance(250);
      h.grid.setSearch("ACME");
      await h.advance(250);
      expect(reasons(h)).toHaveLength(ignoresCase ? 1 : 2);
    }
  });

  it("params and definitions changed in place do not leak into the query", async () => {
    const h = await setup();
    const params = { mode: 1, nested: { a: 1 } };
    const definition = { ...twice };
    h.grid.setParams(params);
    h.grid.setComputedColumns([definition]);
    await h.settle();
    params.nested.a = 2;
    definition.expression = "amount * 9";
    h.grid.refresh();
    await h.settle();
    expect(lastQuery(h)).toMatchObject({
      params: { mode: 1, nested: { a: 1 } },
      computedColumns: [twice],
    });
    // The changed object is a change when it is set again.
    h.grid.setParams(params);
    h.grid.setComputedColumns([definition]);
    await h.settle();
    expect(lastQuery(h)).toMatchObject({
      params: { nested: { a: 2 } },
      computedColumns: [{ expression: "amount * 9" }],
    });
  });
});

describe("T-QS-19 a selection stands for no row that a search or params hide", () => {
  const refused = { ok: false, error: { kind: "validation" } };
  type H = FetchHarness<Row>;
  const search = async (h: H, text: string): Promise<void> => {
    h.grid.setSearch(text);
    h.grid.flushQuery();
    await h.settle();
  };
  const described = (h: H): boolean => Sel.needsMaterialisation(h.grid.getSelection());
  const ticked = (h: H): string[] => [...h.grid.getSelection().include.keys()].sort();
  const narrowed = (h: H): unknown[] => {
    const seen: unknown[] = [];
    h.grid.events.selectionNarrowed.subscribe((event) => seen.push(event));
    return seen;
  };
  /** What an action gets: read from the adapter, not from the selection. */
  const acted = async (h: H): Promise<string[] | string> => {
    const result = await materialiseSelection(h.grid, { limit: 10 });
    return result.status === "ready" ? result.rows.map((row) => row.id).sort() : result.status;
  };
  /** The two ways the rows on screen depend on more than the filter. */
  const ways: [string, (h: H) => Promise<void>, (h: H) => Promise<void>][] = [
    ["a search", (h) => search(h, "acme"), (h) => search(h, "")],
    [
      "params",
      async (h) => {
        h.grid.setParams({ mode: 1 });
        await h.settle();
      },
      async (h) => {
        h.grid.setParams({});
        await h.settle();
      },
    ],
  ];

  it.each(ways)("select-all and whole groups are refused during %s", async (_name, on, off) => {
    const h = await setup();
    const all = h.grid.getSelection();
    await on(h);
    expect(h.grid.selectAllMatching()).toMatchObject(refused);
    expect(h.grid.setSelection(Sel.selectAll(all))).toMatchObject(refused);
    expect(canSelectAllMatching(h.grid)).toMatchObject(refused);
    h.grid.setGroupBy([{ field: "status" }]);
    await h.settle();
    const group = h.grid.getSnapshot().rows.find((row) => row.kind === "group")!;
    expect(toggleGroupSelection(h.grid, group.rowId)).toMatchObject(refused);
    expect([described(h), ticked(h)]).toEqual([false, []]);
    h.grid.setGroupBy([]);
    await off(h);
    expect(canSelectAllMatching(h.grid)).toMatchObject({ ok: true });
    expect(h.grid.selectAllMatching()).toMatchObject({ ok: true });
  });

  it("a search that still waits counts", async () => {
    const h = await setup();
    h.grid.setSearch("acme");
    expect(canSelectAllMatching(h.grid)).toMatchObject(refused);
    expect(h.grid.selectAllMatching()).toMatchObject(refused);
    expect(described(h)).toBe(false);
  });

  it.each(
    ways.flatMap(([name, on]) =>
      (["follow", "narrow", "clear", "clear-if-described"] as const).map(
        (mode) => [mode, name, on] as const,
      ),
    ),
  )("with the policy `%s` %s after a select-all ends it", async (mode, _name, on) => {
    const h = await setup(remote(), { selection: scopedSelection({ onQueryChange: mode }) });
    h.grid.selectAllMatching();
    h.grid.deselectRows(["a"]);
    const seen = narrowed(h);
    await on(h);
    expect([described(h), ticked(h)]).toEqual([false, []]);
    expect(h.grid.isRowSelected("b")).toBe(false);
    expect(seen).toHaveLength(1);
    expect(await acted(h)).toEqual([]);
  });

  it("ticked rows stay ticked, are counted, and reach an action and an export, shown or not", async () => {
    const h = await setup(remote(), { selection: scopedSelection({ onQueryChange: "follow" }) });
    h.grid.selectRows(["c"]);
    await search(h, "acme");
    h.grid.selectRows(["a"]);
    expect([ids(h), ticked(h)]).toEqual([
      ["a", "b"],
      ["a", "c"],
    ]);
    expect(h.grid.getSelectionCount()).toEqual({ value: 2, precision: "exact" });
    expect(await acted(h)).toEqual(["a", "c"]);
    const csv = await h.grid.exportData({ format: "csv", scope: "selection" });
    expect(csv.ok && String(csv.value.content)).toMatch(/Acme[^]*Core/);
  });

  it("a row that params hide is not taken for a deleted one", async () => {
    // The mode shows open rows only, as a server does with a parameter of its own.
    const inner = remote();
    const h = await setup({
      ...inner,
      getRows: (query, ctx) =>
        inner.getRows(
          query.params?.mode === "open"
            ? {
                ...query,
                filter: {
                  kind: "and",
                  children: [is("status", "open"), ...(query.filter ? [query.filter] : [])],
                },
              }
            : query,
          ctx,
        ),
    });
    h.grid.selectRows(["a", "c", "gone"]);
    h.grid.setParams({ mode: "open" });
    await h.settle();
    const pruned: string[] = [];
    h.grid.events.selectionPruned.subscribe((event) => pruned.push(...event.ids));
    expect(await acted(h)).toEqual(["a", "c"]);
    expect(pruned).toEqual(["gone"]);
  });

  it("rows for an action have their computed columns", async () => {
    const h = await setup(remote(), { surface: { computedColumns: [twice] } });
    h.grid.selectRows(["a"]);
    const one = await materialiseSelection(h.grid, { limit: 10 });
    h.grid.setFilterSlot("user", is("twice", "20.20"));
    await h.settle();
    h.grid.selectAllMatching();
    const all = await materialiseSelection(h.grid, { limit: 10 });
    for (const result of [one, all]) {
      expect(result).toMatchObject({ status: "ready", rows: [{ id: "a", twice: "20.20" }] });
    }
  });

  it("a saved select-all is not restored into a search or under params, and the grid says why", async () => {
    const h = await setup();
    h.grid.selectAllMatching();
    const saved = h.grid.getState();
    await search(h, "acme");
    h.grid.selectRows(["a"]);
    const seen = narrowed(h);
    expect(h.grid.applyState(saved)).toMatchObject({ ok: true });
    expect([described(h), ticked(h)]).toEqual([false, []]);
    expect(seen).toEqual([{ dropped: ["base"], reason: "search-or-params" }]);

    const adapter = Object.assign(remote(), { sourceId: "s" });
    const first = await setup(adapter);
    first.grid.selectAllMatching();
    const state = first.grid.getState();
    const again = await setup(adapter, { initialState: state });
    expect(described(again)).toBe(true);
    const params = await setup(adapter, { initialState: state, surface: { params: { m: 1 } } });
    expect(described(params)).toBe(false);
  });

  it("a search in the filter is in the scope and in the export", async () => {
    const h = await setup(withoutSearch());
    h.grid.setSearch("X-");
    expect(h.grid.selectAllMatching()).toMatchObject({ ok: true });
    expect(h.grid.getSelection().scope.filter).toEqual(h.grid.getEffectiveFilter());
    expect(await acted(h)).toEqual(["a", "c", "d"]);
    const result = await h.grid.exportData({ format: "csv", scope: "selection" });
    expect(result.ok && String(result.value.content).trim().split(/\r?\n/)).toHaveLength(4);
  });

  it("another expression for a filtered column is another filter, one for an unfiltered column is not", async () => {
    const h = await setup(remote(), { surface: { computedColumns: [twice, shout] } });
    h.grid.setFilterSlot("user", is("twice", "20.20"));
    h.grid.selectAllMatching();
    h.grid.setComputedColumns([twice, { ...shout, expression: "upper(name) " }]);
    expect(described(h)).toBe(true);
    h.grid.setComputedColumns([{ ...twice, expression: "amount * 101" }, shout]);
    await h.settle();
    expect(ids(h)).toEqual(["b"]);
    expect(described(h)).toBe(false);
  });
});

describe("T-QS-20 a computed column in use", () => {
  const own = (extra: object): ColumnDef<Row> =>
    ({ source: { kind: "computed", expression: "amount * 2" }, ...extra }) as never;

  it("hidden and grouped, sorted or aggregated by, it is requested", async () => {
    const uses: [string, (h: FetchHarness<Row>) => unknown][] = [
      ["groupBy", (h) => h.grid.setGroupBy([{ field: "shout" as never }])],
      ["sort", (h) => h.grid.setSort([{ field: "shout" as never, direction: "asc" }])],
      [
        "aggregation",
        (h) => {
          h.grid.setGroupBy([{ field: "status" }]);
          h.grid.setAggregations([{ function: "count", as: "n", by: "shout" }]);
        },
      ],
    ];
    for (const [name, use] of uses) {
      const h = await setup(remote(), { surface: { computedColumns: [twice, shout] } });
      h.grid.setColumnVisibility("shout", false);
      h.grid.setColumnVisibility("twice", false);
      use(h);
      await h.settle();
      expect([name, requested(h)]).toEqual([name, ["shout"]]);
      expect(h.grid.getSnapshot().queryState.kind).toBe("success");
    }
  });

  it("hidden and filtered by its field, it is requested, also with a serverKey", async () => {
    const seen: Query<Row>[] = [];
    const inner = remote({}, [
      ...columns,
      own({ id: "loudId", field: "loud", serverKey: "loud_srv", type: "string" }),
    ]);
    const h = await setup({
      ...inner,
      getRows: (query, ctx) => {
        seen.push(query);
        return inner.getRows(query, ctx);
      },
    });
    h.grid.setColumnVisibility("loudId", false);
    h.grid.setFilter({
      kind: "predicate",
      predicate: { field: "loud" as never, op: Operator.IsNotNull },
    });
    await h.settle();
    expect(seen.at(-1)?.computedColumns?.map((c) => c.id)).toEqual(["loudId"]);
    expect(ids(h)).toEqual(["a", "b", "c", "d"]);
  });

  it("the dimension of an aggregation cannot be removed", async () => {
    const h = await setup(remote(), { surface: { computedColumns: [shout] } });
    h.grid.setAggregations([{ function: "count", as: "n", by: "shout" }]);
    expect(h.grid.setComputedColumns([])).toMatchObject({ ok: false });
    h.grid.setAggregations([]);
    expect(h.grid.setComputedColumns([])).toMatchObject({ ok: true });
  });

  it("its filter is never dropped: a type that cannot have the filter is refused", async () => {
    const contains = {
      kind: "predicate",
      predicate: { field: "shout" as never, op: Operator.Contains, value: "BOLT" },
    } as const;
    const filters: ((h: FetchHarness<Row>) => unknown)[] = [
      (h) => h.grid.setColumnFilter("shout", { op: "contains", value: "BOLT" }),
      (h) => h.grid.setFilterSlot("user", contains),
      (h) => h.grid.setFilter(contains),
    ];
    for (const filter of filters) {
      const h = await setup(remote(), { surface: { computedColumns: [shout] } });
      filter(h);
      await h.settle();
      expect(ids(h)).toEqual(["b"]);
      const number = { id: "shout", expression: "amount * 1", dataType: "currency" } as const;
      expect(h.grid.setComputedColumns([number])).toMatchObject({
        ok: false,
        error: { kind: "validation" },
      });
      await h.settle();
      expect(ids(h)).toEqual(["b"]);
      expect(h.grid.getEffectiveFilter()).toBeDefined();
    }
  });

  it("a new expression replaces what the adapter's own column computes in the browser", async () => {
    const h = await setup(
      remote({}, [
        ...columns,
        own({
          id: "twice",
          type: "currency",
          valueGetter: (r: Row) => evaluate(twice, r),
          sortValue: () => 0,
        }),
      ]),
    );
    expect(h.grid.getCellValue("a", "twice")).toBe("20.20");
    h.grid.setComputedColumns([{ ...twice, expression: "amount * 3" }]);
    h.grid.setSort([{ field: "twice" as never, direction: "asc" }]);
    await h.settle();
    expect(h.grid.getCellValue("a", "twice")).toBe("30.30");
    expect(ids(h)).toEqual(["b", "c", "a", "d"]);
  });

  it("hidden, it leaves the query only with rows that are fetched for another reason", async () => {
    const h = await setup(remote(), { surface: { computedColumns: [twice, shout] } });
    h.grid.setColumnVisibility("shout", false);
    // A flat grid fetches no rows for these.
    h.grid.setAggregations([{ function: "count", as: "n" }]);
    h.grid.setSearch("acme");
    h.grid.setSearch("");
    await h.advance(1000);
    expect(reasons(h)).toEqual([]);
  });

  it("hidden as the only searched column, it goes on being searched", async () => {
    const h = await setup(remote({}, columns.slice(2)), { surface: { computedColumns: [shout] } });
    h.grid.setSearch("ACME");
    h.grid.flushQuery();
    await h.settle();
    h.grid.setColumnVisibility("shout", false);
    expect(h.grid.setSort([{ field: "amount", direction: "asc" }])).toMatchObject({ ok: true });
    await h.settle();
    expect(lastQuery(h).search?.fields).toEqual(["shout"]);
    expect(ids(h)).toEqual(["a"]);
  });

  it("a state that hides it and changes the query asks without it", async () => {
    const h = await setup(remote(), { surface: { computedColumns: [twice, shout] } });
    const state = h.grid.getState();
    h.grid.applyState({
      ...state,
      columns: { ...state.columns, hidden: ["shout"] },
      sort: [{ field: "name", direction: "desc" }],
    });
    await h.settle();
    expect(requested(h)).toEqual(["twice"]);
    expectRequests(h.adapter, { rows: 1 });
    h.grid.applyState(state);
    await h.settle();
    expect(requested(h)).toEqual(["shout", "twice"]);
    expectRequests(h.adapter, { rows: 1 });
  });

  it("an adapter swap resolves the search for the new adapter", async () => {
    const schema = [
      ...columns.slice(1),
      { id: "label", type: "custom", valueGetter: (r: Row) => r.name } as ColumnDef<Row>,
    ];
    const h = await setup(remote({}, schema));
    h.grid.setSearch("acme");
    h.grid.flushQuery();
    await h.settle();
    // Only the browser knows `label`: a remote adapter cannot search it, one in memory can.
    expect(h.grid.getSearch()?.fields).toEqual(["ref"]);
    h.grid.setAdapter(memory({ columns: schema }));
    expect(h.grid.getSearch()?.fields).toEqual(["ref", "label"]);
    await h.settle();
    expect(ids(h)).toEqual(["a", "b"]);
  });

  it("hidden, an export of the loaded rows leaves it out", async () => {
    const h = await setup(remote(), { surface: { computedColumns: [twice, shout] } });
    h.grid.setColumnVisibility("shout", false);
    h.grid.setSort([{ field: "name", direction: "asc" }]);
    await h.settle();
    for (const scope of ["loaded", "all-filtered"] as const) {
      const result = await h.grid.exportData({ format: "csv", scope });
      expect(result.ok && String(result.value.content).split(/\r?\n/)[0]).toBe(
        "name,ref,status,amount,twice",
      );
    }
  });
});
