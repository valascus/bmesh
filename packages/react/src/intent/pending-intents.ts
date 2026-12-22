import { useEffect } from "react";
import type { GridApi } from "@bmesh/core";
import { useSnapshotSelector as useGridSelector } from "../hooks/use-grid-selector";
import type { RowElementMap } from "./row-element-map";

const columnSelector = (columnId: string): string => {
  const escaped = columnId
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\A ")
    .replace(/\r/g, "\\D ")
    .replace(/\f/g, "\\C ");
  return `[data-bmesh-column-id="${escaped}"]`;
};

const findCellByColumnId = (row: HTMLElement | undefined, columnId: string): HTMLElement | null => {
  if (!row) return null;
  try {
    return row.querySelector<HTMLElement>(columnSelector(columnId));
  } catch {
    return (
      Array.from(row.querySelectorAll<HTMLElement>("[data-bmesh-column-id]")).find(
        (cell) => cell.dataset.bmeshColumnId === columnId,
      ) ?? null
    );
  }
};

export const usePendingIntents = <TRow>(api: GridApi<TRow>, rowMap: RowElementMap): void => {
  // Own subscription: GridView no longer re-renders on every snapshot. While a scroll request is
  // pending, the projected window (`rowIdByIndex`) re-runs the scroll effect after an
  // off-projection scroll mounts the target row so it can be DOM-refined.
  const { scrollRequest, focusRequest, projectionKey } = useGridSelector(
    api,
    (snapshot) => ({
      scrollRequest: snapshot.pendingScrollRequest,
      focusRequest: snapshot.pendingFocusRequest,
      projectionKey: snapshot.pendingScrollRequest ? snapshot.rowIdByIndex.join("\u0000") : "",
    }),
    // Requests are identified by id (a snapshot may carry an equal request in a new object).
    (a, b) =>
      a.scrollRequest?.id === b.scrollRequest?.id &&
      a.focusRequest?.id === b.focusRequest?.id &&
      a.projectionKey === b.projectionKey,
  );

  useEffect(() => {
    if (!scrollRequest) return;
    const rowElement = rowMap.get(scrollRequest.rowId);
    // Off-projection: the row is not mounted yet. Core has set viewport.scrollTop so it will
    // mount on the next projection; defer the ack until then so the DOM refine actually runs.
    if (!rowElement) return;
    const block = scrollRequest.opts?.align === "auto" ? "nearest" : scrollRequest.opts?.align;
    rowElement.scrollIntoView({
      block: block ?? "center",
      behavior: "auto",
    });
    api._ackScrollRequest(scrollRequest.id);
  }, [api, rowMap, scrollRequest, projectionKey]);

  useEffect(() => {
    if (!focusRequest) return;
    const row = rowMap.get(focusRequest.rowId);
    const target =
      focusRequest.columnId !== undefined ? findCellByColumnId(row, focusRequest.columnId) : row;
    // A group row has one cell for the columns without a value of their own.
    (target ?? row?.querySelector<HTMLElement>("[data-bmesh-group-cell]") ?? row)?.focus();
    api._ackFocusRequest(focusRequest.id);
  }, [api, rowMap, focusRequest]);
};
