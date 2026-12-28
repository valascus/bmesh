/** Column references of a grid state (phase P1 §1 `query/state-refs.ts`). Pure. */
import type { FilterExpr } from "../adapter/query";
import type { ColumnDef } from "../columns/column-def";
import type { GridState } from "../grid/grid-state";

export interface ExtractedStateRefs {
  sortIds: readonly string[];
  filterIds: readonly string[];
  groupIds: readonly string[];
  aggIds: readonly string[];
}

/** The parts of a filter that are no `and`, `or` or `not`, in visit order. */
export const leavesOf = <TRow>(filter: FilterExpr<TRow>): readonly FilterExpr<TRow>[] =>
  filter.kind === "and" || filter.kind === "or"
    ? filter.children.flatMap(leavesOf)
    : filter.kind === "not"
      ? leavesOf(filter.child)
      : [filter];

/** The field ids a filter expression references, in visit order. */
export const programmaticFilterFieldIds = <TRow>(
  filter: FilterExpr<TRow> | undefined,
): readonly string[] =>
  filter
    ? leavesOf(filter).flatMap((leaf) => (leaf.kind === "predicate" ? leaf.predicate.field : []))
    : [];

/** The field ids that a list of sorts, groups or sums references. */
export const clauseFieldIds = (
  clauses: readonly { readonly field?: string }[] | undefined,
): readonly string[] => (clauses ?? []).flatMap(({ field }) => field ?? []);

/** The parts of a state, or of a query, that name columns. */
type Referring<TRow> = {
  readonly [K in "sort" | "filter" | "columnFilters" | "groupBy" | "aggregations"]?:
    | GridState<TRow>[K]
    | undefined;
};

/** The column ids a grid state or a query references in sort, filters, groupBy and aggregations. */
export const extractStateRefs = <TRow>(state: Referring<TRow> = {}): ExtractedStateRefs => ({
  sortIds: clauseFieldIds(state.sort),
  filterIds: [
    ...programmaticFilterFieldIds(state.filter),
    ...Object.keys(state.columnFilters ?? {}),
  ],
  groupIds: clauseFieldIds(state.groupBy),
  aggIds: clauseFieldIds(state.aggregations),
});

/** What a sort, group or filter may name: a column by its id, its field or its server key. */
export const queryNames = <TRow>(columns: readonly ColumnDef<TRow>[]): ReadonlySet<string> =>
  new Set(
    columns.flatMap((column) => [
      column.id,
      (column as { field?: string }).field ?? "",
      column.serverKey ?? "",
    ]),
  );
