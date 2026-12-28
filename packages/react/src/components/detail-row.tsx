import type { ReactNode, SyntheticEvent } from "react";
import { useLayoutEffect, useRef } from "react";
import type { GridApi } from "@bmesh/core";
import { useMeasuredRowHeight } from "../hooks/use-measured-row-height";
import type { RowElementMap } from "../intent/row-element-map";
import type { DetailRendererContext } from "../types/bmesh-props";

export interface DetailRowProps<TRow> {
  api: GridApi<TRow>;
  row: TRow;
  rowId: string;
  parentRowId: string;
  ariaRowIndex: number;
  ariaLevel?: number | undefined;
  offset: number;
  height: number;
  minHeight?: number | undefined;
  maxHeight?: number | undefined;
  renderDetail: (context: DetailRendererContext<TRow>) => ReactNode;
  rowMap?: RowElementMap | undefined;
}

export const DetailRow = <TRow,>({
  api,
  row,
  rowId,
  parentRowId,
  ariaRowIndex,
  ariaLevel,
  offset,
  height,
  minHeight,
  maxHeight,
  renderDetail,
  rowMap,
}: DetailRowProps<TRow>) => {
  const rowRef = useRef<HTMLDivElement>(null);
  const measuredHeight = useMeasuredRowHeight({
    api,
    rowId,
    minHeight,
    maxHeight,
  });

  useLayoutEffect(() => {
    const element = rowRef.current;
    if (!element || !rowMap) return;
    rowMap.set(rowId, element);
    return () => {
      if (rowMap.get(rowId) === element) rowMap.delete(rowId);
    };
  }, [rowMap, rowId]);

  const stopRowEvent = (event: SyntheticEvent) => {
    event.stopPropagation();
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
        ref={rowRef}
        role="row"
        aria-rowindex={ariaRowIndex}
        aria-level={ariaLevel}
        aria-posinset={ariaLevel === undefined ? undefined : 1}
        aria-setsize={ariaLevel === undefined ? undefined : 1}
        data-bmesh-row-id={rowId}
        data-bmesh-parent-row-id={parentRowId}
        className="bmesh-row bmesh-detail-row"
      >
        <div
          role="gridcell"
          className="bmesh-detail-cell"
          onClick={stopRowEvent}
          onDoubleClick={stopRowEvent}
          onPointerDown={stopRowEvent}
          onPointerMove={stopRowEvent}
          onPointerUp={stopRowEvent}
          onPointerCancel={stopRowEvent}
          onKeyDown={stopRowEvent}
        >
          <div ref={measuredHeight.ref} className="bmesh-detail-content">
            {renderDetail({
              api,
              row,
              rowId: parentRowId,
              expanded: true,
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
