/** INV-5, INV-2: what the review of "the way in is checked" found. */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Adapter } from "../adapter/adapter";
import { defaultInMemoryCapabilities, type AdapterCapabilities } from "../adapter/capabilities";
import type { FilterExpr, Query } from "../adapter/query";
import type { ColumnDef } from "../columns/column-def";
import { createGrid } from "../grid/create-grid";
import type { CreateGridOptions, GridApi } from "../grid/grid-api";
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
const noFilter = { filtering: { enabled: false, operators: [] } };

/** A server that keeps what it is asked, and answers with every row. */
const serverWith = (
  capabilities: Partial<AdapterCapabilities> = {},
  schema: readonly ColumnDef<Row>[] = columns,
) => {
  const queries: Query<Row>[] = [];
  const adapter: Adapter<Row> = {
    columns: schema,
    capabilities: { ...all, ...capabilities },
    getRows(query) {
      queries.push(query);
      return Promise.resolve({ ok: true, value: { kind: "flat", rows, totalCount: 3 } });
    },
  };
  return { adapter, queries };
};
const is = (field: string, value: unknown, op = "eq"): FilterExpr<Row> =>
  ({ kind: "predicate", predicate: { field, op, value } }) as FilterExpr<Row>;

const grids: GridApi<Row>[] = [];
afterEach(() => {
  for (const grid of grids.splice(0)) grid.destroy();
  vi.restoreAllMocks();
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
const make = (adapter: Adapter<Row>, options: Partial<CreateGridOptions<Row>> = {}) => {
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
  const said: string[] = [];
  grid.events.warning.subscribe((event) => {
    if (event.kind === "column-filter-dropped") said.push(`${event.facet}:${event.columnId}`);
  });
  return { grid, said };
};
const open = async (...args: Parameters<typeof make>) => {
  const made = make(...args);
  made.grid.start();
  await settle();
  return made;
};

describe("INV-5 the app's own part of the query is never dropped", () => {
  const scope = is("city", "Rome");

  it.each([
    ["the adapter does not filter", serverWith(noFilter)],
    [
      "the operator is not declared",
      serverWith({ filtering: { enabled: true, operators: ["in"] } }),
    ],
    [
      "the column is gone",
      serverWith(
        {},
        columns.filter(({ id }) => id !== "city"),
      ),
    ],
  ])("a swap is refused for the slot `scope`: %s", async (_, next) => {
    const first = serverWith();
    const { grid } = await open(first.adapter);
    expect(grid.setFilterSlot("scope", scope).ok).toBe(true);
    await settle();
    const before = [grid.getSnapshot(), first.queries.length] as const;
    const result = grid.setAdapter(next.adapter);
    await settle();
    // More rows than the app allows would be asked for.
    expect(next.queries.map(({ filter }) => filter)).toEqual([]);
    expect(result).toMatchObject({ ok: false, error: { kind: "validation" } });
    expect(grid.getFilterSlots()).toEqual({ scope });
    expect(grid.getSnapshot()).toBe(before[0]);
    expect(first.queries).toHaveLength(before[1]);
  });

  it("a swap is refused for `params`, which say which rows there are", async () => {
    const { grid } = await open(serverWith().adapter);
    expect(grid.setParams({ tenant: 7 }).ok).toBe(true);
    await settle();
    const memory = new InMemoryAdapter({ rows, columns, getRowId });
    const asked = vi.spyOn(memory, "getRows");
    const result = grid.setAdapter(memory);
    await settle();
    expect(asked).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, error: { kind: "validation" } });
    expect(grid.getParams()).toEqual({ tenant: 7 });
  });

  it("a state, a view and a patch keep the slot `scope` and the params", async () => {
    const { adapter, queries } = serverWith();
    const { grid } = await open(adapter);
    grid.setFilterSlot("scope", scope);
    grid.setParams({ tenant: 7 });
    await settle();
    const fresh = make(serverWith().adapter).grid;
    const sort = [{ field: "name", direction: "asc" }] as const;
    expect(grid.applyState({ ...fresh.getState(), sort }).ok).toBe(true);
    await settle();
    expect(queries.at(-1)).toMatchObject({ filter: scope, params: { tenant: 7 }, sort });
    expect(grid.applyState({ sort: [], filter: is("ghost", 1) }, { partial: true }).ok).toBe(true);
    await settle();
    expect(queries.at(-1)).toMatchObject({ filter: scope, params: { tenant: 7 }, sort: [] });
    expect(
      grid.applyViewState({
        ...fresh.getViewState(),
        sort: [{ columnId: "name", direction: "asc" }],
      }).ok,
    ).toBe(true);
    await settle();
    expect(queries.at(-1)).toMatchObject({ filter: scope, params: { tenant: 7 }, sort });
  });

  it("a view that takes away the computed column of the slot `scope` is refused", async () => {
    const { adapter, queries } = serverWith({ computedColumns: true });
    const surface = querySurface<Row>({
      searchDebounceMs: 0,
      computedColumns: [{ id: "band", expression: "b", dataType: "string" }],
    });
    const { grid } = await open(adapter, { querySurface: surface });
    const own = is("band", "x");
    expect(grid.setFilterSlot("scope", own).ok).toBe(true);
    await settle();
    const count = queries.length;
    const result = grid.applyViewState({ ...grid.getViewState(), computedColumns: [] });
    await settle();
    expect(result.ok).toBe(false);
    expect(grid.getFilterSlots()).toEqual({ scope: own });
    expect(queries).toHaveLength(count);
  });
});

describe("INV-5 what was asked for before", () => {
  const keyed = columns.map((c) => (c.id === "name" ? { ...c, serverKey: "customer_name" } : c));
  const filter = is("customer_name", "a");

  it("a filter by the server key of a column with a field is sent, as a sort by it is", async () => {
    const { adapter, queries } = serverWith({}, keyed);
    const { grid } = await open(adapter);
    expect(grid.setSort([{ field: "customer_name" as never, direction: "asc" }]).ok).toBe(true);
    expect(grid.setFilter(filter)).toEqual({ ok: true, value: undefined });
    await settle();
    expect(queries.at(-1)?.filter).toEqual(filter);
  });

  it("a saved state keeps that filter", async () => {
    const { adapter, queries } = serverWith({}, keyed);
    const { grid, said } = await open(adapter);
    grid.applyState({ filter }, { partial: true });
    await settle();
    expect(said).toEqual([]);
    expect(queries.at(-1)?.filter).toEqual(filter);
  });

  it.each([
    ["the type of the column", "gte", columns],
    [
      "its `filterOperators`, which the filter editor offers",
      "startsWith",
      columns.map((c) => (c.id === "name" ? { ...c, filterOperators: ["eq"] as const } : c)),
    ],
  ])("an operator that the server declares is not refused by %s", async (_, op, schema) => {
    const { adapter, queries } = serverWith({}, schema);
    const { grid, said } = await open(adapter);
    const own = is("name", "b", op);
    grid.applyState({ filter: own }, { partial: true });
    await settle();
    expect(said).toEqual([]);
    expect(queries.at(-1)?.filter).toEqual(own);
    expect(grid.setFilter(own).ok).toBe(true);
  });

  it("a computed column of the adapter without a field is sorted by its id, as it is filtered", async () => {
    const band = {
      id: "band",
      type: "custom",
      source: { kind: "computed", expression: "b" },
    } as ColumnDef<Row>;
    const { adapter, queries } = serverWith({ computedColumns: true }, [...columns, band]);
    const { grid } = await open(adapter);
    expect(grid.setFilter(is("band", "a")).ok).toBe(true);
    const sort = [{ field: "band" as never, direction: "asc" }] as const;
    expect(grid.setSort(sort)).toEqual({ ok: true, value: undefined });
    await settle();
    expect(queries.at(-1)?.sort).toEqual(sort);
  });

  it.each(["currency", "custom"] as const)(
    "a computed column (%s) given at run time can be made one to group by",
    async (dataType) => {
      const { adapter } = serverWith({ computedColumns: true });
      const { grid } = await open(adapter);
      const def = { id: "band", expression: "b", dataType, groupable: true };
      expect(grid.setComputedColumns([def]).ok).toBe(true);
      expect(grid.setGroupBy([{ field: "band" as never }])).toEqual({ ok: true, value: undefined });
    },
  );
});

describe("INV-5 every loss is said", () => {
  const initialState = (): never =>
    ({ ...make(serverWith().adapter).grid.getState(), filter: is("ghost", 1) }) as never;
  const patch = { sort: [{ field: "name", direction: "asc" }] } as const;

  it("a patch before the start does not hide what `initialState` lost", async () => {
    const { grid, said } = make(serverWith().adapter, { initialState: initialState() });
    expect(grid.applyState(patch, { partial: true }).ok).toBe(true);
    grid.start();
    await settle();
    expect(said).toEqual(["filter:ghost"]);
  });

  it("nor does the default view that the grid opens with", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { said } = await open(serverWith().adapter, {
      initialState: initialState(),
      viewState: viewState({ defaults: { sort: [{ columnId: "name", direction: "asc" }] } }),
    });
    const lines = [...said, ...error.mock.calls.flat(), ...warn.mock.calls.flat()].map(String);
    expect(lines.filter((line) => line.includes("ghost"))).toHaveLength(1);
  });
});

describe("INV-5 a swap that drops a group", () => {
  it("does not keep the open groups of the levels before", async () => {
    const play = (schema: readonly ColumnDef<Row>[]) =>
      new InMemoryAdapter<Row>({ rows, columns: schema, getRowId });
    const { grid } = await open(play(columns));
    grid.setGroupBy([{ field: "city" }, { field: "name" }]);
    await settle();
    const first = grid.getSnapshot().rows.find(({ kind }) => kind === "group") as never as {
      group: { id: string };
    };
    expect(grid.toggleGroup(first.group.id).ok).toBe(true);
    await settle();
    expect(grid.getState().expandedGroups).toHaveLength(1);
    const next = columns.map((c) => (c.id === "city" ? { ...c, groupable: false } : c));
    expect(grid.setAdapter(play(next)).ok).toBe(true);
    await settle();
    expect(grid.getState().groupBy).toEqual([{ field: "name" }]);
    expect(grid.getState().expandedGroups).toEqual([]);
  });
});

describe("INV-2 no state throws", () => {
  it.each([
    { kind: "and" },
    { kind: "or", children: [null] },
    { kind: "not" },
    { kind: "predicate" },
  ])("%j is lost by name", async (filter) => {
    const { adapter } = serverWith();
    const { grid, said } = await open(adapter);
    expect(() => grid.applyState({ filter: filter as never }, { partial: true })).not.toThrow();
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/^filter:/);
  });
});

describe("INV-1 a swap while something waits or is under way", () => {
  it("sends one request, with what waited", async () => {
    const first = serverWith();
    const next = serverWith({ sorting: { enabled: false, multi: false } });
    const { grid } = await open(first.adapter, { filterDebounceMs: 60 });
    grid.setSort([{ field: "name", direction: "asc" }]);
    grid.setColumnFilter("name", { op: "eq", value: "a" }, { debounce: true });
    const asked = first.queries.length;
    grid.setAdapter(next.adapter);
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(first.queries).toHaveLength(asked);
    expect(next.queries).toHaveLength(1);
    expect(next.queries[0]).toMatchObject({ sort: [], filter: is("name", "a") });
    expect(grid.getSnapshot().queryState.kind).toBe("success");
  });
});
