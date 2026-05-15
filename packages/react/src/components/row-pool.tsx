import { useLayoutEffect, useRef } from "react";
import type { GridApi, NormalizedColumn } from "@bgrid/core";
import { computeAriaColIndex, computeAriaRowIndex } from "../aria/aria-attrs";
import { useGridApiContext } from "../hooks/use-grid-api-context";
import { useGridSnapshot } from "../hooks/use-grid-snapshot";
import { useRowElementMap } from "../intent/row-element-map";
import type { RowElementMap } from "../intent/row-element-map";
import { Cell } from "./cell";
import { computeHorizontalWindow } from "./horizontal-window";
import { PinnedColumnPane } from "./pinned-column-pane";

export interface RowPoolProps {
  prefetchColumns?: number | undefined;
}

interface VirtualRowProps<TRow> {
  api: GridApi<TRow>;
  row: TRow;
  rowId: string;
  absoluteIndex: number;
  rowHeight: number;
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
  rowMap: RowElementMap;
}

const VirtualRow = <TRow,>({
  api,
  row,
  rowId,
  absoluteIndex,
  rowHeight,
  columns,
  widths,
  horizontalOffsets,
  horizontalTotalWidth,
  scrollLeft,
  mainFirstIndex,
  rowMap,
}: VirtualRowProps<TRow>) => {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    rowMap.set(rowId, element);
    return () => {
      if (rowMap.get(rowId) === element) rowMap.delete(rowId);
    };
  }, [rowMap, rowId]);

  const notifyClick = (event: React.MouseEvent<HTMLDivElement>) => {
    api._notifyRowClick(rowId, {
      shift: event.shiftKey,
      ctrl: event.ctrlKey,
      meta: event.metaKey,
      alt: event.altKey,
    });
  };

  const notifyFocus = () => {
    api._notifyRowFocus(rowId, "mouse");
  };

  return (
    <div
      ref={ref}
      role="row"
      aria-rowindex={computeAriaRowIndex(absoluteIndex)}
      tabIndex={-1}
      data-row-id={rowId}
      className="bgrid-row"
      style={{
        insetBlockStart: 0,
        height: rowHeight,
        transform: `translateY(${absoluteIndex * rowHeight}px)`,
      }}
      onClick={notifyClick}
      onFocus={notifyFocus}
    >
      <PinnedColumnPane side="start">
        {columns.start.map((column, index) => (
          <Cell
            key={column.id}
            api={api}
            rowId={rowId}
            row={row}
            column={column}
            ariaColIndex={computeAriaColIndex({
              pane: "start",
              index,
              visibleStartCount: columns.start.length,
              visibleMainCount: columns.totalMainCount,
            })}
          />
        ))}
      </PinnedColumnPane>
      <div className="bgrid-row-main">
        <div
          className="bgrid-row-inner"
          style={{ width: horizontalTotalWidth, transform: `translateX(${-scrollLeft}px)` }}
        >
          {columns.main.map((column, index) => {
            return (
              <div
                key={column.id}
                className="bgrid-cell-positioner"
                style={{
                  position: "absolute",
                  insetInlineStart: horizontalOffsets[column.id] ?? 0,
                  width: widths[column.id],
                }}
              >
                <Cell
                  api={api}
                  rowId={rowId}
                  row={row}
                  column={column}
                  ariaColIndex={computeAriaColIndex({
                    pane: "main",
                    index,
                    mainFirstIndex,
                    visibleStartCount: columns.start.length,
                    visibleMainCount: columns.totalMainCount,
                  })}
                />
              </div>
            );
          })}
        </div>
      </div>
      <PinnedColumnPane side="end">
        {columns.end.map((column, index) => (
          <Cell
            key={column.id}
            api={api}
            rowId={rowId}
            row={row}
            column={column}
            ariaColIndex={computeAriaColIndex({
              pane: "end",
              index,
              visibleStartCount: columns.start.length,
              visibleMainCount: columns.totalMainCount,
            })}
          />
        ))}
      </PinnedColumnPane>
    </div>
  );
};

export const RowPool = <TRow,>({ prefetchColumns = 3 }: RowPoolProps) => {
  const api = useGridApiContext<TRow>();
  const rowMap = useRowElementMap();
  const snapshot = useGridSnapshot(api);
  const { viewport, rows, rowsStartIndex, rowIdByIndex, columnLayout } = snapshot;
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

  return (
    <>
      {rows.map((row, index) => {
        const rowId = rowIdByIndex[index];
        if (rowId === undefined) return null;
        return (
          <VirtualRow
            // Keep pool slots keyed by visible index so React recycles row DOM while scrolling.
            key={index}
            api={api}
            row={row}
            rowId={rowId}
            absoluteIndex={rowsStartIndex + index}
            rowHeight={viewport.rowHeight}
            columns={{
              start: columnLayout.visibleStart,
              main: mainColumns,
              end: columnLayout.visibleEnd,
              totalMainCount: columnLayout.visibleMain.length,
            }}
            widths={columnLayout.widths}
            horizontalOffsets={horizontalWindow.offsets}
            horizontalTotalWidth={horizontalWindow.totalWidth}
            scrollLeft={viewport.scrollLeft}
            mainFirstIndex={horizontalWindow.firstIndex}
            rowMap={rowMap}
          />
        );
      })}
    </>
  );
};
