import type { Query } from "../adapter/query";
import type { ColumnFiltersState } from "../filtering/column-filter-model";
import type { GridStateSelection } from "../selection/selection";

interface GridStateBase<TRow> {
  columns: {
    order: readonly string[];
    widths: Record<string, number>;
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
  selection: GridStateSelection<TRow>;
}

export type GridStateV1<TRow> = Omit<GridStateV2<TRow>, "version" | "columnFilters"> & {
  version: 1;
};

export type GridStateV2<TRow> = GridStateBase<TRow> & {
  version: 2;
};

export type GridStateV3<TRow> = GridStateBase<TRow> & {
  version: 3;
  aggregations?: Query<TRow>["aggregations"];
};

export type GridState<TRow> = GridStateV3<TRow>;
export type PersistedGridState<TRow> = GridStateV1<TRow> | GridStateV2<TRow> | GridStateV3<TRow>;

export const migrateGridState = <TRow>(state: PersistedGridState<TRow>): GridStateV3<TRow> => {
  if (state.version === 3) return state;
  const { aggregations: _ignored, ...legacyState } = state as PersistedGridState<TRow> & {
    aggregations?: unknown;
  };
  return { ...legacyState, version: 3 };
};
