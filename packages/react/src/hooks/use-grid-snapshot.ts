import { useSyncExternalStore } from "react";
import type { GridApi, GridSnapshot } from "@bgrid/core";

export const useGridSnapshot = <TRow>(api: GridApi<TRow>): GridSnapshot<TRow> =>
  useSyncExternalStore(api.subscribe, api.getSnapshot, api.getSnapshot);
