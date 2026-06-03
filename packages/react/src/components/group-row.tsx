import type { AggregationResult, NormalizedColumn } from "@hbfs-grid/core";
import { computeAriaColIndex } from "../aria/aria-attrs";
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
  scrollLeft: number;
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
  scrollLeft,
  mainFirstIndex,
  onToggle,
}: GroupRowProps<TRow>) => {
  const firstCellId = columns.start[0]?.id ?? columns.main[0]?.id ?? columns.end[0]?.id;
  const renderCell = (column: NormalizedColumn<TRow>, ariaColIndex: number, groupCell: boolean) => {
    const hasAggregation = Object.prototype.hasOwnProperty.call(aggregations, column.id);
    const aggregation = aggregations[column.id];
    return (
      <div
        key={column.id}
        role="gridcell"
        aria-colindex={ariaColIndex}
        className={
          groupCell
            ? "hbfs-grid-cell hbfs-grid-group-cell"
            : "hbfs-grid-cell hbfs-grid-group-aggregation"
        }
        data-hbfs-grid-column-id={column.id}
        style={{ width: widths[column.id] ?? 120 }}
      >
        {groupCell ? (
          <>
            <button
              type="button"
              className="hbfs-grid-group-toggle"
              aria-expanded={expanded}
              aria-label={`${expanded ? "Collapse" : "Expand"} group ${label}`}
              onClick={onToggle}
            >
              <span aria-hidden="true">{expanded ? "▾" : "▸"}</span>
              <span>{label}</span>
            </button>
            <span className="hbfs-grid-group-count">{rowCount}</span>
          </>
        ) : hasAggregation ? (
          String(aggregation)
        ) : null}
      </div>
    );
  };

  return (
    <div
      className="hbfs-grid-row-positioner"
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
        data-hbfs-grid-row-id={rowId}
        className="hbfs-grid-row hbfs-grid-group-row"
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
        <div className="hbfs-grid-row-main hbfs-grid-group-row-main">
          <div
            className="hbfs-grid-row-inner"
            style={{ width: horizontalTotalWidth, transform: `translateX(${-scrollLeft}px)` }}
          >
            {columns.main.map((column, index) => (
              <div
                key={column.id}
                className="hbfs-grid-cell-positioner"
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
