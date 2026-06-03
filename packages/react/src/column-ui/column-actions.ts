import {
  cycleSort,
  type AdapterResult,
  type Field,
  type GridApi,
  type GridSnapshot,
  type NormalizedColumn,
  type SortClause,
  ok,
} from "@hbfs-grid/core";

export interface CycleColumnSortOptions {
  multi?: boolean;
}

const visibleColumns = <TRow>(snapshot: GridSnapshot<TRow>): readonly NormalizedColumn<TRow>[] => [
  ...snapshot.columnLayout.visibleStart,
  ...snapshot.columnLayout.visibleMain,
  ...snapshot.columnLayout.visibleEnd,
];

const nextVisibleColumnId = <TRow>(
  snapshot: GridSnapshot<TRow>,
  columnId: string,
): string | undefined => {
  const columns = visibleColumns(snapshot);
  const index = columns.findIndex((column) => column.id === columnId);
  if (index === -1) return columns.find((column) => column.id !== columnId)?.id;

  return (
    columns.slice(index + 1).find((column) => column.id !== columnId)?.id ??
    columns
      .slice(0, index)
      .reverse()
      .find((column) => column.id !== columnId)?.id
  );
};

export const cycleColumnSort = <TRow>(
  api: GridApi<TRow>,
  field: Field<TRow>,
  options: CycleColumnSortOptions = {},
): AdapterResult<void> =>
  api.setSort(
    cycleSort({
      sort: api.getState().sort,
      field,
      multi: options.multi ?? false,
    }),
  );

export const clearColumnSort = <TRow>(
  api: GridApi<TRow>,
  field: Field<TRow>,
): AdapterResult<void> => {
  const sort = api.getState().sort?.filter((clause) => clause.field !== field);
  return api.setSort(sort && sort.length > 0 ? sort : undefined);
};

export const clearAllSorts = <TRow>(api: GridApi<TRow>): AdapterResult<void> =>
  api.setSort(undefined);

export const setColumnSortDirection = <TRow>(
  api: GridApi<TRow>,
  field: Field<TRow>,
  direction: SortClause<TRow>["direction"],
): AdapterResult<void> => {
  const sort = api.getState().sort ?? [];
  const hasColumnSort = sort.some((clause) => clause.field === field);
  const next = hasColumnSort
    ? sort.map((clause) => (clause.field === field ? { ...clause, direction } : clause))
    : [...sort, { field, direction }];

  return api.setSort(next);
};

export const groupColumn = <TRow>(api: GridApi<TRow>, field: Field<TRow>): AdapterResult<void> => {
  const groupBy = api.getState().groupBy ?? [];
  if (groupBy.some((clause) => clause.field === field)) return ok(undefined);
  return api.setGroupBy([...groupBy, { field }]);
};

export const ungroupColumn = <TRow>(
  api: GridApi<TRow>,
  field: Field<TRow>,
): AdapterResult<void> => {
  const groupBy = api.getState().groupBy ?? [];
  const next = groupBy.filter((clause) => clause.field !== field);
  if (next.length === groupBy.length) return ok(undefined);
  return api.setGroupBy(next.length > 0 ? next : undefined);
};

export const pinColumnStart = <TRow>(api: GridApi<TRow>, columnId: string): AdapterResult<void> =>
  api.setColumnPinning(columnId, "start");

export const pinColumnEnd = <TRow>(api: GridApi<TRow>, columnId: string): AdapterResult<void> =>
  api.setColumnPinning(columnId, "end");

export const unpinColumn = <TRow>(api: GridApi<TRow>, columnId: string): AdapterResult<void> =>
  api.setColumnPinning(columnId, null);

export const hideColumn = <TRow>(api: GridApi<TRow>, columnId: string): AdapterResult<void> => {
  const snapshot = api.getSnapshot();
  const focusedCell = snapshot.focusedCell;
  const focusTargetColumnId =
    focusedCell?.columnId === columnId ? nextVisibleColumnId(snapshot, columnId) : undefined;
  const result = api.setColumnVisibility(columnId, false);
  if (!result.ok) return result;

  if (focusedCell && focusTargetColumnId) {
    return api.focusCell(focusedCell.rowId, focusTargetColumnId);
  }

  return result;
};

export const setColumnWidth = <TRow>(
  api: GridApi<TRow>,
  columnId: string,
  width: number,
): AdapterResult<void> => api.setColumnWidth(columnId, width);
