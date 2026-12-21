import { useCallback, useSyncExternalStore } from "react";
import type { GridApi, RenderRow } from "@bmesh/core";
import { gridSourceOf } from "../store/grid-source";
import { useResolvedApi } from "./use-grid-selector";

/** Until P4's group tree, a group node is today's group `RenderRow`. */
export type GroupNode<TRow = unknown> = Extract<RenderRow<TRow>, { kind: "group" }>;

const groupRowOf = <TRow>(api: GridApi<TRow>, pathKey: string): GroupNode<TRow> | undefined =>
  api
    .getSnapshot()
    .rows.find((row): row is GroupNode<TRow> => row.kind === "group" && row.rowId === pathKey);

/**
 * The group node at `pathKey` from the group channel (§7.7). Returns today's group RenderRow (or
 * undefined while the group is not in the window) until the P4 group tree lands.
 */
export function useGroupNode<TRow = unknown>(pathKey: string): GroupNode<TRow> | undefined;
export function useGroupNode<TRow>(
  api: GridApi<TRow>,
  pathKey: string,
): GroupNode<TRow> | undefined;
export function useGroupNode<TRow>(
  first: GridApi<TRow> | string,
  second?: string,
): GroupNode<TRow> | undefined {
  const api = useResolvedApi(typeof first === "string" ? undefined : first);
  const pathKey = typeof first === "string" ? first : (second as string);
  const source = gridSourceOf(api);
  const subscribe = useCallback(
    (listener: () => void) => source.subscribeGroup(pathKey, listener),
    [source, pathKey],
  );
  const get = () => groupRowOf(api, pathKey);
  return useSyncExternalStore(subscribe, get, get);
}
