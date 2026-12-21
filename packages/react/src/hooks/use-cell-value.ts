import { useCallback, useSyncExternalStore } from "react";
import type { GridApi } from "@bmesh/core";
import { gridSourceOf } from "../store/grid-source";
import { useResolvedApi } from "./use-grid-selector";

/**
 * The value of one cell from its `(rowId, columnId)` channel (§6.3). The subscription is stable:
 * it is bound once per `(api, rowId, columnId)`, never per render.
 */
export function useCellValue(rowId: string, columnId: string): unknown;
export function useCellValue<TRow>(api: GridApi<TRow>, rowId: string, columnId: string): unknown;
export function useCellValue<TRow>(
  first: GridApi<TRow> | string,
  second: string,
  third?: string,
): unknown {
  const api = useResolvedApi(typeof first === "string" ? undefined : first);
  const rowId = typeof first === "string" ? first : second;
  const columnId = typeof first === "string" ? second : (third as string);
  const source = gridSourceOf(api);
  const subscribe = useCallback(
    (listener: () => void) => source.subscribeCell(rowId, columnId, listener),
    [source, rowId, columnId],
  );
  const get = () => api.getCellValue(rowId, columnId);
  return useSyncExternalStore(subscribe, get, get);
}
