import {
  defaultFormatValue,
  getColumnValue,
  type FormatContext,
  type GridSnapshot,
  type NormalizedColumn,
} from "@bgrid/core";
import { computeAriaColIndex } from "../aria/aria-attrs";
import { computeHorizontalWindow } from "./horizontal-window";
import { PinnedColumnPane } from "./pinned-column-pane";

export interface PinnedRowPanelProps<TRow> {
  position: "top" | "bottom";
  rows?: readonly TRow[];
  snapshot: GridSnapshot<TRow>;
  getRowId: (row: TRow) => string;
  renderCell?: (row: TRow, columnId: string) => string;
  prefetchColumns?: number | undefined;
}

const cellText = <TRow,>(
  row: TRow,
  column: NormalizedColumn<TRow>,
  formatContext: FormatContext,
): string => {
  const value =
    column.kind === "schema"
      ? getColumnValue(column.column, row)
      : column.overlay.valueGetter?.(row);
  return defaultFormatValue(value, row, column, formatContext);
};

export const PinnedRowPanel = <TRow,>({
  position,
  rows,
  snapshot,
  getRowId,
  renderCell,
  prefetchColumns = 3,
}: PinnedRowPanelProps<TRow>) => {
  const pinnedRows = rows ?? [];
  if (pinnedRows.length === 0) return null;
  const { columnLayout, viewport } = snapshot;
  const mainIds = columnLayout.visibleMain.map((column) => column.id);
  const horizontalWindow = computeHorizontalWindow({
    order: mainIds,
    widths: columnLayout.widths,
    scrollLeft: viewport.scrollLeft,
    containerWidth: viewport.containerWidth,
    prefetchColumns,
  });
  const mainColumns = columnLayout.visibleMain.slice(
    horizontalWindow.firstIndex,
    horizontalWindow.lastIndex + 1,
  );
  const formatContext: FormatContext = {
    locale: snapshot.locale ?? "en-US",
    messages: snapshot.messages ?? {},
    now: () => Date.now(),
  };
  const renderGridCell = (row: TRow, column: NormalizedColumn<TRow>, ariaColIndex: number) => (
    <div
      key={column.id}
      role="gridcell"
      aria-colindex={ariaColIndex}
      className="bgrid-cell"
      data-bgrid-column-id={column.id}
      style={{ width: columnLayout.widths[column.id] ?? 120 }}
    >
      {renderCell?.(row, column.id) ?? cellText(row, column, formatContext)}
    </div>
  );

  return (
    <div
      role="rowgroup"
      className={`bgrid-pinned-panel bgrid-pinned-${position}`}
      data-bgrid-pinned-position={position}
    >
      {pinnedRows.map((row, index) => {
        const rowId = getRowId(row);
        const ariaRowIndex =
          position === "top"
            ? index + 2
            : snapshot.totalCount === undefined
              ? undefined
              : snapshot.pinnedTop.length + snapshot.totalCount + index + 2;
        return (
          <div
            key={rowId}
            role="row"
            aria-rowindex={ariaRowIndex}
            data-bgrid-pinned-row-id={rowId}
            className="bgrid-pinned-row"
            style={{ height: viewport.rowHeight }}
          >
            <PinnedColumnPane side="start">
              {columnLayout.visibleStart.map((column, columnIndex) =>
                renderGridCell(
                  row,
                  column,
                  computeAriaColIndex({
                    pane: "start",
                    index: columnIndex,
                    visibleStartCount: columnLayout.visibleStart.length,
                    visibleMainCount: columnLayout.visibleMain.length,
                  }),
                ),
              )}
            </PinnedColumnPane>
            <div className="bgrid-row-main bgrid-pinned-row-main">
              <div
                className="bgrid-row-inner"
                style={{
                  width: horizontalWindow.totalWidth,
                  transform: `translateX(${-viewport.scrollLeft}px)`,
                }}
              >
                {mainColumns.map((column, columnIndex) => (
                  <div
                    key={column.id}
                    className="bgrid-cell-positioner"
                    style={{
                      position: "absolute",
                      insetInlineStart: horizontalWindow.offsets[column.id] ?? 0,
                      width: columnLayout.widths[column.id] ?? 120,
                    }}
                  >
                    {renderGridCell(
                      row,
                      column,
                      computeAriaColIndex({
                        pane: "main",
                        index: columnIndex,
                        mainFirstIndex: horizontalWindow.firstIndex,
                        visibleStartCount: columnLayout.visibleStart.length,
                        visibleMainCount: columnLayout.visibleMain.length,
                      }),
                    )}
                  </div>
                ))}
              </div>
            </div>
            <PinnedColumnPane side="end">
              {columnLayout.visibleEnd.map((column, columnIndex) =>
                renderGridCell(
                  row,
                  column,
                  computeAriaColIndex({
                    pane: "end",
                    index: columnIndex,
                    visibleStartCount: columnLayout.visibleStart.length,
                    visibleMainCount: columnLayout.visibleMain.length,
                  }),
                ),
              )}
            </PinnedColumnPane>
          </div>
        );
      })}
    </div>
  );
};
