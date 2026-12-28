import type { SortClause } from "../adapter/query";
import type { Field } from "../columns/column-def";

export interface SortCycleOptions<TRow> {
  sort: readonly SortClause<TRow>[] | undefined;
  field: Field<TRow>;
  multi: boolean;
}

export const cycleSort = <TRow>(
  options: SortCycleOptions<TRow>,
): readonly SortClause<TRow>[] | undefined => {
  const { sort = [], field, multi } = options;
  const current = sort.find((clause) => clause.field === field);
  // Ascending, descending, none.
  const next: readonly SortClause<TRow>[] =
    current && current.direction !== "asc" ? [] : [{ field, direction: current ? "desc" : "asc" }];
  const cycled = !multi
    ? next
    : current
      ? sort.flatMap((clause) => (clause.field === field ? next : clause))
      : [...sort, ...next];
  return cycled.length === 0 ? undefined : cycled;
};
