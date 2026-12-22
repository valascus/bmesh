import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  Sel,
  type GridApi,
  type GridSnapshot,
  type NormalizedColumn,
  type Selection,
} from "@bmesh/core";
import { BMeshProvider } from "../hooks/use-grid-api-context";
import type { RangeMembershipPredicate } from "../interactions/selection-reducer";
import type { GridInteractionHandlers } from "../interactions/use-grid-interactions";
import type { CellRendererProps, ReactColumnOverlay } from "../types/react-column-overlay";
import { RowElementMapProvider } from "../intent/row-element-map";
import { BodyRows } from "./body/body-rows";

interface Row {
  id: string;
  amount: number;
  quantity: number;
}

const row: Row = { id: "r1", amount: 10, quantity: 2 };

afterEach(() => cleanup());

const makeSnapshotBase = (): GridSnapshot<Row> => ({
  queryState: { kind: "success" as const, viewQueryKey: "v", fetchedAt: 1 },
  rows: [{ kind: "data", rowId: row.id, row }],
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
    visibleMain: [],
    visibleEnd: [],
    hidden: [],
    widths: { amount: 120 },
    totalWidth: 120,
  },
  highlights: new Map(),
  selection: Sel.fromIds([]) as Selection<Row>,
});

const makeSnapshot = (overrides: Partial<ReturnType<typeof makeSnapshotBase>> = {}) => ({
  ...makeSnapshotBase(),
  ...overrides,
});

const makeApi = (overrides: Partial<GridApi<Row>> = {}): GridApi<Row> =>
  ({
    subscribe: () => () => {},
    getSelectionCount: () => ({ value: 0, precision: "exact" as const }),
    getSnapshot: makeSnapshot,
    subscribeCell: () => () => {},
    subscribeRow: () => () => {},
    subscribeViewport: () => () => {},
    getRenderRow: (id: string) => ({ kind: "data" as const, rowId: id, row }),
    getCellValue: () => row.amount,
    getRow: () => row,
    getFormattedCellValue: () => "10",
    getLastChange: () => undefined,
    focusCell: () => ({ ok: true, value: undefined }),
    events: {
      rowClick: { subscribe: () => () => {} },
      rowFocus: { subscribe: () => () => {} },
      scroll: { subscribe: () => () => {} },
      selectionChange: { subscribe: () => () => {} },
      cellRangesChange: { subscribe: () => () => {} },
      sortChange: { subscribe: () => () => {} },
      diagnostic: { subscribe: () => () => {} },
    },
    ...overrides,
  }) as never;

const schemaColumn: NormalizedColumn<Row> = {
  kind: "schema",
  id: "amount",
  copyable: true,
  column: { id: "amount", field: "amount", type: "number" },
};

/** The row/cell state VirtualRow derives from the row's interaction state (formerly read by Cell). */
const cellStateFor = (
  snapshot: GridSnapshot<Row>,
  column: NormalizedColumn<Row>,
  rangeMembershipPredicates: readonly RangeMembershipPredicate[],
) => ({
  isFocused: snapshot.focusedCell?.rowId === "r1" && snapshot.focusedCell.columnId === column.id,
  isRowSelected: Sel.isSelected(snapshot.selection, "r1", null),
  isInRangeSelection: rangeMembershipPredicates.some((isInRange) =>
    isInRange({ rowId: "r1", columnId: column.id }),
  ),
});

const interactions: GridInteractionHandlers = {
  onViewportKeyDown: () => {},
  onRowClick: () => {},
  onCellPointerDown: () => {},
  onCellPointerMove: () => {},
  onCellPointerUp: () => {},
  onCellPointerCancel: () => {},
};

/**
 * Renders the cell through the real row path (BodyRows > VirtualRow > host cell / CustomCell):
 * the snapshot's layout holds just `column`, and focus/selection reach it via the composer.
 */
const renderCell = (
  api: GridApi<Row>,
  column: NormalizedColumn<Row>,
  customRenderers: Record<string, (props: CellRendererProps<Row>) => React.ReactNode> = {},
  snapshot = makeSnapshot(),
  rangeMembershipPredicates: readonly RangeMembershipPredicate[] = [],
  requestConfirm?: (request: never) => Promise<boolean>,
) => {
  void cellStateFor(snapshot, column, rangeMembershipPredicates);
  const withLayout = {
    ...snapshot,
    columnLayout: { ...snapshot.columnLayout, visibleMain: [column] },
  } as GridSnapshot<Row>;
  const base = api as unknown as Record<string, unknown>;
  const rowApi = {
    ...base,
    getSnapshot: () => withLayout,
    getState: () => ({ expandedDetail: [], expandedGroups: [] }),
    _notifyRowFocus: () => {},
  } as unknown as GridApi<Row>;
  return render(
    <BMeshProvider value={{ api: rowApi, customRenderers } as never}>
      <RowElementMapProvider value={new Map()}>
        <BodyRows<Row> interactions={interactions} requestConfirm={requestConfirm as never} />
      </RowElementMapProvider>
    </BMeshProvider>,
  );
};

describe("<Cell> render precedence", () => {
  it("invokes overlay.renderCell before any registered renderer", () => {
    const api = makeApi();
    const renderCellSpy = vi.fn(({ value }) => <span data-testid="overlay">{String(value)}</span>);
    const column: NormalizedColumn<Row> = {
      ...schemaColumn,
      overlay: { id: "amount", renderCell: renderCellSpy } as never,
    };

    renderCell(api, column, {
      amount: (() => <span data-testid="registry">registry</span>) as never,
    });

    expect(screen.getByTestId("overlay").textContent).toBe("10");
    expect(screen.queryByTestId("registry")).toBeNull();
    expect(screen.getByRole("gridcell").getAttribute("data-bmesh-column-type")).toBe("number");
  });

  it("preserves the overlay column type marker for overlay-rendered cells", () => {
    const api = makeApi();
    const column: NormalizedColumn<Row> = {
      kind: "view-only",
      id: "profit",
      copyable: true,
      overlay: {
        id: "profit",
        type: "currency",
        renderCell: ({ value }: CellRendererProps<Row>) => (
          <span data-testid="overlay">{String(value)}</span>
        ),
      } as never,
    };

    renderCell(api, column);

    expect(screen.getByTestId("overlay").textContent).toBe("10");
    expect(screen.getByRole("gridcell").getAttribute("data-bmesh-column-type")).toBe("currency");
  });

  it("falls back to customRenderers[subtype] for custom columns", () => {
    const api = makeApi();
    const column: NormalizedColumn<Row> = {
      kind: "schema",
      id: "amount",
      copyable: true,
      column: { id: "amount", field: "amount", type: "custom", subtype: "money" },
    };

    renderCell(api, column, {
      money: ({ value }) => <span data-testid="registry">{String(value)}</span>,
    });

    expect(screen.getByTestId("registry").textContent).toBe("10");
    expect(screen.getByRole("gridcell").getAttribute("data-bmesh-column-type")).toBe("custom");
  });

  it("preserves registered custom cell markers", () => {
    const api = makeApi();
    const column: NormalizedColumn<Row> = {
      kind: "view-only",
      id: "actions",
      copyable: true,
      overlay: { id: "actions", type: "custom", subtype: "money" } as never,
    };

    renderCell(api, column, {
      money: ({ value }) => <span data-testid="registry">{String(value)}</span>,
    });

    expect(screen.getByTestId("registry").textContent).toBe("10");
    expect(screen.getByRole("gridcell").getAttribute("data-bmesh-column-type")).toBe("custom");
  });

  it("falls back to the default text cell when no overlay or registry matches", () => {
    renderCell(makeApi(), schemaColumn);

    expect(screen.getByRole("gridcell").textContent).toBe("10");
    expect(screen.getByRole("gridcell").getAttribute("data-bmesh-column-type")).toBe("number");
  });

  it("marks focused and selected cells with structural DOM hooks", () => {
    const api = makeApi({
      getSnapshot: () =>
        makeSnapshot({
          focusedCell: { rowId: "r1", columnId: "amount" },
          selection: Sel.fromIds(["r1"]),
          cellRanges: [
            {
              anchor: { rowId: "r1", columnId: "amount" },
              focus: { rowId: "r1", columnId: "amount" },
            },
          ],
        }),
    });

    renderCell(api, schemaColumn, {}, api.getSnapshot(), [
      (cell) => cell.rowId === "r1" && cell.columnId === "amount",
    ]);

    const cell = screen.getByRole("gridcell");
    expect(cell.getAttribute("data-bmesh-column-id")).toBe("amount");
    expect(cell.getAttribute("data-bmesh-column-type")).toBe("number");
    expect(cell.getAttribute("data-bmesh-focused")).toBe("true");
    // §8.17: aria-current marks the open row only, never the focused cell.
    expect(cell.getAttribute("aria-current")).toBeNull();
    expect(cell.getAttribute("aria-selected")).toBe("true");
    expect(cell.className).toContain("bmesh-cell-focused");
    expect(screen.getByRole("row").className).toContain("bmesh-row-selected");
    expect(cell.className).toContain("bmesh-cell-range-selected");
  });

  it("marks the row, not its cells, when an all-matching selection includes it", () => {
    const snapshot = makeSnapshot({
      selection: Sel.setIds(
        Sel.selectAll(Sel.empty({}, [])),
        ["other"].map((id) => ({ id, parent: null })),
        false,
      ),
    });
    const api = makeApi({ getSnapshot: () => snapshot });
    renderCell(api, schemaColumn, {}, snapshot);
    expect(screen.getByRole("row").className).toContain("bmesh-row-selected");
    expect(screen.getByRole("row").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("gridcell").hasAttribute("aria-selected")).toBe(false);
  });

  it("writes default cells from ONE row subscription (host-element cells, no per-cell channel)", () => {
    const subscribeRow = vi.fn(() => () => {});
    const subscribeCell = vi.fn(() => () => {});
    const api = makeApi({ subscribeRow, subscribeCell });

    renderCell(api, schemaColumn);

    expect(subscribeRow).toHaveBeenCalledTimes(1);
    expect(subscribeCell).not.toHaveBeenCalled();
    expect(screen.getByRole("gridcell").textContent).toBe("10");
  });

  it("re-renders overlay renderCell when that row is patched", () => {
    let currentRow = row;
    const rowListeners: Array<() => void> = [];
    const api = makeApi({
      getCellValue: (_rowId, columnId) => currentRow[columnId as keyof Row],
      getRow: () => currentRow,
      subscribeRow: (_rowId, listener) => {
        rowListeners.push(listener);
        return () => {};
      },
    });
    const renderCellSpy = vi.fn(({ value }) => <span data-testid="overlay">{String(value)}</span>);
    const column: NormalizedColumn<Row> = {
      ...schemaColumn,
      overlay: { id: "amount", renderCell: renderCellSpy } as never,
    };

    renderCell(api, column);
    currentRow = { ...row, amount: 20 };
    act(() => {
      for (const listener of rowListeners) listener();
    });

    expect(screen.getByTestId("overlay").textContent).toBe("20");
    expect(renderCellSpy).toHaveBeenCalledTimes(2);
  });

  it("threads snapshot.locale and snapshot.messages into the renderCell RenderContext", () => {
    let seenLocale: string | undefined;
    const column: NormalizedColumn<Row> = {
      kind: "view-only",
      id: "amount",
      copyable: true,
      overlay: {
        id: "amount",
        type: "custom",
        valueGetter: (r) => r.amount,
        renderCell: ({ ctx }: CellRendererProps<Row>) => {
          seenLocale = ctx.locale;
          const value = ctx.messages["k"];
          return <span>{typeof value === "string" ? value : "fallback"}</span>;
        },
      } as ReactColumnOverlay<Row>,
    };
    const snapshot = makeSnapshot({ locale: "fr-FR", messages: { k: "salut" } } as never);
    renderCell(makeApi({ getSnapshot: () => snapshot }), column, {}, snapshot);
    expect(seenLocale).toBe("fr-FR");
    expect(screen.getByText("salut")).not.toBeNull();
  });

  it("composes cell tone classes from cellClassRules onto the public .bmesh-cell box", () => {
    const column: NormalizedColumn<Row> = {
      kind: "schema",
      id: "amount",
      copyable: true,
      column: { id: "amount", field: "amount", type: "number" },
      overlay: {
        id: "amount",
        cellClassRules: { "bmesh-cell-tone-danger": (value) => (value as number) < 0 },
      },
    };
    const api = makeApi({ getCellValue: () => -5, getFormattedCellValue: () => "-5" });
    renderCell(api, column, {}, makeSnapshot());
    const cell = screen.getByRole("gridcell");
    expect(cell.classList.contains("bmesh-cell-tone-danger")).toBe(true);
  });

  it("threads lastChange into the custom renderer RenderContext", () => {
    const seen: Array<unknown> = [];
    const api = makeApi({
      getLastChange: () => ({ previousValue: 5, value: 12, direction: "up" as const }),
    });
    const column: NormalizedColumn<Row> = {
      kind: "view-only",
      id: "amount",
      copyable: true,
      overlay: {
        id: "amount",
        type: "custom",
        valueGetter: (r) => r.amount,
        renderCell: ({ ctx }: CellRendererProps<Row>) => {
          seen.push(ctx.lastChange);
          return <span>x</span>;
        },
      } as ReactColumnOverlay<Row>,
    };
    renderCell(api, column, {}, makeSnapshot());
    expect(seen[0]).toEqual({ previousValue: 5, value: 12, direction: "up" });
  });

  it("flashes the custom-renderer cell box direction-aware on a row patch tick", () => {
    vi.useFakeTimers();
    try {
      let currentRow = row;
      const rowListeners: Array<() => void> = [];
      let change: { previousValue: unknown; value: unknown; direction: "up" | "down" | "neutral" } =
        { previousValue: 5, value: 12, direction: "up" };
      const api = makeApi({
        getCellValue: (_rowId, columnId) => currentRow[columnId as keyof Row],
        getRow: () => currentRow,
        getLastChange: () => change,
        subscribeRow: (_rowId, listener) => {
          rowListeners.push(listener);
          return () => {};
        },
      });
      const column: NormalizedColumn<Row> = {
        ...schemaColumn,
        overlay: {
          id: "amount",
          renderCell: ({ value }: CellRendererProps<Row>) => (
            <span data-testid="overlay">{String(value)}</span>
          ),
        } as never,
      };
      renderCell(api, column);
      const cell = screen.getByRole("gridcell");
      expect(cell.getAttribute("data-bmesh-cell-flash")).toBeNull();

      currentRow = { ...row, amount: 12 };
      act(() => rowListeners.forEach((listener) => listener()));
      expect(cell.getAttribute("data-bmesh-cell-flash")).toBe("up");

      act(() => vi.advanceTimersByTime(700));
      expect(cell.getAttribute("data-bmesh-cell-flash")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("re-renders overlay renderCell when an adjacent field on the same row is patched", () => {
    let currentRow = row;
    const rowListeners: Array<() => void> = [];
    const api = makeApi({
      getCellValue: (_rowId, columnId) => currentRow[columnId as keyof Row],
      getRow: () => currentRow,
      subscribeRow: (_rowId, listener) => {
        rowListeners.push(listener);
        return () => {};
      },
    });
    const renderCellSpy = vi.fn(({ row }) => (
      <span data-testid="overlay">{row.amount + row.quantity}</span>
    ));
    const column: NormalizedColumn<Row> = {
      ...schemaColumn,
      overlay: { id: "amount", renderCell: renderCellSpy } as never,
    };

    renderCell(api, column);
    currentRow = { ...row, quantity: 5 };
    act(() => {
      for (const listener of rowListeners) listener();
    });

    expect(screen.getByTestId("overlay").textContent).toBe("15");
    expect(renderCellSpy).toHaveBeenCalledTimes(2);
  });
});

describe("<Cell> actions column", () => {
  it("threads requestConfirm to ActionsCell so a requiresConfirm action gates on it", async () => {
    const onClick = vi.fn();
    const confirm = vi.fn(() => Promise.resolve(true));
    const column: NormalizedColumn<Row> = {
      kind: "schema",
      id: "actions",
      copyable: false,
      column: {
        id: "actions",
        type: "actions",
        actions: [{ id: "delete", label: "Delete", scope: "row", requiresConfirm: true, onClick }],
      },
    } as never;
    const api = makeApi();
    renderCell(api, column, {}, makeSnapshot(), [], confirm as never);
    act(() => screen.getByRole("button", { name: "Delete: item without a reference" }).click());
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ actionId: "delete", label: "Delete", rowId: "r1" }),
    );
    expect(onClick).not.toHaveBeenCalled();
    await act(async () => {
      await Promise.resolve();
    });
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
