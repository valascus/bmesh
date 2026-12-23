import { useCallback } from "react";
import type { ColumnLayoutState, GridApi, GridSnapshot } from "@bmesh/core";
import { effectiveLayout } from "../columns/money-floor";
import { useSnapshotSelector } from "./use-grid-selector";

/**
 * The columns as they are drawn: the panes, and the widths with the room that amounts need. For rows of an
 * app or a package that have to line up with the columns of the grid. Renders again when they change.
 */
export const useColumnLayout = <TRow>(api: GridApi<TRow>): ColumnLayoutState<TRow> =>
  useSnapshotSelector(
    api,
    useCallback((snapshot: GridSnapshot<TRow>) => effectiveLayout(api, snapshot), [api]),
  );
