import { useSyncExternalStore } from "react";
import type { GridApi, GridSnapshot } from "@hbfs-grid/core";

export const useGridSnapshot = <TRow>(api: GridApi<TRow>): GridSnapshot<TRow> =>
  useSyncExternalStore(api.subscribe, api.getSnapshot, api.getSnapshot);
