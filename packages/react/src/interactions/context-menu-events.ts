import type { GridApi } from "@bmesh/core";
import type { MouseEvent } from "react";
import { pointerAnchor, selectForMenu } from "./use-grid-interactions";
import { internalOf } from "../internal-api";

export const handleRowContextMenu = <TRow>(
  api: GridApi<TRow>,
  rowId: string,
  event: MouseEvent<HTMLElement>,
): void => {
  selectForMenu(api, rowId);
  const handled = internalOf(api)._notifyContextMenu({
    target: "row",
    rowId,
    anchor: pointerAnchor(event, event.currentTarget),
  });
  if (handled) event.preventDefault();
};

export const handleCellContextMenu = <TRow>(
  api: GridApi<TRow>,
  rowId: string,
  columnId: string,
  event: MouseEvent<HTMLElement>,
  /** The cell box the menu anchors to; defaults to `event.currentTarget` (a delegated row
   *  handler passes the resolved cell element). */
  cellElement: Element = event.currentTarget,
): void => {
  selectForMenu(api, rowId);
  const handled = internalOf(api)._notifyContextMenu({
    target: "cell",
    rowId,
    columnId,
    anchor: pointerAnchor(event, cellElement),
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
  const handled = internalOf(api)._notifyContextMenu({
    target: "header",
    columnId,
    anchor: pointerAnchor(event, event.currentTarget),
  });
  if (handled) event.preventDefault();
};
