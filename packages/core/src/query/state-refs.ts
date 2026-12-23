/** Column references of a grid state (phase v2-01 §1 `query/state-refs.ts`). Pure. */
import type { FilterExpr } from "../adapter/query";
import type { ColumnDef } from "../columns/column-def";
import type { GridState, PersistedGridState } from "../grid/grid-state";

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
  const aggregations = state?.version === 3 ? state.aggregations : undefined;
  return {
    sortIds: (state?.sort ?? []).map(({ field }) => field),
    filterIds: [
      ...programmaticFilterFieldIds(state?.filter),
      ...Object.keys((state as Partial<GridState<TRow>> | undefined)?.columnFilters ?? {}),
    ],
    groupIds: (state?.groupBy ?? []).map(({ field }) => field),
    aggIds: (aggregations ?? []).flatMap(({ field }) => field ?? []),
  };
};

/** What a sort, group or filter may name: a column by its id, its field or its server key. */
export const queryNames = <TRow>(columns: readonly ColumnDef<TRow>[]): ReadonlySet<string> =>
  new Set(
    columns.flatMap((column) => [
      column.id,
      (column as { field?: string }).field ?? "",
      column.serverKey ?? "",
    ]),
  );
