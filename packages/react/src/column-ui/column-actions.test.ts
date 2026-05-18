import type {
  AdapterResult,
  Field,
  GridApi,
  GridSnapshot,
  GridState,
  NormalizedColumn,
} from "@bgrid/core";
import { describe, expect, it, vi } from "vitest";

import {
  clearAllSorts,
  clearColumnSort,
  cycleColumnSort,
  hideColumn,
  pinColumnEnd,
  pinColumnStart,
  setColumnSortDirection,
  setColumnWidth,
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
  version: 1,
  columns: {
    order: ["name", "amount", "status"],
    widths: {},
    hidden: [],
    pinned: {},
  },
  sort,
  expandedGroups: [],
  expandedDetail: [],
  selection: { kind: "explicit", rowIds: [] },
});

const baseSnapshot = (overrides: Partial<GridSnapshot<Row>> = {}): GridSnapshot<Row> =>
  ({
    queryState: { kind: "idle" },
    rows: [{ id: "r1", name: "Ada", amount: 7, status: "open" }],
    rowsStartIndex: 0,
    rowIdByIndex: ["r1"],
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
    selection: { kind: "explicit", rowIds: new Set() },
    ...overrides,
  }) as GridSnapshot<Row>;

const makeApi = ({
  state = baseState(),
  snapshot = baseSnapshot(),
}: {
  state?: GridState<Row>;
  snapshot?: GridSnapshot<Row>;
} = {}): GridApi<Row> =>
  ({
    getState: vi.fn(() => state),
    getSnapshot: vi.fn(() => snapshot),
    setSort: vi.fn(() => result),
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
