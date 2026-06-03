import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ColumnHeaderSlotContext } from "@hbfs-grid/react";
import type {
  AdapterResult,
  GridApi,
  GridSnapshot,
  GridState,
  NormalizedColumn,
} from "@hbfs-grid/core";
import { HBFSGridColumnMenu } from "./column-menu";

interface Row {
  id: string;
  amount: number;
  status: string;
}

afterEach(() => cleanup());

const ok: AdapterResult<void> = { ok: true, value: undefined };

const column = (id: keyof Row): NormalizedColumn<Row> => ({
  kind: "schema",
  id,
  copyable: true,
  column: { id, field: id, type: id === "amount" ? "number" : "string" },
});

const amountColumn = column("amount");

const snapshot: GridSnapshot<Row> = {
  queryState: { kind: "idle" },
  rows: [{ kind: "data", rowId: "r1", row: { id: "r1", amount: 1, status: "open" } }],
  rowsStartIndex: 0,
  rowIdByIndex: ["r1"],
  pinnedTop: [],
  pinnedBottom: [],
  viewport: {
    scrollTop: 0,
    scrollLeft: 0,
    containerHeight: 200,
    containerWidth: 400,
    rowHeight: 32,
  },
  columnLayout: {
    visibleStart: [],
    visibleMain: [amountColumn, column("status")],
    visibleEnd: [],
    hidden: [],
    widths: { amount: 120, status: 120 },
    totalWidth: 240,
  },
  highlights: new Map(),
  selection: { kind: "explicit", rowIds: new Set() },
  focusedCell: { rowId: "r1", columnId: "amount" },
};

const state: GridState<Row> = {
  version: 3,
  columns: { order: ["amount", "status"], widths: {}, hidden: [], pinned: {} },
  sort: [{ field: "amount", direction: "asc" }],
  expandedGroups: [],
  expandedDetail: [],
  selection: { kind: "explicit", rowIds: [] },
};

const makeApi = (): GridApi<Row> =>
  ({
    getSnapshot: vi.fn(() => snapshot),
    getState: vi.fn(() => state),
    setColumnVisibility: vi.fn(() => ok),
    focusCell: vi.fn(() => ok),
  }) as unknown as GridApi<Row>;

const makeContext = (
  overrides: Partial<ColumnHeaderSlotContext<Row>> = {},
): ColumnHeaderSlotContext<Row> => {
  const api = makeApi();
  const actions = {
    cycleSort: vi.fn(),
    setSort: vi.fn(),
    clearSort: vi.fn(),
    clearAllSorts: vi.fn(),
    groupBy: vi.fn(),
    ungroup: vi.fn(),
    pinStart: vi.fn(),
    pinEnd: vi.fn(),
    unpin: vi.fn(),
    hide: vi.fn(() => {
      const result = api.setColumnVisibility("amount", false);
      if (result.ok) api.focusCell("r1", "status");
      return result;
    }),
    setWidth: vi.fn(),
    autosize: vi.fn(),
  };
  return {
    api,
    snapshot,
    column: amountColumn,
    label: "Amount",
    sortDirection: "asc",
    sortIndex: 1,
    canSort: true,
    canGroup: true,
    grouped: false,
    width: 120,
    canHide: true,
    messages: (_key, fallback) => fallback,
    actions,
    ...overrides,
  };
};

describe("HBFSGridColumnMenu", () => {
  it("renders default BaseUI menu actions with fallback labels", () => {
    render(<HBFSGridColumnMenu context={makeContext()} defaultOpen />);

    expect(screen.getByRole("button", { name: "Column menu: Amount" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Sort ascending" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Sort descending" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Clear column sort" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Clear all sorts" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Pin start" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Pin end" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Unpin" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Autosize column" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Hide column" })).toBeTruthy();
    expect(screen.queryByLabelText("Sort priority 2")).toBeNull();
  });

  it("omits column sort actions when the column is not sortable", () => {
    render(
      <HBFSGridColumnMenu
        context={makeContext({
          canSort: false,
          sortDirection: undefined,
          sortIndex: undefined,
        } as Partial<ColumnHeaderSlotContext<Row>>)}
        defaultOpen
      />,
    );

    expect(screen.queryByRole("menuitem", { name: "Sort ascending" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Sort descending" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Clear column sort" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Clear all sorts" })).toBeTruthy();
  });

  it("reads labels through the messages reader", () => {
    const context = makeContext({
      messages: (key, fallback) => (key === "hbfs-grid.columnMenu.hide" ? "Remove" : fallback),
    });

    render(<HBFSGridColumnMenu context={context} defaultOpen />);

    expect(screen.getByRole("menuitem", { name: "Remove" })).toBeTruthy();
  });

  it("shows group-by when grouping is supported and the column is field-backed", () => {
    render(
      <HBFSGridColumnMenu context={makeContext({ canGroup: true, grouped: false })} defaultOpen />,
    );

    expect(screen.getByRole("menuitem", { name: "Group by Amount" })).toBeTruthy();
  });

  it("shows ungroup when the column is already grouped", () => {
    const context = makeContext({ canGroup: true, grouped: true });

    render(<HBFSGridColumnMenu context={context} defaultOpen />);
    fireEvent.click(screen.getByRole("menuitem", { name: "Ungroup Amount" }));

    expect(screen.queryByRole("menuitem", { name: "Group by Amount" })).toBeNull();
    expect(context.actions.ungroup).toHaveBeenCalled();
  });

  it("hides group-by when grouping is unsupported", () => {
    render(
      <HBFSGridColumnMenu context={makeContext({ canGroup: false, grouped: false })} defaultOpen />,
    );

    expect(screen.queryByRole("menuitem", { name: /Group by/i })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: /Ungroup/i })).toBeNull();
  });

  it("disables hide when it would hide the last visible column", () => {
    render(<HBFSGridColumnMenu context={makeContext({ canHide: false })} defaultOpen />);

    expect(
      screen.getByRole("menuitem", { name: "Hide column" }).getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("routes hide through the React column action helper so focus moves", () => {
    const context = makeContext();

    render(<HBFSGridColumnMenu context={context} defaultOpen />);
    fireEvent.click(screen.getByRole("menuitem", { name: "Hide column" }));

    expect(context.actions.hide).toHaveBeenCalled();
    expect(context.api.setColumnVisibility).toHaveBeenCalledWith("amount", false);
    expect(context.api.focusCell).toHaveBeenCalledWith("r1", "status");
  });
});
