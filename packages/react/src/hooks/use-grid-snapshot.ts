import { useSyncExternalStore } from "react";
import type { GridApi, GridSnapshot } from "@bmesh/core";

export const useGridSnapshot = <TRow>(api: GridApi<TRow>): GridSnapshot<TRow> =>
  useSyncExternalStore(api.subscribe, api.getSnapshot, api.getSnapshot);
