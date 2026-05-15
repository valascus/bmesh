import { useSyncExternalStore } from "react";
import { useGridApiContext } from "./use-grid-api-context";

export const useCellValue = <TRow>(rowId: string, columnId: string): unknown => {
  const api = useGridApiContext<TRow>();
  return useSyncExternalStore(
    (listener) => api.subscribeCell(rowId, columnId, listener),
    () => api.getCellValue(rowId, columnId),
    () => api.getCellValue(rowId, columnId),
  );
};
