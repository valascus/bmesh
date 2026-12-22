/** Column references of a grid state (phase v2-01 §1 `query/state-refs.ts`). Pure. */
import type { FilterExpr } from "../adapter/query";
import type { ColumnDef } from "../columns/column-def";
import type { PersistedGridState } from "../grid/grid-state";

export interface ExtractedStateRefs {
  sortIds: readonly string[];
  filterIds: readonly string[];
  groupIds: readonly string[];
  aggIds: readonly string[];
}

/** The field ids a filter expression references, in visit order. */
export const programmaticFilterFieldIds = <TRow>(
  filter: FilterExpr<TRow> | undefined,
): readonly string[] => {
  const ids: string[] = [];
  const visit = (expr: FilterExpr<TRow> | undefined): void => {
    if (!expr) return;
    if (expr.kind === "predicate") {
      ids.push(expr.predicate.field as unknown as string);
      return;
    }
    if (expr.kind === "not") visit(expr.child);
    else if (expr.kind === "and" || expr.kind === "or") for (const c of expr.children) visit(c);
  };
  visit(filter);
  return ids;
};

/** The column ids a (persisted) grid state references in sort, filters, groupBy and aggregations. */
export const extractStateRefs = <TRow>(state?: PersistedGridState<TRow>): ExtractedStateRefs => {
  if (!state) return { sortIds: [], filterIds: [], groupIds: [], aggIds: [] };
  const sortIds = (state.sort ?? []).map((s) => s.field as unknown as string);
  const filterIds: string[] = [...programmaticFilterFieldIds(state.filter)];
  for (const columnId of Object.keys("columnFilters" in state ? (state.columnFilters ?? {}) : {})) {
    filterIds.push(columnId);
  }
  const groupIds = (state.groupBy ?? []).map((g) => g.field as unknown as string);
  const aggIds = (state.version === 3 ? (state.aggregations ?? []) : [])
    .map((a) => a.field)
    .filter((field): field is NonNullable<typeof field> => field !== undefined)
    .map((field) => field as unknown as string);
  return { sortIds, filterIds, groupIds, aggIds };
};

/** The first column id a grid state uses (in its sort, filters, groups or aggregations) that `columns` lacks. */
export const missingRef = <TRow>(
  state: PersistedGridState<TRow>,
  columns: readonly ColumnDef<TRow>[],
  viewOnly: readonly string[] = [],
): string | undefined => {
  const known = new Set(viewOnly);
  for (const column of columns) {
    known.add(column.id);
    if ("field" in column && typeof column.field === "string") known.add(column.field);
  }
  const { sortIds, filterIds, groupIds, aggIds } = extractStateRefs(state);
  return [...sortIds, ...filterIds, ...groupIds, ...aggIds].find((id) => !known.has(id));
};
