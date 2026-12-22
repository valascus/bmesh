import type { GridApi } from "@bmesh/core";
import type { MouseEvent } from "react";

const anchorOf = (event: MouseEvent<HTMLElement>, element: Element = event.currentTarget) => {
  const rect = element.getBoundingClientRect();
  return { x: event.clientX, y: event.clientY, width: rect.width, height: rect.height };
};

export const handleRowContextMenu = <TRow>(
  api: GridApi<TRow>,
  rowId: string,
  event: MouseEvent<HTMLElement>,
): void => {
  // Right-click on a genuinely unselected row selects it; a select-all that already includes this
  // id is left untouched so the bulk scope is not demoted.
  if (!api.isRowSelected(rowId)) api.selectRows([rowId], { replace: true });
  const handled = api._notifyContextMenu({ target: "row", rowId, anchor: anchorOf(event) });
  if (handled) event.preventDefault();
};

export const handleCellContextMenu = <TRow>(
  api: GridApi<TRow>,
  rowId: string,
  columnId: string,
  event: MouseEvent<HTMLElement>,
  /** The cell box the menu anchors to; defaults to `event.currentTarget` (a delegated row
   *  handler passes the resolved cell element). */
  cellElement?: Element,
): void => {
  if (!api.isRowSelected(rowId)) api.selectRows([rowId], { replace: true });
  const handled = api._notifyContextMenu({
    target: "cell",
    rowId,
    columnId,
    anchor: anchorOf(event, cellElement),
  });
  if (handled) event.preventDefault();
  // Stop the event from bubbling to the row handler so a cell target only emits a cell event.
  event.stopPropagation();
};

export const handleHeaderContextMenu = <TRow>(
  api: GridApi<TRow>,
  columnId: string,
  event: MouseEvent<HTMLElement>,
): void => {
  const handled = api._notifyContextMenu({ target: "header", columnId, anchor: anchorOf(event) });
  if (handled) event.preventDefault();
};
