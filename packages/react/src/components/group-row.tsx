import type { AggregationResult, NormalizedColumn } from "@bmesh/core";
import { computeAriaColIndex } from "../aria/aria-attrs";
import { useScrollXStrip } from "./horizontal-window";
import { useGridMessages } from "../i18n/use-grid-messages";
import { PinnedColumnPane } from "./pinned-column-pane";

export interface GroupRowProps<TRow = unknown> {
  rowId: string;
  level: number;
  expanded: boolean;
  label: string;
  rowCount: number;
  aggregations: AggregationResult;
  ariaRowIndex: number;
  offset: number;
  height: number;
  columns: {
    start: readonly NormalizedColumn<TRow>[];
    main: readonly NormalizedColumn<TRow>[];
    end: readonly NormalizedColumn<TRow>[];
    totalMainCount: number;
  };
  widths: Readonly<Record<string, number>>;
  horizontalOffsets: Readonly<Record<string, number>>;
  horizontalTotalWidth: number;
  /** @deprecated Horizontal scroll is applied through the `--bmesh-scroll-x` CSS variable. */
  scrollLeft?: number;
  mainFirstIndex: number;
  onToggle: () => void;
}

export const GroupRow = <TRow,>({
  rowId,
  level,
  expanded,
  label,
  rowCount,
  aggregations,
  ariaRowIndex,
  offset,
  height,
  columns,
  widths,
  horizontalOffsets,
  horizontalTotalWidth,
  mainFirstIndex,
  onToggle,
}: GroupRowProps<TRow>) => {
  const scrollXStrip = useScrollXStrip();
  const format = useGridMessages();
  const firstCellId = columns.start[0]?.id ?? columns.main[0]?.id ?? columns.end[0]?.id;
  const renderCell = (column: NormalizedColumn<TRow>, ariaColIndex: number, groupCell: boolean) => {
    const hasAggregation = Object.prototype.hasOwnProperty.call(aggregations, column.id);
    const aggregation = aggregations[column.id];
    return (
      <div
        key={column.id}
        role="gridcell"
        aria-colindex={ariaColIndex}
        className={groupCell ? "bmesh-cell bmesh-group-cell" : "bmesh-cell bmesh-group-aggregation"}
        data-bmesh-column-id={column.id}
        style={{ width: widths[column.id] ?? 120 }}
      >
        {groupCell ? (
          <>
            <button
              type="button"
              className="bmesh-group-toggle"
              aria-expanded={expanded}
              aria-label={format(expanded ? "bmesh.group.collapse" : "bmesh.group.expand", {
                label,
              })}
              onClick={onToggle}
            >
              <span aria-hidden="true">{expanded ? "▾" : "▸"}</span>
              <span>{label}</span>
            </button>
            <span
              className="bmesh-group-count"
              title={format("bmesh.group.itemCount", { count: rowCount })}
            >
              {rowCount}
            </span>
          </>
        ) : hasAggregation ? (
          String(aggregation)
        ) : null}
      </div>
    );
  };

  return (
    <div
      className="bmesh-row-positioner"
      style={{
        position: "absolute",
        insetInlineStart: 0,
        insetBlockStart: 0,
        height,
        width: "100%",
        transform: `translateY(${offset}px)`,
      }}
    >
      <div
        role="row"
        aria-rowindex={ariaRowIndex}
        aria-level={level + 1}
        aria-expanded={expanded}
        data-bmesh-row-id={rowId}
        className="bmesh-row bmesh-group-row"
      >
        <PinnedColumnPane side="start">
          {columns.start.map((column, index) =>
            renderCell(
              column,
              computeAriaColIndex({
                pane: "start",
                index,
                visibleStartCount: columns.start.length,
                visibleMainCount: columns.totalMainCount,
              }),
              column.id === firstCellId,
            ),
          )}
        </PinnedColumnPane>
        <div className="bmesh-row-main bmesh-group-row-main">
          <div
            ref={scrollXStrip}
            className="bmesh-row-inner"
            style={{ width: horizontalTotalWidth }}
          >
            {columns.main.map((column, index) => (
              <div
                key={column.id}
                className="bmesh-cell-positioner"
                style={{
                  position: "absolute",
                  insetInlineStart: horizontalOffsets[column.id] ?? 0,
                  width: widths[column.id] ?? 120,
                }}
              >
                {renderCell(
                  column,
                  computeAriaColIndex({
                    pane: "main",
                    index,
                    mainFirstIndex,
                    visibleStartCount: columns.start.length,
                    visibleMainCount: columns.totalMainCount,
                  }),
                  column.id === firstCellId,
                )}
              </div>
            ))}
          </div>
        </div>
        <PinnedColumnPane side="end">
          {columns.end.map((column, index) =>
            renderCell(
              column,
              computeAriaColIndex({
                pane: "end",
                index,
                visibleStartCount: columns.start.length,
                visibleMainCount: columns.totalMainCount,
              }),
              column.id === firstCellId,
            ),
          )}
        </PinnedColumnPane>
      </div>
    </div>
  );
};
