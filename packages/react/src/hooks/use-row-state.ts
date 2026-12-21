import { useCallback, useSyncExternalStore } from "react";
import type { GridApi } from "@bmesh/core";
import { gridSourceOf, type RowState } from "../store/grid-source";
import { useResolvedApi } from "./use-grid-selector";

export type { RowState } from "../store/grid-source";

/**
 * Per-row render state (selected, focused column, open, highlights, range spans) from the
 * `rowState` channel (§7.7). Re-renders only when this row's state changes. The grid's own rows
 * do not use this hook: their composer writes the state to the DOM without a render.
 */
export function useRowState(rowId: string): RowState;
export function useRowState<TRow>(api: GridApi<TRow>, rowId: string): RowState;
export function useRowState<TRow>(first: GridApi<TRow> | string, second?: string): RowState {
  const api = useResolvedApi(typeof first === "string" ? undefined : first);
  const rowId = typeof first === "string" ? first : (second as string);
  const source = gridSourceOf(api);
  const subscribe = useCallback(
    (listener: () => void) => source.subscribeRowState(rowId, listener),
    [source, rowId],
  );
  const get = () => source.getRowState(rowId);
  return useSyncExternalStore(subscribe, get, get);
}
