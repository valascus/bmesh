import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isRowSelected,
  type GridApi,
  type GridSnapshot,
  type NormalizedColumn,
  type Selection,
} from "@bmesh/core";
import { BMeshProvider } from "../hooks/use-grid-api-context";
import type { RangeMembershipPredicate } from "../interactions/selection-reducer";
import type { GridInteractionHandlers } from "../interactions/use-grid-interactions";
import type { CellRendererProps, ReactColumnOverlay } from "../types/react-column-overlay";
import { Cell } from "./cell";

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
  selection: { kind: "explicit" as const, rowIds: new Set<string>() } as Selection<Row>,
});

const makeSnapshot = (overrides: Partial<ReturnType<typeof makeSnapshotBase>> = {}) => ({
  ...makeSnapshotBase(),
  ...overrides,
});

const makeApi = (overrides: Partial<GridApi<Row>> = {}): GridApi<Row> =>
  ({
    subscribe: () => () => {},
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
  isRowSelected: isRowSelected(snapshot.selection, "r1"),
  isInRangeSelection:
    snapshot.selection.kind === "explicit" &&
    rangeMembershipPredicates.some((isInRange) => isInRange({ rowId: "r1", columnId: column.id })),
});

const interactions: GridInteractionHandlers = {
  onViewportKeyDown: () => {},
  onRowClick: () => {},
  onCellPointerDown: () => {},
  onCellPointerMove: () => {},
  onCellPointerUp: () => {},
  onCellPointerCancel: () => {},
};

const renderCell = (
  api: GridApi<Row>,
  column: NormalizedColumn<Row>,
  customRenderers: Record<string, (props: CellRendererProps<Row>) => React.ReactNode> = {},
  snapshot = makeSnapshot(),
  rangeMembershipPredicates: readonly RangeMembershipPredicate[] = [],
) =>
  render(
    <BMeshProvider value={{ api, customRenderers } as never}>
      <Cell
        api={api}
        rowId="r1"
        row={row}
        column={column}
        {...cellStateFor(snapshot, column, rangeMembershipPredicates)}
        ariaColIndex={1}
        interactions={interactions}
      />
    </BMeshProvider>,
  );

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
          selection: {
            kind: "explicit",
            rowIds: new Set(["r1"]),
            ranges: [
              {
                anchor: { rowId: "r1", columnId: "amount" },
                focus: { rowId: "r1", columnId: "amount" },
              },
            ],
          },
        }),
    });

    renderCell(api, schemaColumn, {}, api.getSnapshot(), [
      (cell) => cell.rowId === "r1" && cell.columnId === "amount",
    ]);

    const cell = screen.getByRole("gridcell");
    expect(cell.getAttribute("data-bmesh-column-id")).toBe("amount");
    expect(cell.getAttribute("data-bmesh-column-type")).toBe("number");
    expect(cell.getAttribute("data-bmesh-focused")).toBe("true");
    expect(cell.getAttribute("aria-current")).toBe("true");
    expect(cell.getAttribute("aria-selected")).toBe("true");
    expect(cell.className).toContain("bmesh-cell-focused");
    expect(cell.className).toContain("bmesh-cell-selected");
    expect(cell.className).toContain("bmesh-cell-range-selected");
  });

  it("marks a cell selected when an all-matching selection includes its data row", () => {
    const snapshot = makeSnapshot({
      selection: { kind: "all-matching", scope: {}, excludedRowIds: new Set(["other"]) },
    });
    const api = makeApi({ getSnapshot: () => snapshot });
    renderCell(api, schemaColumn, {}, snapshot);
    expect(screen.getByRole("gridcell").className).toContain("bmesh-cell-selected");
  });

  it("lets DefaultTextCell own per-cell subscriptions for default rendering", () => {
    const subscribeRow = vi.fn(() => () => {});
    const api = makeApi({ subscribeRow });

    renderCell(api, schemaColumn);

    expect(subscribeRow).not.toHaveBeenCalled();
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
      rowListeners[0]?.();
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
    render(
      <BMeshProvider
        value={{ api: makeApi({ getSnapshot: () => snapshot }), customRenderers: {} } as never}
      >
        <Cell
          api={makeApi({ getSnapshot: () => snapshot })}
          rowId="r1"
          row={row}
          column={column}
          {...cellStateFor(snapshot, column, [])}
          ariaColIndex={2}
          interactions={interactions}
        />
      </BMeshProvider>,
    );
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
    render(
      <BMeshProvider value={{ api, customRenderers: {} } as never}>
        <Cell
          api={api}
          rowId="r1"
          row={row}
          column={column}
          {...cellStateFor(makeSnapshot(), column, [])}
          ariaColIndex={2}
          interactions={interactions}
        />
      </BMeshProvider>,
    );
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
    render(
      <BMeshProvider value={{ api, customRenderers: {} } as never}>
        <Cell
          api={api}
          rowId="r1"
          row={row}
          column={column}
          {...cellStateFor(makeSnapshot(), column, [])}
          ariaColIndex={1}
          interactions={interactions}
        />
      </BMeshProvider>,
    );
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
      act(() => rowListeners[0]?.());
      expect(cell.getAttribute("data-bmesh-cell-flash")).toBe("up");

      act(() => vi.advanceTimersByTime(700));
      expect(cell.getAttribute("data-bmesh-cell-flash")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels a pending custom-renderer flash when the pooled node recycles to a new rowId", () => {
    // design §5 Phase 13 edge c: the composer cancels any pending flash timeout on
    // recycle so an index-keyed pooled node never flashes for the wrong rowId.
    vi.useFakeTimers();
    try {
      let currentRow: Row = row;
      const rowListeners: Array<() => void> = [];
      const change: {
        previousValue: unknown;
        value: unknown;
        direction: "up" | "down" | "neutral";
      } = { previousValue: 5, value: 12, direction: "up" };
      const api = makeApi({
        getCellValue: (_rowId, columnId) => currentRow[columnId as keyof Row],
        getRow: () => currentRow,
        getRenderRow: (id: string) => ({ kind: "data" as const, rowId: id, row: currentRow }),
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
      const snapshot = makeSnapshot();
      const { rerender } = render(
        <BMeshProvider value={{ api, customRenderers: {} } as never}>
          <Cell
            api={api}
            rowId="r1"
            row={row}
            column={column}
            {...cellStateFor(snapshot, column, [])}
            ariaColIndex={1}
            interactions={interactions}
          />
        </BMeshProvider>,
      );
      const cell = screen.getByRole("gridcell");

      // Patch row "r1" -> flash starts but the auto-clear timer has NOT fired yet.
      currentRow = { ...row, amount: 12 };
      act(() => rowListeners[0]?.());
      expect(cell.getAttribute("data-bmesh-cell-flash")).toBe("up");

      // Recycle the SAME pooled node to a different rowId mid-flash. The effect
      // cleanup must cancel the pending flash so it never lingers on the wrong row.
      const r2: Row = { id: "r2", amount: 99, quantity: 1 };
      currentRow = r2;
      act(() =>
        rerender(
          <BMeshProvider value={{ api, customRenderers: {} } as never}>
            <Cell
              api={api}
              rowId="r2"
              row={r2}
              column={column}
              {...cellStateFor(snapshot, column, [])}
              ariaColIndex={1}
              interactions={interactions}
            />
          </BMeshProvider>,
        ),
      );

      expect(cell.getAttribute("data-bmesh-cell-flash")).toBeNull();

      // The cancelled timer must not fire later and re-add the attribute for the old row.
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
      rowListeners[0]?.();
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
    render(
      <BMeshProvider value={{ api, customRenderers: {} } as never}>
        <Cell
          api={api}
          rowId="r1"
          row={row}
          column={column}
          {...cellStateFor(makeSnapshot(), column, [])}
          ariaColIndex={1}
          interactions={interactions}
          requestConfirm={confirm}
        />
      </BMeshProvider>,
    );
    act(() => screen.getByRole("button", { name: "Delete" }).click());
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
