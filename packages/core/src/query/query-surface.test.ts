import { describe, expect, it } from "vitest";
import type { Adapter } from "../adapter/adapter";
import type { AdapterCapabilities } from "../adapter/capabilities";
import type { ComputedColumnRequest, FilterExpr, Query } from "../adapter/query";
import type { ColumnDef } from "../columns/column-def";
import {
  createFetchHarness,
  expectRequests,
  flushMicrotasks,
  type FetchHarness,
} from "../fetch/fetch-determinism.harness";
import { Operator } from "../filtering/operators";
import type { CreateGridOptions } from "../grid/grid-api";
import { computeColumns } from "../in-memory-adapter/compute-columns";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { formatMoney, parseDecimal } from "../values/money";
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
    ...options,
  });
  await h.settle();
  h.adapter.resetCalls();
  return h;
};

const is = (field: "status" | "name" | "ref", value: string): FilterExpr<Row> => ({
  kind: "predicate",
  predicate: { field, op: Operator.Eq, value },
});
const ids = (h: FetchHarness<Row>): readonly string[] => h.grid.getLoadedRowIds();
const lastQuery = (h: FetchHarness<Row>): Query<Row> => h.adapter.calls.at(-1)!.query;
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

  it("T-QS-03 a search or params change drops an all-matching selection", async () => {
    const h = await setup();
    h.grid.selectAllMatching();
    h.grid.setSearch("acme");
    h.grid.flushQuery();
    expect(h.grid.getSnapshot().selection).toMatchObject({ kind: "explicit" });
    h.grid.selectAllMatching();
    h.grid.setParams({ mode: 1 });
    expect(h.grid.getSnapshot().selection).toMatchObject({ kind: "explicit" });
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
