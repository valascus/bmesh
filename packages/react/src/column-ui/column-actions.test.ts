import { Sel } from "@bmesh/core";
import type {
  AdapterResult,
  Field,
  GridApi,
  GridSnapshot,
  GridState,
  NormalizedColumn,
} from "@bmesh/core";
import { describe, expect, it, vi } from "vitest";

import {
  clearAllSorts,
  clearColumnSort,
  cycleColumnSort,
  groupColumn,
  hideColumn,
  pinColumnEnd,
  pinColumnStart,
  setColumnSortDirection,
  setColumnWidth,
  ungroupColumn,
  unpinColumn,
} from "./column-actions";

interface Row {
  id: string;
  name: string;
  amount: number;
  status: string;
}

const result: AdapterResult<void> = { ok: true, value: undefined };

const column = (id: string): NormalizedColumn<Row> => ({
  kind: "schema",
  id,
  column: { id, field: id as Field<Row>, type: "string" },
  copyable: true,
});

const baseState = (sort: GridState<Row>["sort"] = undefined): GridState<Row> => ({
  version: 3,
  columns: {
    order: ["name", "amount", "status"],
    widths: {},
    hidden: [],
    pinned: {},
  },
  sort,
  expandedGroups: [],
  expandedDetail: [],
  selection: Sel.serialize(Sel.fromIds([])),
});

const groupedState = (groupBy: GridState<Row>["groupBy"] = undefined): GridState<Row> => ({
  ...baseState(),
  groupBy,
});

const baseSnapshot = (overrides: Partial<GridSnapshot<Row>> = {}): GridSnapshot<Row> =>
  ({
    queryState: { kind: "idle" },
    rows: [
      {
        kind: "data",
        rowId: "r1",
        row: { id: "r1", name: "Ada", amount: 7, status: "open" },
      },
    ],
    rowsStartIndex: 0,
    rowIdByIndex: ["r1"],
    pinnedTop: [],
    pinnedBottom: [],
    viewport: { start: 0, end: 1 },
    columnLayout: {
      visibleStart: [],
      visibleMain: [column("name"), column("amount"), column("status")],
      visibleEnd: [],
      hidden: [],
      widths: {},
      totalWidth: 360,
    },
    highlights: new Map(),
    selection: Sel.fromIds([]),
    ...overrides,
  }) as GridSnapshot<Row>;

const makeApi = ({
  state = baseState(),
  snapshot = baseSnapshot(),
  multi = true,
}: {
  multi?: boolean;
  state?: GridState<Row>;
  snapshot?: GridSnapshot<Row>;
} = {}): GridApi<Row> =>
  ({
    getState: vi.fn(() => state),
    getCapabilities: () => ({ sorting: { enabled: true, multi } }),
    getSnapshot: vi.fn(() => snapshot),
    setSort: vi.fn(() => result),
    setGroupBy: vi.fn(() => result),
    setColumnPinning: vi.fn(() => result),
    setColumnVisibility: vi.fn(() => result),
    setColumnWidth: vi.fn(() => result),
    focusCell: vi.fn(() => result),
  }) as unknown as GridApi<Row>;

describe("column action helpers", () => {
  it("cycles a column sort through the core sort cycle helper", () => {
    const api = makeApi({
      state: baseState([{ field: "name", direction: "asc" }]),
    });

    const actual = cycleColumnSort(api, "amount", { multi: true });

    expect(actual).toBe(result);
    expect(api.setSort).toHaveBeenCalledWith([
      { field: "name", direction: "asc" },
      { field: "amount", direction: "asc" },
    ]);
  });

  it("INV-23 adds no second sort where the adapter takes one", () => {
    const state = baseState([{ field: "name", direction: "asc" }]);
    const api = makeApi({ state, multi: false });
    cycleColumnSort(api, "amount", { multi: true });
    expect(api.setSort).toHaveBeenLastCalledWith([{ field: "amount", direction: "asc" }]);
    setColumnSortDirection(api, "amount", "desc");
    expect(api.setSort).toHaveBeenLastCalledWith([{ field: "amount", direction: "desc" }]);
    setColumnSortDirection(api, "name", "desc");
    expect(api.setSort).toHaveBeenLastCalledWith([{ field: "name", direction: "desc" }]);
  });

  it("INV-23 leaves one sort of two that a saved view had, where the adapter takes one", () => {
    const state = baseState([
      { field: "name", direction: "asc" },
      { field: "amount", direction: "asc" },
    ]);
    const api = makeApi({ state, multi: false });
    setColumnSortDirection(api, "amount", "desc");
    expect(api.setSort).toHaveBeenLastCalledWith([{ field: "amount", direction: "desc" }]);
  });

  it("clears a single column sort without disturbing other clauses", () => {
    const api = makeApi({
      state: baseState([
        { field: "name", direction: "asc" },
        { field: "amount", direction: "desc" },
      ]),
    });

    const actual = clearColumnSort(api, "amount");

    expect(actual).toBe(result);
    expect(api.setSort).toHaveBeenCalledWith([{ field: "name", direction: "asc" }]);
  });

  it("clears all sorts", () => {
    const api = makeApi({
      state: baseState([{ field: "amount", direction: "desc" }]),
    });

    const actual = clearAllSorts(api);

    expect(actual).toBe(result);
    expect(api.setSort).toHaveBeenCalledWith(undefined);
  });

  it("sets an explicit sort direction without changing existing sort priority", () => {
    const api = makeApi({
      state: baseState([
        { field: "name", direction: "asc" },
        { field: "amount", direction: "desc" },
        { field: "status", direction: "asc" },
      ]),
    });

    const actual = setColumnSortDirection(api, "amount", "asc");

    expect(actual).toBe(result);
    expect(api.setSort).toHaveBeenCalledWith([
      { field: "name", direction: "asc" },
      { field: "amount", direction: "asc" },
      { field: "status", direction: "asc" },
    ]);
  });

  it("appends explicit sort direction for a previously unsorted column", () => {
    const api = makeApi({
      state: baseState([{ field: "name", direction: "asc" }]),
    });

    const actual = setColumnSortDirection(api, "amount", "desc");

    expect(actual).toBe(result);
    expect(api.setSort).toHaveBeenCalledWith([
      { field: "name", direction: "asc" },
      { field: "amount", direction: "desc" },
    ]);
  });

  it("pins and unpins columns through GridApi", () => {
    const api = makeApi();

    expect(pinColumnStart(api, "amount")).toBe(result);
    expect(pinColumnEnd(api, "amount")).toBe(result);
    expect(unpinColumn(api, "amount")).toBe(result);

    expect(api.setColumnPinning).toHaveBeenNthCalledWith(1, "amount", "start");
    expect(api.setColumnPinning).toHaveBeenNthCalledWith(2, "amount", "end");
    expect(api.setColumnPinning).toHaveBeenNthCalledWith(3, "amount", null);
  });

  it("sets explicit widths through GridApi", () => {
    const api = makeApi();

    expect(setColumnWidth(api, "amount", 188)).toBe(result);

    expect(api.setColumnWidth).toHaveBeenCalledWith("amount", 188);
  });

  it("appends a column grouping without duplicating existing group clauses", () => {
    const api = makeApi({
      state: groupedState([{ field: "status" }]),
    });

    expect(groupColumn(api, "amount")).toBe(result);
    expect(groupColumn(api, "status")).toEqual({ ok: true, value: undefined });

    expect(api.setGroupBy).toHaveBeenCalledTimes(1);
    expect(api.setGroupBy).toHaveBeenCalledWith([{ field: "status" }, { field: "amount" }]);
  });

  it("removes a column grouping and clears groupBy when the last clause is removed", () => {
    const api = makeApi({
      state: groupedState([{ field: "status" }, { field: "amount" }]),
    });
    const lastApi = makeApi({
      state: groupedState([{ field: "amount" }]),
    });

    expect(ungroupColumn(api, "status")).toBe(result);
    expect(ungroupColumn(lastApi, "amount")).toBe(result);

    expect(api.setGroupBy).toHaveBeenCalledWith([{ field: "amount" }]);
    expect(lastApi.setGroupBy).toHaveBeenCalledWith(undefined);
  });

  it("hides columns through GridApi when focus is elsewhere", () => {
    const api = makeApi({
      snapshot: baseSnapshot({ focusedCell: { rowId: "r1", columnId: "name" } }),
    });

    const actual = hideColumn(api, "amount");

    expect(actual).toBe(result);
    expect(api.setColumnVisibility).toHaveBeenCalledWith("amount", false);
    expect(api.focusCell).not.toHaveBeenCalled();
  });

  it("moves focus to the next visible column after hiding the focused column", () => {
    const api = makeApi({
      snapshot: baseSnapshot({ focusedCell: { rowId: "r1", columnId: "amount" } }),
    });

    const actual = hideColumn(api, "amount");

    expect(actual).toBe(result);
    expect(api.setColumnVisibility).toHaveBeenCalledWith("amount", false);
    expect(api.focusCell).toHaveBeenCalledWith("r1", "status");
  });

  it("moves focus to the previous visible column when the focused column is last", () => {
    const api = makeApi({
      snapshot: baseSnapshot({ focusedCell: { rowId: "r1", columnId: "status" } }),
    });

    const actual = hideColumn(api, "status");

    expect(actual).toBe(result);
    expect(api.focusCell).toHaveBeenCalledWith("r1", "amount");
  });

  it("returns the hide error without moving focus", () => {
    const error: AdapterResult<void> = {
      ok: false,
      error: { kind: "validation", message: "Cannot hide the last visible column." },
    };
    const api = makeApi({
      snapshot: baseSnapshot({ focusedCell: { rowId: "r1", columnId: "amount" } }),
    });
    vi.mocked(api.setColumnVisibility).mockReturnValue(error);

    const actual = hideColumn(api, "amount");

    expect(actual).toBe(error);
    expect(api.focusCell).not.toHaveBeenCalled();
  });
});
