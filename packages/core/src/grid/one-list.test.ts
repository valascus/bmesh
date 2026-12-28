/**
 * One list of columns for the adapter and the grid (ADR-0008, note of 2026-12-28): a schema fact may be
 * said again, not said otherwise. An adapter and its columns are swapped in one step, and a grid starts
 * with a part of a state.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Adapter } from "../adapter/adapter";
import type { Query } from "../adapter/query";
import type { ColumnDef } from "../columns/column-def";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { scopedSelection } from "../selection/selection-store";
import type { ColumnOverlay } from "./column-overlay";
import { normalizeColumns } from "./column-normalization";
import { createGrid } from "./create-grid";
import type { CreateGridOptions, GridApi } from "./grid-api";
import type { InitialGridState } from "./grid-state";

interface Row {
  id: string;
  a: string;
  b: string;
  status: string;
}
const rowsOf = (mark: string): Row[] =>
  [1, 2, 3].map((n) => ({ id: `${mark}${n}`, a: `${mark}a${n}`, b: `${n}`, status: "open" }));
const getRowId = ({ id }: Row): string => id;

const A: ColumnDef<Row> = { id: "a", field: "a", type: "string" };
const B: ColumnDef<Row> = { id: "b", field: "b", type: "string" };
const STATUS: ColumnDef<Row> = {
  id: "status",
  field: "status",
  type: "enum",
  values: ["open", "closed"],
  filterOperators: ["eq", "in"],
  filterValue: (row) => row.status,
};

/** An adapter that says how often it was asked. */
const source = (mark: string, columns: readonly ColumnDef<Row>[]) => {
  const inner = new InMemoryAdapter<Row>({ rows: rowsOf(mark), columns, getRowId });
  const queries: Query<Row>[] = [];
  const adapter: Adapter<Row> = {
    columns,
    capabilities: inner.capabilities,
    getRows(query, ctx) {
      queries.push(query);
      return inner.getRows(query, ctx);
    },
  };
  return { adapter, queries };
};

const grids: GridApi<Row>[] = [];
afterEach(() => {
  for (const grid of grids.splice(0)) grid.destroy();
  vi.restoreAllMocks();
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
const open = async (options: Omit<CreateGridOptions<Row>, "getRowId">) => {
  const grid = createGrid<Row>({ getRowId, ...options });
  grids.push(grid);
  await settle();
  return grid;
};
const ids = (grid: GridApi<Row>) => grid.getLoadedRows().map(getRowId);
const messageOf = (schema: readonly ColumnDef<Row>[], overlays: readonly object[]) => {
  const result = normalizeColumns<Row>({ schema, overlays: overlays as ColumnOverlay<Row>[] });
  return result.ok ? undefined : result.error.message;
};

describe("a schema fact that the grid is told again", () => {
  it("is accepted when it is equal: the same list for both, and a copy of it", () => {
    const actions: ColumnDef<Row> = { id: "act", type: "actions", actions: [] };
    const twice: ColumnDef<Row> = { id: "twice", type: "custom", valueGetter: (row) => row.a };
    const list = [A, B, STATUS, actions, twice];
    expect(messageOf(list, list)).toBeUndefined();
    // As a component makes it anew on each render: other arrays, other functions.
    const copy = list.map((column) => ({
      ...column,
      ...("values" in column && { values: [...column.values] }),
      ...(column.filterOperators && { filterOperators: [...column.filterOperators] }),
      ...(column.filterValue && { filterValue: (row: Row) => row.status }),
      ...(column.valueGetter && { valueGetter: (row: Row) => row.a }),
    }));
    expect(messageOf(list, copy)).toBeUndefined();
  });

  it.each([
    ["field", { field: "b" }],
    ["type", { type: "number" }],
    ["filterOperators", { filterOperators: ["eq"] }],
  ])("is refused by name when `%s` is another one", (fact, more) => {
    const message = messageOf([A, STATUS], [{ ...STATUS, ...more }]);
    expect(message).toContain('"status"');
    expect(message).toContain(`"${fact}"`);
  });

  it.each([
    ["values", { values: ["open"] }],
    ["currency", { currency: "EUR" }],
    ["timeZone", { timeZone: "UTC" }],
    ["serverKey", { serverKey: "state" }],
    ["groupable", { groupable: false }],
    ["editable", { editable: true }],
    ["valueGetter", { valueGetter: () => "other" }],
  ])("another `%s` is ignored as ever, and development says so once", async (fact, more) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const overlays = [{ ...STATUS, ...more }] as ColumnOverlay<Row>[];
    const grid = await open({ adapter: source("x", [A, STATUS]).adapter, columns: overlays });
    expect(grid.setColumnOverlays([...overlays]).ok).toBe(true);
    expect(grid.setAdapter(source("y", [A, STATUS]).adapter).ok).toBe(true);
    await settle();
    expect(ids(grid)).toEqual(["y1", "y2", "y3"]);
    expect(grid.getCellValue("y1", "status")).toBe("open");
    expect(warn.mock.calls.map(([text]) => String(text))).toEqual([
      expect.stringMatching(new RegExp(`"${fact}" of column "status"`)),
    ]);
  });

  it("a `valueGetter` beside a field in the definition is ignored too, and said", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const both = { ...A, valueGetter: () => "other" };
    const grid = await open({ adapter: source("x", [both, B]).adapter, columns: [both] });
    expect(grid.getCellValue("x1", "a")).toBe("xa1");
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("says that a column with a field is not in the adapter", () => {
    expect(messageOf([A], [A, B])).toContain('"b"');
  });

  it("overlays without facts stay as they are", async () => {
    const { adapter } = source("x", [A, B]);
    const grid = await open({ adapter, columns: [{ id: "a", header: "Name", width: 300 }] });
    expect(grid.getSnapshot().columnLayout.widths).toMatchObject({ a: 300 });
    expect(ids(grid)).toEqual(["x1", "x2", "x3"]);
  });
});

describe("an adapter and its columns in one step", () => {
  const numeric: ColumnDef<Row> = { id: "b", field: "b", type: "number" };

  it.each([
    ["a schema without one column", [A]],
    ["a schema with another type", [A, numeric]],
  ])("%s: one read, and the new rows show", async (_, next) => {
    const before = source("x", [A, B]);
    const after = source("y", next);
    const grid = await open({ adapter: before.adapter, columns: [A, B] });
    const said = vi.fn();
    grid.subscribe(said);
    expect(grid.setAdapter(after.adapter, next)).toMatchObject({ ok: true });
    await settle();
    expect(ids(grid)).toEqual(["y1", "y2", "y3"]);
    expect(after.queries).toHaveLength(1);
    expect(before.queries).toHaveLength(1);
    expect(grid.getNormalizedColumns().map(({ id }) => id)).toEqual(next.map(({ id }) => id));
    // The columns stay for the next swap that brings none.
    expect(grid.setAdapter(source("z", next).adapter).ok).toBe(true);
    expect(grid.getNormalizedColumns().every(({ overlay }) => overlay !== undefined)).toBe(true);
  });

  it("columns that do not fit leave adapter, rows and columns as they were", async () => {
    const grid = await open({ adapter: source("x", [A, B]).adapter, columns: [A, B] });
    const before = grid.getSnapshot();
    const after = source("y", [A]);
    expect(grid.setAdapter(after.adapter, [A, B])).toMatchObject({
      ok: false,
      error: { kind: "validation" },
    });
    // Without columns the old ones are asked, as ever.
    expect(grid.setAdapter(after.adapter).ok).toBe(false);
    await settle();
    expect(grid.getSnapshot()).toBe(before);
    expect(after.queries).toHaveLength(0);
  });

  it("shows a column that the user hid when it is the only one left", async () => {
    const grid = await open({ adapter: source("x", [A, B]).adapter });
    expect(grid.setColumnVisibility("a", false).ok).toBe(true);
    expect(grid.setAdapter(source("y", [A]).adapter).ok).toBe(true);
    await settle();
    expect(ids(grid)).toEqual(["y1", "y2", "y3"]);
    expect(grid.getSnapshot().columnLayout.visibleMain.map(({ id }) => id)).toEqual(["a"]);
    expect(grid.getState().columns.hidden).toEqual([]);
  });

  it("shows then one that is not hidden by its definition", async () => {
    const grid = await open({ adapter: source("x", [A, B]).adapter });
    grid.setColumnVisibility("a", false);
    const hiddenStatus = { ...STATUS, hidden: true };
    expect(grid.setAdapter(source("y", [hiddenStatus, A]).adapter).ok).toBe(true);
    expect(grid.getSnapshot().columnLayout.visibleMain.map(({ id }) => id)).toEqual(["a"]);
  });

  it("keeps hidden what the user hid while another column shows", async () => {
    const grid = await open({ adapter: source("x", [A, B, STATUS]).adapter });
    grid.setColumnVisibility("a", false);
    expect(grid.setAdapter(source("y", [A, B]).adapter).ok).toBe(true);
    expect(grid.getState().columns.hidden).toEqual(["a"]);
  });

  it("the same adapter with other columns is `setColumnOverlays`: nothing is read", async () => {
    const { adapter, queries } = source("x", [A, B]);
    const grid = await open({ adapter });
    expect(grid.setAdapter(adapter, [{ id: "a", width: 222 }]).ok).toBe(true);
    await settle();
    expect(grid.getSnapshot().columnLayout.widths.a).toBe(222);
    expect(queries).toHaveLength(1);
  });
});

describe("a partial `initialState`", () => {
  const start = async (initialState: InitialGridState<Row>, columns = [A, B, STATUS]) => {
    const { adapter, queries } = source("x", columns);
    const grid = await open({ adapter, initialState });
    return { grid, queries };
  };

  it("needs neither a version nor the rest", async () => {
    const { grid, queries } = await start({ groupBy: [{ field: "status" }] });
    expect(queries).toHaveLength(1);
    expect(queries[0]!.groupBy).toEqual([{ field: "status" }]);
    expect(grid.getState()).toMatchObject({
      version: 3,
      groupBy: [{ field: "status" }],
      expandedGroups: [],
      expandedDetail: [],
    });
  });

  it("an undefined field is one that is not there", async () => {
    const { grid } = await start({
      sort: undefined,
      columns: undefined,
      selection: undefined,
      expandedGroups: undefined,
      expandedDetail: undefined,
      expansionDefaults: undefined,
    });
    expect(ids(grid)).toEqual(["x1", "x2", "x3"]);
  });

  it("starts with ticked rows and open groups", async () => {
    const { adapter } = source("x", [A, B, STATUS]);
    const first = await open({ adapter, selection: scopedSelection() });
    first.setGroupBy([{ field: "status" }]);
    await settle();
    const group = first.getSnapshot().rows.find(({ kind }) => kind === "group")!;
    first.toggleGroup(group.rowId);
    await settle();
    first.selectRows(["x2"]);
    const { selection, expandedGroups } = first.getState();
    expect(expandedGroups).toHaveLength(1);

    const initialState = { groupBy: [{ field: "status" as const }], selection, expandedGroups };
    const grid = await open({ adapter, selection: scopedSelection(), initialState });
    await settle();
    expect(ids(grid)).toEqual(["x1", "x2", "x3"]);
    expect([grid.isRowSelected("x2"), grid.isRowSelected("x1")]).toEqual([true, false]);
    expect(grid.getState()).toMatchObject({ selection, expandedGroups });
  });

  it("a part of `columns` leaves the others at their defaults", async () => {
    const hiddenB = { ...B, hidden: true };
    const { grid } = await start({ columns: { widths: { a: 200 } } }, [A, hiddenB, STATUS]);
    const { columnLayout } = grid.getSnapshot();
    expect(columnLayout.widths.a).toBe(200);
    expect(columnLayout.hidden.map(({ id }) => id)).toEqual(["b"]);
    expect(columnLayout.visibleMain.map(({ id }) => id)).toEqual(["a", "status"]);
    expect(grid.getState().columns).toMatchObject({
      widths: { a: 200 },
      hidden: ["b"],
      pinned: {},
    });

    const other = await start({ columns: { hidden: ["a"] } }, [A, hiddenB, STATUS]);
    const layout = other.grid.getSnapshot().columnLayout;
    expect(layout.visibleMain.map(({ id }) => id)).toEqual(["status"]);
    expect(other.grid.getState().columns).toMatchObject({ widths: {}, pinned: {} });
  });
});
