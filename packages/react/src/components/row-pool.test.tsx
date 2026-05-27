// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GridApi, GridSnapshot, NormalizedColumn } from "@bgrid/core";
import { BGridProvider } from "../hooks/use-grid-api-context";
import type { GridInteractionHandlers } from "../interactions/use-grid-interactions";
import { RowElementMapProvider } from "../intent/row-element-map";
import { RowPool } from "./row-pool";

interface Row {
  id: string;
  amount: number;
  status: string;
}

afterEach(() => cleanup());

const column = (id: keyof Row): NormalizedColumn<Row> => ({
  kind: "schema",
  id,
  copyable: true,
  column: { id, field: id, type: id === "amount" ? "number" : "string" },
});

const interactions: GridInteractionHandlers = {
  onViewportKeyDown: () => {},
  onRowClick: () => {},
  onCellPointerDown: () => {},
  onCellPointerMove: () => {},
  onCellPointerUp: () => {},
  onCellPointerCancel: () => {},
};

const makeSnapshot = (row: Row, rowsStartIndex: number): GridSnapshot<Row> => ({
  queryState: { kind: "success", viewQueryKey: "v", fetchedAt: 1 },
  rows: [{ kind: "data", rowId: row.id, row }],
  rowsStartIndex,
  rowIdByIndex: [row.id],
  pinnedTop: [],
  pinnedBottom: [],
  totalCount: 100,
  viewport: {
    scrollTop: rowsStartIndex * 32,
    scrollLeft: 0,
    containerHeight: 32,
    containerWidth: 600,
    rowHeight: 32,
  },
  columnLayout: {
    visibleStart: [column("id")],
    visibleMain: [column("amount")],
    visibleEnd: [column("status")],
    hidden: [],
    widths: { id: 80, amount: 120, status: 120 },
    totalWidth: 320,
  },
  highlights: new Map(),
  selection: { kind: "explicit", rowIds: new Set() },
});

describe("<RowPool>", () => {
  it("recycles row DOM by visible index while updating row and column aria indexes", () => {
    let snapshot = makeSnapshot({ id: "r1", amount: 10, status: "open" }, 0);
    const listeners = new Set<() => void>();
    const api = {
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      getSnapshot: () => snapshot,
      getState: () => ({ expandedDetail: [] }),
      getFormattedCellValue: (rowId: string, columnId: string) => `${rowId}:${columnId}`,
      subscribeCell: () => () => {},
      subscribeRow: () => () => {},
      focusCell: () => ({ ok: true, value: undefined }),
      _notifyRowClick: () => {},
      _notifyRowFocus: () => {},
    } as unknown as GridApi<Row>;

    render(
      <BGridProvider value={{ api, customRenderers: {} } as never}>
        <RowElementMapProvider value={new Map()}>
          <RowPool<Row> interactions={interactions} />
        </RowElementMapProvider>
      </BGridProvider>,
    );

    const row = screen.getByRole("row");
    const amountCell = screen.getByRole("gridcell", { name: "r1:amount" });
    expect(row.getAttribute("aria-rowindex")).toBe("2");
    expect(
      screen.getAllByRole("gridcell").map((cell) => cell.getAttribute("aria-colindex")),
    ).toEqual(["1", "2", "3"]);

    snapshot = makeSnapshot({ id: "r2", amount: 20, status: "closed" }, 10);
    act(() => {
      for (const listener of listeners) listener();
    });

    expect(screen.getByRole("row")).toBe(row);
    expect(screen.getByRole("gridcell", { name: "r2:amount" })).toBe(amountCell);
    expect(row.getAttribute("data-bgrid-row-id")).toBe("r2");
    expect(row.getAttribute("aria-rowindex")).toBe("12");
  });

  it("renders detail rows with estimated height and marks the parent expanded", () => {
    const row = { id: "r1", amount: 10, status: "open" };
    const snapshot = {
      ...makeSnapshot(row, 0),
      rows: [
        { kind: "data", rowId: "r1", row },
        { kind: "detail", rowId: "detail:r1", parentRowId: "r1", row },
      ],
      rowIdByIndex: ["r1", "detail:r1"],
      renderRowMetrics: {
        totalHeight: 128,
        offsets: [0, 32],
        heights: [32, 96],
        indexAtOffset: () => 0,
      },
      totalCount: 2,
      viewport: {
        ...makeSnapshot(row, 0).viewport,
        containerHeight: 160,
      },
    } satisfies GridSnapshot<Row>;
    const api = {
      subscribe: () => () => {},
      getSnapshot: () => snapshot,
      getState: () => ({ expandedDetail: ["r1"] }),
      getFormattedCellValue: (rowId: string, columnId: string) => `${rowId}:${columnId}`,
      subscribeCell: () => () => {},
      subscribeRow: () => () => {},
      focusCell: () => ({ ok: true, value: undefined }),
      setRenderRowHeight: vi.fn(() => ({ ok: true, value: undefined })),
      _notifyRowClick: () => {},
      _notifyRowFocus: () => {},
    } as unknown as GridApi<Row>;

    render(
      <BGridProvider value={{ api, customRenderers: {} } as never}>
        <RowElementMapProvider value={new Map()}>
          <RowPool<Row>
            interactions={interactions}
            renderDetail={({ row: detailRow }) => <span>Audit {detailRow.id}</span>}
            detailRowEstimatedHeight={80}
            detailRowMinHeight={48}
            detailRowMaxHeight={240}
          />
        </RowElementMapProvider>
      </BGridProvider>,
    );

    const rows = screen.getAllByRole("row");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.getAttribute("aria-expanded")).toBe("true");
    expect(rows[1]?.getAttribute("data-bgrid-row-id")).toBe("detail:r1");
    expect(rows[1]?.style.height).toBe("96px");
    expect(rows[1]?.style.transform).toBe("translateY(32px)");
    expect(screen.getByRole("gridcell", { name: "Audit r1" })).not.toBeNull();
  });

  it("marks a data row expanded from grid state even when its detail row is outside the window", () => {
    const row = { id: "r1", amount: 10, status: "open" };
    const snapshot = {
      ...makeSnapshot(row, 0),
      rows: [{ kind: "data", rowId: "r1", row }],
      rowIdByIndex: ["r1"],
    } satisfies GridSnapshot<Row>;
    const api = {
      subscribe: () => () => {},
      getSnapshot: () => snapshot,
      getState: () => ({ expandedDetail: ["r1"] }),
      getFormattedCellValue: (rowId: string, columnId: string) => `${rowId}:${columnId}`,
      subscribeCell: () => () => {},
      subscribeRow: () => () => {},
      focusCell: () => ({ ok: true, value: undefined }),
      _notifyRowClick: () => {},
      _notifyRowFocus: () => {},
    } as unknown as GridApi<Row>;

    render(
      <BGridProvider value={{ api, customRenderers: {} } as never}>
        <RowElementMapProvider value={new Map()}>
          <RowPool<Row> interactions={interactions} renderDetail={() => <span>Audit</span>} />
        </RowElementMapProvider>
      </BGridProvider>,
    );

    expect(screen.getByRole("row").getAttribute("aria-expanded")).toBe("true");
  });
});
