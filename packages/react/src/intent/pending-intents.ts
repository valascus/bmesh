import { useEffect } from "react";
import type { GridApi } from "@bgrid/core";
import type { RowElementMap } from "./row-element-map";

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
    rowMap.get(focusRequest.rowId)?.focus();
    api._ackFocusRequest(focusRequest.id);
  }, [api, rowMap, focusRequest]);
};
