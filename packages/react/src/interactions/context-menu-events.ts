import type { GridApi } from "@hbfs-grid/core";
import { isRowSelected } from "@hbfs-grid/core";
import type { MouseEvent } from "react";

const anchorOf = (event: MouseEvent<HTMLElement>) => {
  const rect = event.currentTarget.getBoundingClientRect();
  return { x: event.clientX, y: event.clientY, width: rect.width, height: rect.height };
};

export const handleRowContextMenu = <TRow>(
  api: GridApi<TRow>,
  rowId: string,
  event: MouseEvent<HTMLElement>,
): void => {
  const selection = api.getSnapshot().selection;
  // Right-click on a genuinely unselected row selects it; an all-matching row that already
  // includes this id is left untouched so the bulk scope is not demoted.
  if (!isRowSelected(selection, rowId)) {
    api.setSelection({ kind: "explicit", rowIds: new Set([rowId]), rowAnchorId: rowId });
  }
  const handled = api._notifyContextMenu({ target: "row", rowId, anchor: anchorOf(event) });
  if (handled) event.preventDefault();
};

export const handleCellContextMenu = <TRow>(
  api: GridApi<TRow>,
  rowId: string,
  columnId: string,
  event: MouseEvent<HTMLElement>,
): void => {
  const selection = api.getSnapshot().selection;
  if (!isRowSelected(selection, rowId)) {
    api.setSelection({ kind: "explicit", rowIds: new Set([rowId]), rowAnchorId: rowId });
  }
  const handled = api._notifyContextMenu({
    target: "cell",
    rowId,
    columnId,
    anchor: anchorOf(event),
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
