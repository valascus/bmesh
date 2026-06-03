import { useLayoutEffect, useState } from "react";
import {
  createGrid,
  type CreateGridOptions,
  type GridApi,
  type PersistedGridState,
} from "@hbfs-grid/core";
import type { ReactColumnOverlay } from "../types/react-column-overlay";

export type UseGridApiOptions<TRow> = Omit<
  CreateGridOptions<TRow>,
  "columns" | "enabled" | "scheduler"
> & {
  columns?: readonly ReactColumnOverlay<TRow>[];
  enabled?: boolean;
};

interface GridApiEntry<TRow> {
  api: GridApi<TRow>;
  adapter: UseGridApiOptions<TRow>["adapter"];
  getRowId: UseGridApiOptions<TRow>["getRowId"];
  columns: readonly ReactColumnOverlay<TRow>[] | undefined;
  initialState: PersistedGridState<TRow> | undefined;
  shouldAutoStart: boolean;
}

const createEntry = <TRow>(options: UseGridApiOptions<TRow>): GridApiEntry<TRow> => ({
  api: createGrid<TRow>({ ...options, enabled: false }),
  adapter: options.adapter,
  getRowId: options.getRowId,
  columns: options.columns,
  initialState: options.initialState,
  shouldAutoStart: options.enabled !== false,
});

const hasSameGridIdentity = <TRow>(
  entry: GridApiEntry<TRow>,
  options: UseGridApiOptions<TRow>,
): boolean =>
  entry.adapter === options.adapter &&
  entry.getRowId === options.getRowId &&
  entry.columns === options.columns &&
  entry.initialState === options.initialState;

export const useGridApi = <TRow>(options: UseGridApiOptions<TRow>): GridApi<TRow> => {
  const [entry, setEntry] = useState(() => createEntry(options));
  const stale = !hasSameGridIdentity(entry, options);

  useLayoutEffect(() => {
    if (!stale) return;
    setEntry(createEntry(options));
  }, [stale, options.adapter, options.getRowId, options.columns, options.initialState]);

  useLayoutEffect(() => {
    if (stale) return;
    if (entry.shouldAutoStart) entry.api.start();
    return () => {
      entry.api.destroy();
    };
  }, [entry, stale]);

  return entry.api;
};
