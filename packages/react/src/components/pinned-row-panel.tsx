import {
  defaultFormatValue,
  deriveCellClasses,
  deriveCellStyle,
  deriveRowClasses,
  deriveRowStyle,
  getColumnValue,
  type CellFormatConfig,
  type FormatContext,
  type GridSnapshot,
  type NormalizedColumn,
} from "@hbfs-grid/core";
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
  const cellConfigFor = (column: NormalizedColumn<TRow>): CellFormatConfig<TRow> | undefined => {
    const overlay = column.overlay;
    if (!overlay) return undefined;
    if (
      overlay.cellClassName === undefined &&
      overlay.cellClassRules === undefined &&
      overlay.cellStyle === undefined
    ) {
      return undefined;
    }
    return {
      ...(overlay.cellClassName !== undefined ? { cellClassName: overlay.cellClassName } : {}),
      ...(overlay.cellClassRules !== undefined ? { cellClassRules: overlay.cellClassRules } : {}),
      ...(overlay.cellStyle !== undefined ? { cellStyle: overlay.cellStyle } : {}),
    };
  };
  const renderGridCell = (row: TRow, column: NormalizedColumn<TRow>, ariaColIndex: number) => {
    const value =
      column.kind === "schema"
        ? getColumnValue(column.column, row)
        : column.overlay.valueGetter?.(row);
    const config = cellConfigFor(column);
    const cellClasses = config ? deriveCellClasses(config, value, row, formatContext) : [];
    const cellStyle = config ? deriveCellStyle(config, value, row, formatContext) : undefined;
    return (
      <div
        key={column.id}
        role="gridcell"
        aria-colindex={ariaColIndex}
        className={["hbfs-grid-cell", ...cellClasses].join(" ")}
        data-hbfs-grid-column-id={column.id}
        style={{ width: columnLayout.widths[column.id] ?? 120, ...cellStyle }}
      >
        {renderCell?.(row, column.id) ?? cellText(row, column, formatContext)}
      </div>
    );
  };

  return (
    <div
      role="rowgroup"
      className={`hbfs-grid-pinned-panel hbfs-grid-pinned-${position}`}
      data-hbfs-grid-pinned-position={position}
    >
      {pinnedRows.map((row, index) => {
        const rowId = getRowId(row);
        const ariaRowIndex =
          position === "top"
            ? index + 2
            : snapshot.totalCount === undefined
              ? undefined
              : snapshot.pinnedTop.length + snapshot.totalCount + index + 2;
        const rowClasses = snapshot.rowFormat
          ? deriveRowClasses(snapshot.rowFormat, row, formatContext)
          : [];
        const rowStyle = snapshot.rowFormat
          ? deriveRowStyle(snapshot.rowFormat, row, formatContext)
          : undefined;
        return (
          <div
            key={rowId}
            className="hbfs-grid-pinned-row-positioner"
            style={{ position: "relative", height: viewport.rowHeight, width: "100%" }}
          >
            <div
              role="row"
              aria-rowindex={ariaRowIndex}
              data-hbfs-grid-pinned-row-id={rowId}
              className={["hbfs-grid-pinned-row", ...rowClasses].join(" ")}
              style={rowStyle}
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
              <div className="hbfs-grid-row-main hbfs-grid-pinned-row-main">
                <div
                  className="hbfs-grid-row-inner"
                  style={{
                    width: horizontalWindow.totalWidth,
                    transform: `translateX(${-viewport.scrollLeft}px)`,
                  }}
                >
                  {mainColumns.map((column, columnIndex) => (
                    <div
                      key={column.id}
                      className="hbfs-grid-cell-positioner"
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
          </div>
        );
      })}
    </div>
  );
};
