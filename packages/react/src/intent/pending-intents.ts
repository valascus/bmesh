import { useEffect } from "react";
import type { GridApi } from "@bgrid/core";
import type { RowElementMap } from "./row-element-map";

const columnSelector = (columnId: string): string => {
  const escaped = columnId
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\A ")
    .replace(/\r/g, "\\D ")
    .replace(/\f/g, "\\C ");
  return `[data-bgrid-column-id="${escaped}"]`;
};

const findCellByColumnId = (row: HTMLElement | undefined, columnId: string): HTMLElement | null => {
  if (!row) return null;
  try {
    return row.querySelector<HTMLElement>(columnSelector(columnId));
  } catch {
    return (
      Array.from(row.querySelectorAll<HTMLElement>("[data-bgrid-column-id]")).find(
        (cell) => cell.dataset.bgridColumnId === columnId,
      ) ?? null
    );
  }
};

export const usePendingIntents = <TRow>(api: GridApi<TRow>, rowMap: RowElementMap): void => {
  const snapshot = api.getSnapshot();
  const scrollRequest = snapshot.pendingScrollRequest;
  const focusRequest = snapshot.pendingFocusRequest;

  useEffect(() => {
    if (!scrollRequest) return;
    const rowElement = rowMap.get(scrollRequest.rowId);
    if (rowElement) {
      const block = scrollRequest.opts?.align === "auto" ? "nearest" : scrollRequest.opts?.align;
      rowElement.scrollIntoView({
        block: block ?? "center",
        behavior: "auto",
      });
    }
    api._ackScrollRequest(scrollRequest.id);
  }, [api, rowMap, scrollRequest]);

  useEffect(() => {
    if (!focusRequest) return;
    const row = rowMap.get(focusRequest.rowId);
    const target =
      focusRequest.columnId !== undefined ? findCellByColumnId(row, focusRequest.columnId) : row;
    (target ?? row)?.focus();
    api._ackFocusRequest(focusRequest.id);
  }, [api, rowMap, focusRequest]);
};
