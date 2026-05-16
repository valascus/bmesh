import type { SortClause } from "../adapter/query";
import type { Field } from "../columns/column-def";

export interface SortCycleOptions<TRow> {
  sort: readonly SortClause<TRow>[] | undefined;
  field: Field<TRow>;
  multi: boolean;
}

const nextClause = <TRow>(
  clause: SortClause<TRow> | undefined,
  field: Field<TRow>,
): SortClause<TRow> | undefined => {
  if (clause === undefined) return { field, direction: "asc" };
  if (clause.direction === "asc") return { field, direction: "desc" };
  return undefined;
};

export const cycleSort = <TRow>(
  options: SortCycleOptions<TRow>,
): readonly SortClause<TRow>[] | undefined => {
  const { sort = [], field, multi } = options;
  const current = sort.find((clause) => clause.field === field);
  const next = nextClause(current, field);

  if (!multi) return next === undefined ? undefined : [next];

  if (current === undefined) return [...sort, { field, direction: "asc" }];

  const cycled = sort.flatMap((clause) => {
    if (clause.field !== field) return [clause];
    return next === undefined ? [] : [next];
  });

  return cycled.length === 0 ? undefined : cycled;
};
