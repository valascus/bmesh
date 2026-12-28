import type { Query } from "../adapter/query";
import type { ColumnFiltersState } from "../filtering/column-filter-model";
import type { ExpansionDefault } from "../group-tree/group-tree";
import type { SerializedSelection } from "../selection/sel";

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
/** A state as an app stored it. Only the current version is read. */
export type PersistedGridState<TRow> = GridStateV3<TRow>;
export type SavedGridState<TRow> = GridStateV3<TRow>;

/** Why a saved state cannot be read. One without a version is read as the current one. */
export const versionError = (state: object): string | undefined => {
  const { version = 3 } = state as { readonly version?: unknown };
  return version === 3
    ? undefined
    : `A saved state of version ${String(version)} is not read: only version 3 is.`;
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

/**
 * What a grid starts with (`initialState`): a saved state, or any part of one, also of its `columns`.
 * What it does not say, or says as `undefined`, is as in a grid without it.
 */
export type InitialGridState<TRow> = ClearableGridStatePatch<TRow> & { version?: 3 };
