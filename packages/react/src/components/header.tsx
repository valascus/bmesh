import type { NormalizedColumn, SortClause } from "@bgrid/core";
import { computeAriaSort } from "../aria/aria-attrs";
import { useGridApiContext } from "../hooks/use-grid-api-context";
import { useGridSnapshot } from "../hooks/use-grid-snapshot";
import { computeHorizontalWindow } from "./horizontal-window";
import { PinnedColumnPane } from "./pinned-column-pane";

export interface HeaderProps {
  prefetchColumns?: number | undefined;
}

const headerText = <TRow,>(column: NormalizedColumn<TRow>): string => {
  if (column.kind === "schema") return column.overlay?.header ?? column.column.header ?? column.id;
  return column.overlay.header ?? column.id;
};

const fieldForSort = <TRow,>(column: NormalizedColumn<TRow>): string | undefined => {
  if (column.kind === "schema" && "field" in column.column) return column.column.field;
  return undefined;
};

const sortForColumn = <TRow,>(
  sort: readonly SortClause<TRow>[] | undefined,
  column: NormalizedColumn<TRow>,
): SortClause<TRow>["direction"] | undefined => {
  const field = fieldForSort(column);
  if (!field) return undefined;
  return sort?.find((clause) => clause.field === field)?.direction;
};

export const Header = <TRow,>({ prefetchColumns = 3 }: HeaderProps) => {
  const api = useGridApiContext<TRow>();
  const snapshot = useGridSnapshot(api);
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
  const sort = api.getState().sort;

  const renderCell = (
    column: NormalizedColumn<TRow>,
    ariaColIndex: number,
    style?: React.CSSProperties,
  ) => (
    <div
      key={column.id}
      role="columnheader"
      aria-colindex={ariaColIndex}
      aria-sort={computeAriaSort(sortForColumn(sort, column))}
      className="bgrid-header-cell"
      data-column-id={column.id}
      style={{ width: columnLayout.widths[column.id], ...style }}
    >
      {headerText(column)}
    </div>
  );

  return (
    <div role="row" aria-rowindex={1} className="bgrid-header">
      <PinnedColumnPane side="start">
        {columnLayout.visibleStart.map((column, index) => renderCell(column, index + 1))}
      </PinnedColumnPane>
      <div className="bgrid-header-main">
        <div
          className="bgrid-header-inner"
          style={{
            width: horizontalWindow.totalWidth,
            transform: `translateX(${-viewport.scrollLeft}px)`,
          }}
        >
          {mainColumns.map((column, index) => {
            const mainIndex = horizontalWindow.firstIndex + index;
            return renderCell(column, columnLayout.visibleStart.length + mainIndex + 1, {
              position: "absolute",
              insetInlineStart: horizontalWindow.offsets[column.id] ?? 0,
            });
          })}
        </div>
      </div>
      <PinnedColumnPane side="end">
        {columnLayout.visibleEnd.map((column, index) =>
          renderCell(
            column,
            columnLayout.visibleStart.length + columnLayout.visibleMain.length + index + 1,
          ),
        )}
      </PinnedColumnPane>
    </div>
  );
};
