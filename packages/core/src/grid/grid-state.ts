import type { Query } from "../adapter/query";
import type { ColumnFiltersState } from "../filtering/column-filter-model";
import type { GridStateSelection } from "../selection/selection";

export interface GridState<TRow> {
  version: 2;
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

export type GridStateV1<TRow> = Omit<GridState<TRow>, "version" | "columnFilters"> & {
  version: 1;
};

export type GridStateV2<TRow> = GridState<TRow>;
export type PersistedGridState<TRow> = GridStateV1<TRow> | GridStateV2<TRow>;

export const migrateGridState = <TRow>(state: PersistedGridState<TRow>): GridStateV2<TRow> => {
  if (state.version === 2) return state;
  return { ...state, version: 2 };
};
