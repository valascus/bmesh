import { useEffect, useRef } from "react";
import type { GridApi } from "@bgrid/core";

export interface DefaultTextCellProps<TRow> {
  api: GridApi<TRow>;
  rowId: string;
  columnId: string;
  crossField: boolean;
  ariaColIndex: number;
}

export const DefaultTextCell = <TRow,>({
  api,
  rowId,
  columnId,
  crossField,
  ariaColIndex,
}: DefaultTextCellProps<TRow>) => {
  const ref = useRef<HTMLDivElement>(null);
  const formatted = api.getFormattedCellValue(rowId, columnId);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const textNode = element.firstChild;
    if (!(textNode instanceof Text)) return;

    const update = () => {
      textNode.nodeValue = api.getFormattedCellValue(rowId, columnId);
    };
    update();

    return crossField
      ? api.subscribeRow(rowId, update)
      : api.subscribeCell(rowId, columnId, update);
  }, [api, rowId, columnId, crossField]);

  return (
    <div
      ref={ref}
      role="gridcell"
      aria-colindex={ariaColIndex}
      className="bgrid-cell"
      data-column-id={columnId}
    >
      {formatted}
    </div>
  );
};
