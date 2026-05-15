import { useLayoutEffect, useRef } from "react";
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
  const textNodeRef = useRef<Text | null>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    let textNode = textNodeRef.current;
    if (!textNode || textNode.parentNode !== element) {
      textNode = document.createTextNode("");
      element.textContent = "";
      element.append(textNode);
      textNodeRef.current = textNode;
    }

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
    />
  );
};
