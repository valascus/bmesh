import { useLayoutEffect, useRef } from "react";
import type { HTMLAttributes } from "react";
import type { GridApi } from "@bgrid/core";

export type DefaultTextCellInteractions = Pick<
  HTMLAttributes<HTMLDivElement>,
  "onPointerDown" | "onPointerMove" | "onPointerUp" | "onPointerCancel"
>;

export interface DefaultTextCellProps<TRow> {
  api: GridApi<TRow>;
  rowId: string;
  columnId: string;
  columnType: string;
  crossField: boolean;
  ariaColIndex: number;
  ariaSelected: boolean;
  ariaCurrent: boolean;
  className: string;
  dataFocused: boolean;
  interactions: DefaultTextCellInteractions;
  composerRef?: (element: HTMLElement | null) => void;
}

export const DefaultTextCell = <TRow,>({
  api,
  rowId,
  columnId,
  columnType,
  crossField,
  ariaColIndex,
  ariaSelected,
  ariaCurrent,
  className,
  dataFocused,
  interactions,
  composerRef,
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
      ref={(element) => {
        ref.current = element;
        composerRef?.(element);
      }}
      role="gridcell"
      aria-colindex={ariaColIndex}
      aria-selected={ariaSelected ? true : undefined}
      aria-current={ariaCurrent ? "true" : undefined}
      tabIndex={ariaCurrent ? -1 : undefined}
      className={className}
      data-bgrid-column-id={columnId}
      data-bgrid-column-type={columnType}
      data-bgrid-focused={dataFocused ? "true" : undefined}
      {...interactions}
    />
  );
};
