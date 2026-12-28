import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Sel, defaultInMemoryCapabilities, InMemoryAdapter, type GridApi } from "@bmesh/core";
import { BMesh } from "./bmesh";

const NO_IDS: readonly string[] = [];

interface Row {
  id: string;
  amount: number;
}

const getRowId = (row: Row) => row.id;

afterEach(() => cleanup());

const makeApi = (): GridApi<Row> => {
  const snapshot = {
    queryState: { kind: "success" as const, viewQueryKey: "v", fetchedAt: 1 },
    rows: [{ kind: "data" as const, rowId: "r1", row: { id: "r1", amount: 10 } }],
    rowsStartIndex: 0,
    rowIdByIndex: ["r1"],
    pinnedTop: [],
    pinnedBottom: [],
    totalCount: 1,
    viewport: {
      scrollTop: 0,
      scrollLeft: 0,
      containerHeight: 320,
      containerWidth: 800,
      rowHeight: 32,
    },
    columnLayout: {
      visibleStart: [],
      visibleMain: [
        {
          kind: "schema" as const,
          id: "amount",
          copyable: true,
          column: {
            id: "amount" as const,
            field: "amount" as const,
            type: "custom" as const,
            subtype: "money",
          },
        },
      ],
      visibleEnd: [],
      hidden: [],
      widths: { amount: 120 },
      totalWidth: 120,
    },
    highlights: new Map<string, ReadonlySet<string>>(),
    selection: Sel.fromIds([]),
  };
  return {
    getKeepOnTopIds: () => NO_IDS,
    subscribe: () => () => {},
    getSelectionCount: () => ({ value: 0, precision: "exact" as const }),
    getSnapshot: () => snapshot,
    _sortField: () => undefined,
    getCapabilities: () => defaultInMemoryCapabilities(),
    getFilterSlots: () => ({}),
    getSearch: () => undefined,
    subscribeCell: () => () => {},
    subscribeRow: () => () => {},
    subscribeViewport: () => () => {},
    getCellValue: () => 10,
    getRenderRow: (id: string) => ({
      kind: "data" as const,
      rowId: id,
      row: { id: "r1", amount: 10 },
    }),
    getRow: () => ({ id: "r1", amount: 10 }),
    getRowId,
    getFormattedCellValue: () => "10",
    getLastChange: () => undefined,
    events: {
      rowClick: { subscribe: () => () => {} },
      rowFocus: { subscribe: () => () => {} },
      scroll: { subscribe: () => () => {} },
      selectionChange: { subscribe: () => () => {} },
      selectionNarrowed: { subscribe: () => () => {} },
      rangeSelect: { subscribe: () => () => {} },
      cellRangesChange: { subscribe: () => () => {} },
      sortChange: { subscribe: () => () => {} },
      diagnostic: { subscribe: () => () => {} },
      warning: { subscribe: () => () => {} },
    },
    getState: () =>
      ({
        version: 3,
        columns: { order: ["amount"], widths: {}, hidden: [], pinned: {} },
        sort: [],
        expandedGroups: [],
        expandedDetail: [],
        selection: { kind: "explicit", rowIds: [] },
      }) as never,
    setViewport: () => ({ ok: true }),
    setColumnFilter: () => ({ ok: true, value: undefined }),
    clearAllColumnFilters: () => ({ ok: true, value: undefined }),
    getEffectiveFilterOperators: () => [],
    focusCell: () => ({ ok: true, value: undefined }),
    start: () => ({ ok: true }),
    destroy: vi.fn(),
    _ackScrollRequest: vi.fn(),
    _ackFocusRequest: vi.fn(),
    _notifyRowClick: vi.fn(),
    _notifyRowFocus: vi.fn(),
  } as never;
};

describe("<BMesh>", () => {
  it("renders a grid in controlled mode", () => {
    render(<BMesh api={makeApi()} />);

    expect(screen.getByRole("grid")).toBeTruthy();
  });

  it("forwards customRenderers to the cell dispatcher", () => {
    render(
      <BMesh
        api={makeApi()}
        customRenderers={{
          money: ({ value }) => <span data-testid="money-cell">{String(value)}</span>,
        }}
      />,
    );

    expect(screen.getByTestId("money-cell").textContent).toBe("10");
  });

  it("accepts inline mode props without an externally-created api", () => {
    const adapter = new InMemoryAdapter<Row>({
      rows: [{ id: "r1", amount: 10 }],
      columns: [{ id: "amount", field: "amount", type: "number" }],
      getRowId,
    });

    render(<BMesh adapter={adapter} getRowId={getRowId} />);

    expect(screen.getByRole("grid")).toBeTruthy();
  });
});
