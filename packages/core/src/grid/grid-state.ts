import type { Query } from "../adapter/query";
import type { ColumnFiltersState } from "../filtering/column-filter-model";
import type { ExpansionDefault } from "../group-tree/group-tree";
import type { SerializedSelection } from "../selection/sel";
import type { GridStateSelection } from "../selection/selection";

/** A column width in px, or `"auto"`: measured once by the `viewState` option (master plan §7.13). */
export type ColumnWidth = number | "auto";

interface GridStateBase<TRow> {
  columns: {
    order: readonly string[];
    widths: Record<string, ColumnWidth>;
    hidden: readonly string[];
    pinned: Record<string, "start" | "end">;
  };
  sort: Query<TRow>["sort"];
  /**
   * Programmatic filter expression. This is independent from columnFilters
   * and is AND-merged with them before adapter queries.
   */
  filter?: Query<TRow>["filter"];
  columnFilters?: ColumnFiltersState;
  groupBy?: Query<TRow>["groupBy"];
  expandedGroups: readonly string[];
  expandedDetail: readonly string[];
  selection: SerializedSelection;
}

/** A state as saved: its selection may still have the form used before the scoped model. */
export type WithSavedSelection<TRow, TState> = Omit<TState, "selection"> & {
  selection: GridStateSelection<TRow>;
};

export type GridStateV1<TRow> = Omit<GridStateV2<TRow>, "version" | "columnFilters"> & {
  version: 1;
};

export type GridStateV2<TRow> = GridStateBase<TRow> & {
  version: 2;
};

export type GridStateV3<TRow> = GridStateBase<TRow> & {
  version: 3;
  aggregations?: Query<TRow>["aggregations"];
  /**
   * Per-level expansion defaults, the last one repeating for deeper levels. Absent: every level is
   * collapsed. `["expanded"]` is what `expandAllGroups()` saves.
   */
  expansionDefaults?: readonly ExpansionDefault[];
  /** Groups closed at a level that is expanded by default. */
  collapsedGroups?: readonly string[];
};

export type GridState<TRow> = GridStateV3<TRow>;
export type PersistedGridState<TRow> =
  | WithSavedSelection<TRow, GridStateV1<TRow>>
  | WithSavedSelection<TRow, GridStateV2<TRow>>
  | WithSavedSelection<TRow, GridStateV3<TRow>>;
/** The current version, with the selection still as saved (the grid restores it under its query). */
export type SavedGridState<TRow> = WithSavedSelection<TRow, GridStateV3<TRow>>;

export const migrateGridState = <TRow>(state: PersistedGridState<TRow>): SavedGridState<TRow> => {
  if (state.version === 3) return state;
  const { aggregations: _ignored, ...legacyState } = state as PersistedGridState<TRow> & {
    aggregations?: unknown;
  };
  return { ...legacyState, version: 3 };
};

type ClearablePatch<T> = {
  [K in keyof T]?: T[K] | undefined;
};

/**
 * Partial-apply patch shape for `applyState(patch, { partial: true })`.
 *
 * Derived from {@link GridState} (never hand-duplicated, so it cannot drift
 * across state versions): `version` is omitted because a patch is not persisted
 * state, and every field is made optional AND `| undefined`-able so that under
 * `exactOptionalPropertyTypes` a caller can express an explicit clear
 * (`{ filter: undefined }`) distinct from "leave untouched" (key absent).
 * `columns` recurses so individual sub-keys (`order`/`widths`/`hidden`/`pinned`)
 * are each independently clearable.
 */
export type ClearableGridStatePatch<TRow> = ClearablePatch<
  Omit<SavedGridState<TRow>, "version" | "columns">
> & {
  columns?: ClearablePatch<GridState<TRow>["columns"]> | undefined;
};
