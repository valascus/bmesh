import {
  defaultFormatValue,
  deriveCellClasses,
  deriveCellStyle,
  deriveRowClasses,
  deriveRowStyle,
  getColumnValue,
  type BMeshMessages,
  type ColumnLayoutState,
  type NormalizedColumn,
  type RowFormatConfig,
  type ViewportState,
} from "@bmesh/core";
import { formatContextOf } from "../rendering/format-context";
import { cellConfigOf, overlayOf } from "./body/custom-cell";
import { computeHorizontalWindow, mainPrefixOf, useScrollXPane } from "./horizontal-window";
import { PinnedColumnPane } from "./pinned-column-pane";

/** The slice of grid state a pinned row panel renders from (never the whole snapshot, §6.3). */
export interface PinnedRowView<TRow> {
  readonly columnLayout: ColumnLayoutState<TRow>;
  readonly viewport: ViewportState;
  readonly locale?: string | undefined;
  readonly messages?: BMeshMessages | undefined;
  readonly rowFormat?: RowFormatConfig<TRow> | undefined;
  readonly totalCount?: number | undefined;
  readonly pinnedTop: readonly TRow[];
  readonly drafts?: { readonly count: number } | undefined;
  /** Default 1: the row of the column headers. */
  readonly headerRows?: number | undefined;
}

export interface PinnedRowPanelProps<TRow> {
  /** Whose clock the formats read. */
  api?: object;
  position: "top" | "bottom";
  rows?: readonly TRow[];
  view: PinnedRowView<TRow>;
  getRowId: (row: TRow) => string;
  renderCell?: (row: TRow, columnId: string) => string;
  prefetchColumns?: number | undefined;
}

export const PinnedRowPanel = <TRow,>({
  api,
  position,
  rows,
  view: snapshot,
  getRowId,
  renderCell,
  prefetchColumns = 3,
}: PinnedRowPanelProps<TRow>) => {
  // The panel is ONE pane container: one --bmesh-scroll-x write per frame (D-P2-1).
  const scrollXPane = useScrollXPane();
  const pinnedRows = rows ?? [];
  if (pinnedRows.length === 0) return null;
  const { columnLayout, viewport } = snapshot;
  const horizontalWindow = computeHorizontalWindow({
    prefix: mainPrefixOf(columnLayout),
    scrollLeft: viewport.scrollLeft,
    containerWidth: viewport.containerWidth,
    prefetchColumns,
  });
  const mainColumns = columnLayout.visibleMain.slice(
    horizontalWindow.firstIndex,
    horizontalWindow.lastIndex + 1,
  );
  // `aria-colindex` of the first main and the first end-pinned column.
  const firstMain = 1 + columnLayout.visibleStart.length;
  const firstEnd = firstMain + columnLayout.visibleMain.length;
  const formatContext = formatContextOf(snapshot, api);
  const renderGridCell = (row: TRow, column: NormalizedColumn<TRow>, ariaColIndex: number) => {
    const value =
      column.kind === "schema"
        ? getColumnValue(column.column, row)
        : column.overlay.valueGetter?.(row);
    const config = cellConfigOf(overlayOf(column));
    const cellClasses = deriveCellClasses(config, value, row, formatContext);
    const cellStyle = deriveCellStyle(config, value, row, formatContext);
    return (
      <div
        key={column.id}
        role="gridcell"
        aria-colindex={ariaColIndex}
        className={["bmesh-cell", ...cellClasses].join(" ")}
        data-bmesh-column-id={column.id}
        style={{ width: columnLayout.widths[column.id] ?? 120, ...cellStyle }}
      >
        {renderCell?.(row, column.id) ?? defaultFormatValue(value, row, column, formatContext)}
      </div>
    );
  };

  return (
    <div
      ref={scrollXPane}
      role="rowgroup"
      className={`bmesh-pinned-panel bmesh-pinned-${position}`}
      data-bmesh-pinned-position={position}
    >
      {pinnedRows.map((row, index) => {
        const rowId = getRowId(row);
        const first = index + 1 + (snapshot.headerRows ?? 1) + (snapshot.drafts?.count ?? 0);
        const ariaRowIndex =
          position === "top"
            ? first
            : snapshot.totalCount === undefined
              ? undefined
              : snapshot.pinnedTop.length + snapshot.totalCount + first;
        const rowClasses = deriveRowClasses(snapshot.rowFormat, row, formatContext);
        const rowStyle = deriveRowStyle(snapshot.rowFormat, row, formatContext);
        return (
          <div
            key={rowId}
            className="bmesh-pinned-row-positioner"
            style={{ position: "relative", height: viewport.rowHeight, width: "100%" }}
          >
            <div
              role="row"
              aria-rowindex={ariaRowIndex}
              data-bmesh-pinned-row-id={rowId}
              className={["bmesh-pinned-row", ...rowClasses].join(" ")}
              style={rowStyle}
            >
              <PinnedColumnPane side="start">
                {columnLayout.visibleStart.map((column, columnIndex) =>
                  renderGridCell(row, column, 1 + columnIndex),
                )}
              </PinnedColumnPane>
              <div className="bmesh-row-main bmesh-pinned-row-main">
                <div
                  className="bmesh-row-inner bmesh-row-strip"
                  style={{ width: horizontalWindow.totalWidth }}
                >
                  {mainColumns.map((column, columnIndex) => (
                    <div
                      key={column.id}
                      className="bmesh-cell-positioner"
                      style={{
                        position: "absolute",
                        insetInlineStart: horizontalWindow.offsets[column.id] ?? 0,
                        width: columnLayout.widths[column.id] ?? 120,
                      }}
                    >
                      {renderGridCell(
                        row,
                        column,
                        firstMain + horizontalWindow.firstIndex + columnIndex,
                      )}
                    </div>
                  ))}
                </div>
              </div>
              <PinnedColumnPane side="end">
                {columnLayout.visibleEnd.map((column, columnIndex) =>
                  renderGridCell(row, column, firstEnd + columnIndex),
                )}
              </PinnedColumnPane>
            </div>
          </div>
        );
      })}
    </div>
  );
};
