/**
 * INV-5, INV-23: every way in goes through one check. A setter refuses what the adapter, the fields or
 * `groupable` do not allow; a state that is restored and a state that meets another adapter lose that
 * clause, by name, and the rest is sent.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Adapter } from "../adapter/adapter";
import { defaultInMemoryCapabilities, type AdapterCapabilities } from "../adapter/capabilities";
import type { AdapterResult } from "../adapter/errors";
import type { FilterExpr, Query } from "../adapter/query";
import type { ColumnDef } from "../columns/column-def";
import { createGrid } from "../grid/create-grid";
import type { GridWarningEvent } from "../grid/events";
import type { CreateGridOptions, GridApi } from "../grid/grid-api";
import type { ClearableGridStatePatch } from "../grid/grid-state";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { scopedSelection } from "../selection/selection-store";
import { viewState } from "../view-state/view-state-controller";
import { querySurface } from "./query-surface";

interface Row {
  id: string;
  name: string;
  city: string;
  amount: number;
}
const rows: Row[] = [
  { id: "1", name: "b", city: "Rome", amount: 1 },
  { id: "2", name: "a", city: "Oslo", amount: 2 },
  { id: "3", name: "c", city: "Rome", amount: 3 },
];
const columns: readonly ColumnDef<Row>[] = [
  { id: "name", field: "name", type: "string" },
  { id: "city", field: "city", type: "string" },
  { id: "amount", field: "amount", type: "currency" },
];
const getRowId = ({ id }: Row): string => id;
const all = defaultInMemoryCapabilities();

/** A server that counts what it is asked. It has no `local`, and answers whatever it gets. */
const serverWith = (
  capabilities: Partial<AdapterCapabilities> = {},
  schema: readonly ColumnDef<Row>[] = columns,
) => {
  const inner = new InMemoryAdapter<Row>({ rows, columns: schema, getRowId });
  const queries: Query<Row>[] = [];
  const adapter: Adapter<Row> = {
    columns: schema,
    capabilities: { ...all, ...capabilities },
    getRows(query, ctx) {
      queries.push(query);
      return inner.getRows(query, ctx);
    },
  };
  return { adapter, queries };
};

const is = (field: string, value: unknown, op = "eq"): FilterExpr<Row> =>
  ({ kind: "predicate", predicate: { field, op, value } }) as FilterExpr<Row>;
const by = (field: string) => ({ field, direction: "asc" }) as never;
const sum = (field: string, more: object = {}) =>
  ({ field, function: "sum", as: `sum-${field}`, ...more }) as never;

const grids: GridApi<Row>[] = [];
afterEach(() => {
  for (const grid of grids.splice(0)) grid.destroy();
  vi.restoreAllMocks();
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
const open = async (adapter: Adapter<Row>, options: Partial<CreateGridOptions<Row>> = {}) => {
  const grid = createGrid<Row>({
    adapter,
    getRowId,
    enabled: false,
    querySurface: querySurface({ searchDebounceMs: 0 }),
    selection: scopedSelection(),
    viewState: viewState(),
    ...options,
  });
  grids.push(grid);
  const warnings: GridWarningEvent[] = [];
  grid.events.warning.subscribe((event) => warnings.push(event));
  grid.start();
  await settle();
  const said = () =>
    warnings.map((warning) =>
      warning.kind === "column-filter-dropped" ? `${warning.facet}:${warning.columnId}` : warning,
    );
  return { grid, warnings, said };
};

type Patch = ClearableGridStatePatch<Row>;
interface Case {
  readonly what: string;
  /** What the adapter does not declare, and columns that differ. */
  readonly capabilities?: Partial<AdapterCapabilities>;
  readonly schema?: readonly ColumnDef<Row>[];
  readonly state: Patch;
  readonly set: (grid: GridApi<Row>) => AdapterResult<void>;
  readonly dropped: readonly string[];
  /** What the refusal has to name. */
  readonly names: string;
}
const sorting = { enabled: false, multi: false };
const notGroupable = columns.map((c) => (c.id === "city" ? { ...c, groupable: false } : c));

const cases: readonly Case[] = [
  {
    what: "a sort that the adapter does not declare",
    capabilities: { sorting },
    state: { sort: [by("name")] },
    set: (grid) => grid.setSort([by("name")]),
    dropped: ["sort:name"],
    names: "capabilities.sorting.enabled",
  },
  {
    what: "a second sort",
    capabilities: { sorting: { enabled: true, multi: false } },
    state: { sort: [by("name"), by("city")] },
    set: (grid) => grid.setSort([by("name"), by("city")]),
    dropped: ["sort:city"],
    names: "capabilities.sorting.multi",
  },
  {
    what: "nulls first where the adapter says where they are",
    capabilities: { sorting: { enabled: true, multi: true, nulls: "db-default" } },
    state: { sort: [{ field: "name", direction: "asc", nulls: "first" }] },
    set: (grid) => grid.setSort([{ field: "name", direction: "asc", nulls: "first" }]),
    dropped: ["sort:name"],
    names: "capabilities.sorting.nulls",
  },
  {
    what: "a sort by an unknown field",
    state: { sort: [by("ghost"), by("name")] },
    set: (grid) => grid.setSort([by("ghost"), by("name")]),
    dropped: ["sort:ghost"],
    names: "ghost",
  },
  {
    what: "a filter that the adapter does not declare",
    capabilities: { filtering: { enabled: false, operators: [] } },
    state: { filter: is("name", "a") },
    set: (grid) => grid.setFilter(is("name", "a")),
    dropped: ["filter:name"],
    names: "capabilities.filtering",
  },
  {
    what: "a filter with an operator that the adapter does not declare",
    capabilities: { filtering: { enabled: true, operators: ["eq"] } },
    state: { filter: { kind: "not", child: is("name", "a", "contains") } },
    set: (grid) => grid.setFilter({ kind: "not", child: is("name", "a", "contains") }),
    dropped: ["filter:name"],
    names: "capabilities.filtering",
  },
  {
    what: "a filter by an unknown field",
    state: { filter: { kind: "and", children: [is("name", "a"), is("ghost", "a")] } },
    set: (grid) => grid.setFilter({ kind: "and", children: [is("name", "a"), is("ghost", "a")] }),
    dropped: ["filter:ghost"],
    names: "ghost",
  },
  {
    what: "a column filter that the adapter does not declare",
    capabilities: { filtering: { enabled: true, operators: ["eq"] } },
    state: { columnFilters: { name: { op: "contains", value: "a" } } },
    set: (grid) => grid.setColumnFilter("name", { op: "contains", value: "a" }),
    dropped: ["columnFilters:name"],
    names: "capabilities.filtering",
  },
  {
    what: "a filter of an unknown column",
    state: { columnFilters: { ghost: { op: "eq", value: "a" } } },
    set: (grid) => grid.setColumnFilter("ghost", { op: "eq", value: "a" }),
    dropped: ["columnFilters:ghost"],
    names: "ghost",
  },
  {
    what: "a group that the adapter does not declare",
    capabilities: { grouping: { enabled: false } },
    state: { groupBy: [{ field: "city" }] },
    set: (grid) => grid.setGroupBy([{ field: "city" }]),
    dropped: ["groupBy:city"],
    names: "capabilities.grouping.enabled",
  },
  {
    what: "a level too many",
    capabilities: { grouping: { enabled: true, maxDepth: 1 } },
    state: { groupBy: [{ field: "city" }, { field: "name" }] },
    set: (grid) => grid.setGroupBy([{ field: "city" }, { field: "name" }]),
    dropped: ["groupBy:name"],
    names: "capabilities.grouping.maxDepth",
  },
  {
    what: "a group by an unknown field",
    state: { groupBy: [{ field: "ghost" as never }] },
    set: (grid) => grid.setGroupBy([{ field: "ghost" as never }]),
    dropped: ["groupBy:ghost"],
    names: "ghost",
  },
  {
    what: "a group by a column with `groupable: false`",
    schema: notGroupable,
    state: { groupBy: [{ field: "city" }] },
    set: (grid) => grid.setGroupBy([{ field: "city" }]),
    dropped: ["groupBy:city"],
    names: "groupable",
  },
  {
    what: "a group by an amount, which is not groupable by itself",
    schema: columns,
    state: { groupBy: [{ field: "amount" }] },
    set: (grid) => grid.setGroupBy([{ field: "amount" }]),
    dropped: ["groupBy:amount"],
    names: "groupable: true",
  },
  {
    what: "a sum that the adapter does not declare",
    capabilities: { aggregations: { enabled: false, functions: [] } },
    state: { aggregations: [sum("amount")] },
    set: (grid) => grid.setAggregations([sum("amount")]),
    dropped: ["aggregations:amount"],
    names: "capabilities.aggregations.enabled",
  },
  {
    what: "a function that the adapter does not declare",
    capabilities: { aggregations: { enabled: true, functions: ["count"] } },
    state: { aggregations: [sum("amount")] },
    set: (grid) => grid.setAggregations([sum("amount")]),
    dropped: ["aggregations:amount"],
    names: "capabilities.aggregations.functions",
  },
  {
    what: "a sum per currency that the adapter does not declare",
    state: { aggregations: [sum("amount", { by: "city" })] },
    set: (grid) => grid.setAggregations([sum("amount", { by: "city" })]),
    dropped: ["aggregations:amount"],
    names: "capabilities.aggregations.byDimension",
  },
  {
    what: "a sum of an unknown field",
    state: { aggregations: [sum("ghost")] },
    set: (grid) => grid.setAggregations([sum("ghost")]),
    dropped: ["aggregations:ghost"],
    names: "ghost",
  },
];

/** The facets of the clauses that are left. */
const left = ({ sort, filter, groupBy, aggregations }: Query<Row>) => ({
  sort: (sort ?? []).map(({ field }) => field),
  filter,
  groupBy: (groupBy ?? []).map(({ field }) => field),
  aggregations: (aggregations ?? []).length,
});
const expected = ({ state, dropped }: Case) => {
  const has = (facet: string, field: string) => !dropped.includes(`${facet}:${field}`);
  return {
    sort: (state.sort ?? []).map(({ field }) => field).filter((field) => has("sort", field)),
    filter: undefined,
    groupBy: (state.groupBy ?? [])
      .map(({ field }) => field)
      .filter((field) => has("groupBy", field)),
    aggregations: 0,
  };
};

describe("INV-5 one check for every way in", () => {
  it.each(cases)("$what: the setter refuses it, and nothing is sent", async (c) => {
    const { adapter, queries } = serverWith(c.capabilities, c.schema);
    const { grid, warnings } = await open(adapter);
    const before = [grid.getState(), grid.getSnapshot(), queries.length] as const;
    const result = c.set(grid);
    expect(result).toMatchObject({ ok: false, error: { kind: "validation" } });
    expect(result.ok ? "" : result.error.message).toContain(c.names);
    await settle();
    expect(grid.getState()).toEqual(before[0]);
    expect(grid.getSnapshot()).toBe(before[1]);
    expect(queries).toHaveLength(before[2]);
    expect(warnings).toEqual([]);
  });

  it.each(cases)("$what: `initialState` loses it by name", async (c) => {
    const { adapter, queries } = serverWith(c.capabilities, c.schema);
    const base = createGrid<Row>({ adapter: serverWith().adapter, getRowId, enabled: false });
    const { said } = await open(adapter, {
      initialState: { ...base.getState(), ...c.state } as never,
    });
    base.destroy();
    expect(said()).toEqual(c.dropped);
    expect(queries.map(left)).toEqual([expected(c)]);
  });

  it.each(cases)("$what: `applyState` loses it by name", async (c) => {
    const { adapter, queries } = serverWith(c.capabilities, c.schema);
    const { grid, said } = await open(adapter);
    const result = grid.applyState({ ...grid.getState(), ...c.state } as never);
    expect(result.ok).toBe(true);
    await settle();
    expect(said()).toEqual(c.dropped);
    // A state of which nothing is left is no change: no request.
    const rest = expected(c);
    const isRead = rest.sort.length + rest.groupBy.length > 0;
    expect(queries).toHaveLength(isRead ? 2 : 1);
    expect(left(queries.at(-1)!)).toEqual(rest);
  });

  it.each(cases)('$what: `onUnknownRef: "error"` refuses the state', async (c) => {
    const { adapter, queries } = serverWith(c.capabilities, c.schema);
    const { grid, warnings } = await open(adapter);
    const before = grid.getState();
    const result = grid.applyState(c.state, { partial: true, onUnknownRef: "error" });
    expect(result).toMatchObject({ ok: false, error: { kind: "validation" } });
    expect(result.ok ? "" : result.error.message).toContain(c.dropped[0]);
    await settle();
    expect(grid.getState()).toEqual(before);
    expect(warnings).toEqual([]);
    expect(queries).toHaveLength(1);
  });

  it.each(cases)("$what: a new adapter loses it by name", async (c) => {
    // The first one has whatever the state names.
    const ghost = { id: "ghost", field: "ghost", type: "string" } as unknown as ColumnDef<Row>;
    const first = serverWith(
      { aggregations: { ...all.aggregations, byDimension: true } },
      [...columns, ghost].map((column) => ({ ...column, groupable: true })),
    );
    const next = serverWith(c.capabilities, c.schema);
    const { grid, said } = await open(first.adapter);
    expect(grid.applyState(c.state, { partial: true, onUnknownRef: "error" }).ok).toBe(true);
    await settle();
    const asked = first.queries.length;
    expect(grid.setAdapter(next.adapter).ok).toBe(true);
    await settle();
    expect(said()).toEqual(c.dropped);
    expect(first.queries).toHaveLength(asked);
    expect(next.queries.map(left)).toEqual([expected(c)]);
    expect(grid.getSnapshot().queryState.kind).toBe("success");
  });
});

describe("INV-5 slots, search and params", () => {
  const noFilter = { filtering: { enabled: false, operators: [] } };

  it("a slot that does not fit is refused, and lost by name at a swap", async () => {
    const plain = serverWith(noFilter);
    const { grid } = await open(plain.adapter);
    const refused = grid.setFilterSlot("quick:mine", is("name", "a"));
    expect(refused.ok ? "" : refused.error.message).toContain("capabilities.filtering");
    await settle();
    expect(plain.queries).toHaveLength(1);

    const server = serverWith();
    const other = await open(server.adapter);
    expect(other.grid.setFilterSlot("quick:mine", is("name", "a")).ok).toBe(true);
    expect(other.grid.setFilterSlot("quick:city", is("city", "Rome")).ok).toBe(true);
    const next = serverWith(
      {},
      columns.filter(({ id }) => id !== "name"),
    );
    expect(other.grid.setAdapter(next.adapter).ok).toBe(true);
    await settle();
    expect(other.said()).toEqual(["filterSlots:quick:mine"]);
    expect(other.grid.getFilterSlots()).toEqual({ "quick:city": is("city", "Rome") });
    expect(next.queries.map(({ filter }) => filter)).toEqual([is("city", "Rome")]);
  });

  it("a search that no column can have is refused, and lost by name at a swap", async () => {
    const plain = serverWith(noFilter);
    const { grid } = await open(plain.adapter);
    const refused = grid.setSearch("ro");
    expect(refused.ok ? "" : refused.error.message).toContain("capabilities.search");
    await settle();
    expect(plain.queries).toHaveLength(1);

    const other = await open(serverWith().adapter);
    expect(other.grid.setSearch("ro").ok).toBe(true);
    const next = serverWith(noFilter);
    expect(other.grid.setAdapter(next.adapter).ok).toBe(true);
    await settle();
    expect(other.said()).toEqual(["search:ro"]);
    expect(other.grid.getSearch()).toBeUndefined();
    expect(next.queries.map(({ filter }) => filter)).toEqual([undefined]);
  });

  it("params that nobody reads are refused, by the setter and at a swap", async () => {
    const memory = new InMemoryAdapter<Row>({ rows, columns, getRowId });
    const asked = vi.spyOn(memory, "getRows");
    const { grid } = await open(memory);
    expect(grid.setParams({ archived: true })).toMatchObject({
      ok: false,
      error: { kind: "validation" },
    });
    expect(grid.setParams({}).ok).toBe(true);
    await settle();
    expect(asked).toHaveBeenCalledTimes(1);

    // The app says with them which rows there are: a swap to where nobody reads them is refused.
    const other = await open(serverWith().adapter);
    expect(other.grid.setParams({ archived: true }).ok).toBe(true);
    const swapped = other.grid.setAdapter(new InMemoryAdapter({ rows, columns, getRowId }));
    expect(swapped).toMatchObject({ ok: false, error: { kind: "validation" } });
    expect(swapped.ok ? "" : swapped.error.message).toContain("archived");
    expect(other.said()).toEqual([]);
    expect(other.grid.getParams()).toEqual({ archived: true });
  });

  it("a refused swap leaves alone what waits for a debounce", async () => {
    const first = serverWith();
    const { grid } = await open(first.adapter, { filterDebounceMs: 60 });
    grid.setFilterSlot("scope", is("city", "Rome"));
    await settle();
    const asked = first.queries.length;
    grid.setColumnFilter("name", { op: "eq", value: "a" }, { debounce: true });
    expect(grid.setAdapter(serverWith(noFilter).adapter).ok).toBe(false);
    expect(first.queries).toHaveLength(asked);
    await new Promise((resolve) => setTimeout(resolve, 90));
    expect(first.queries).toHaveLength(asked + 1);
  });

  it("a slot of the user in the options is lost by name, one of the app throws", async () => {
    const filterSlots = { "quick:mine": is("ghost", 1), "quick:city": is("city", "Rome") };
    const { grid, said } = await open(serverWith().adapter, {
      querySurface: querySurface({ filterSlots }),
    });
    expect(said()).toEqual(["filterSlots:quick:mine"]);
    expect(Object.keys(grid.getFilterSlots())).toEqual(["quick:city"]);
  });

  it("a saved view keeps that a computed column is `groupable`", async () => {
    const server = () => serverWith({ computedColumns: true }).adapter;
    const band = { id: "band", expression: "b", dataType: "currency", groupable: true } as const;
    const { grid } = await open(server());
    expect(grid.setComputedColumns([{ ...band, groupable: false }]).ok).toBe(true);
    expect(grid.setGroupBy([{ field: "band" as never }]).ok).toBe(false);
    expect(grid.setComputedColumns([band]).ok).toBe(true);
    expect(grid.setGroupBy([{ field: "band" as never }]).ok).toBe(true);
    const saved: unknown = JSON.parse(JSON.stringify(grid.getViewState()));
    const { grid: other } = await open(server());
    expect(other.applyViewState(saved)).toMatchObject({ ok: true, value: { dropped: [] } });
    expect(other.getState().groupBy).toEqual([{ field: "band" }]);
  });

  it("slots and params of the options are the app's own: they throw", () => {
    const make = (surface: object, adapter: Adapter<Row>) => () =>
      createGrid<Row>({ adapter, getRowId, querySurface: querySurface(surface) });
    const { adapter } = serverWith();
    expect(make({ filterSlots: { scope: is("ghost", 1) } }, adapter)).toThrow("ghost");
    const memory = new InMemoryAdapter({ rows, columns, getRowId });
    expect(make({ params: { archived: true } }, memory)).toThrow("params");
  });
});

describe("INV-5 what a dropped clause changes besides", () => {
  it("a restored select-all does not grow when the filter is dropped", async () => {
    const { grid } = await open(serverWith().adapter);
    grid.setFilter(is("name", "a"));
    await settle();
    grid.selectAllMatching();
    const state = grid.getState();
    const { grid: other, said } = await open(
      serverWith({ filtering: { enabled: false, operators: [] } }).adapter,
      { initialState: state },
    );
    expect(said()).toEqual(["filter:name"]);
    expect(other.getSelectionCount().value).toBe(0);
  });

  it("a swap tells the app of the sort and the groups that are gone", async () => {
    const { grid } = await open(serverWith().adapter);
    grid.setSort([by("name")]);
    grid.setGroupBy([{ field: "city" }]);
    await settle();
    const heard: unknown[] = [];
    grid.events.sortChange.subscribe(({ sort, source }) => heard.push([sort, source]));
    grid.events.groupByChange.subscribe(({ groupBy, source }) => heard.push([groupBy, source]));
    grid.setAdapter(serverWith({ sorting, grouping: { enabled: false } }).adapter);
    expect(heard).toEqual([
      [[], "state"],
      [[], "state"],
    ]);
    await settle();
    expect(grid.getSnapshot().rows.map(({ kind }) => kind)).toEqual(["data", "data", "data"]);
  });

  it("a drop that nobody listens to is said on the console", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { adapter } = serverWith({ sorting });
    const grid = createGrid<Row>({ adapter, getRowId });
    grids.push(grid);
    grid.applyState({ sort: [by("name")] }, { partial: true });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain("capabilities.sorting.enabled");
  });

  it("what is no filter at all is lost too, and refused by the setter", async () => {
    const { adapter, queries } = serverWith();
    const { grid, warnings } = await open(adapter);
    const junk = { kind: "junk" } as never;
    expect(grid.setFilter(junk)).toMatchObject({ ok: false, error: { kind: "validation" } });
    expect(warnings).toEqual([]);
    expect(grid.applyState({ filter: junk }, { partial: true }).ok).toBe(true);
    await settle();
    expect(warnings).toMatchObject([{ facet: "filter" }]);
    expect(queries).toHaveLength(1);
  });

  it("the in-memory adapter still groups by any field for a server that it plays", async () => {
    const { adapter } = serverWith({}, columns);
    const server = { ...adapter, columns: columns.map((c) => ({ ...c, groupable: true })) };
    const { grid } = await open(server);
    expect(grid.setGroupBy([{ field: "amount" }]).ok).toBe(true);
    await settle();
    expect(grid.getSnapshot().rows.map(({ kind }) => kind)).toEqual(["group", "group", "group"]);
  });

  it("a saved view names what it loses, and keeps the rest", async () => {
    const { adapter, queries } = serverWith({}, notGroupable);
    const { grid } = await open(adapter);
    const result = grid.applyViewState({
      ...grid.getViewState(),
      groupBy: [{ columnId: "city" }, { columnId: "name" }],
    });
    expect(result.ok && result.value.dropped.map(({ facet, ref }) => `${facet}:${ref}`)).toEqual([
      "groupBy:city",
    ]);
    await settle();
    expect(queries.at(-1)?.groupBy).toEqual([{ field: "name" }]);
  });

  it("offers no operators for a column that a column filter cannot name", async () => {
    const derived: ColumnDef<Row> = {
      id: "initial",
      type: "custom",
      valueGetter: ({ name }) => name[0],
      filterValue: ({ name }) => name[0],
    };
    const { grid } = await open(serverWith({}, [...columns, derived]).adapter);
    expect(grid.getEffectiveFilterOperators("name")).not.toEqual([]);
    expect(grid.getEffectiveFilterOperators("initial")).toEqual([]);
    expect(grid.setColumnFilter("initial", { op: "eq", value: "a" }).ok).toBe(false);
  });
});
