import type { AggregationClause, FilterExpr, GroupClause, SortClause } from "../../adapter/query";
import type { ColumnFiltersState } from "../../filtering/column-filter-model";
import { needsMaterialisation, type Selection } from "../../selection/sel";
import {
  canonicalFilterKey,
  encodeAggregations,
  encodeGroupBy,
  encodeSort,
} from "../../query/canonical-key";
import { deepValueEquals } from "../state-codec";

/**
 * Equality helpers shared by the grid regions (P1.0: moved verbatim out of `create-grid.ts`).
 * Pure functions; no grid state.
 */

// The sort, groupBy and aggregations helpers compare the per-facet canonical segments of the
// query key (`query/canonical-key.ts`), so the change events and the diagnostics facets fire
// exactly when the key changes: a missing sort `nulls` equals "last", a missing group
// `direction` equals "asc", aggregation `by` is normalised and aggregations are order-free.

const clausesEqual =
  <C>(encode: (clauses: readonly C[]) => string) =>
  (a: readonly C[] | undefined, b: readonly C[] | undefined): boolean =>
    a === b || (!!a && !!b && a.length === b.length && encode(a) === encode(b));

export const sortClausesEqual: <TRow>(
  a: readonly SortClause<TRow>[] | undefined,
  b: readonly SortClause<TRow>[] | undefined,
) => boolean = /* @__PURE__ */ clausesEqual(encodeSort);

export const groupClausesEqual: <TRow>(
  a: readonly GroupClause<TRow>[] | undefined,
  b: readonly GroupClause<TRow>[] | undefined,
) => boolean = /* @__PURE__ */ clausesEqual(encodeGroupBy);

export const aggregationClausesEqual: <TRow>(
  a: readonly AggregationClause<TRow>[] | undefined,
  b: readonly AggregationClause<TRow>[] | undefined,
) => boolean = /* @__PURE__ */ clausesEqual(encodeAggregations);

export const groupClausesPrefix = <TRow>(
  prefix: readonly GroupClause<TRow>[] | undefined,
  clauses: readonly GroupClause<TRow>[] | undefined,
): boolean => {
  if (!prefix || !clauses || prefix.length > clauses.length) return false;
  return prefix.every((clause, index) => clauses[index]?.field === clause.field);
};

/** The same items in the same order. */
export const sameItems = <T>(a: readonly T[], b: readonly T[]): boolean => {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every((value, index) => value === b[index]);
};

/** The fields that differ between two versions of a row. */
export const changedFields = (
  before: unknown,
  after: unknown,
  isSame: (a: unknown, b: unknown) => boolean = Object.is,
): string[] => {
  const a: Record<string, unknown> = { ...(before as object) };
  const b: Record<string, unknown> = { ...(after as object) };
  return Object.keys({ ...a, ...b }).filter((field) => !isSame(a[field], b[field]));
};

/** Each number once, the lowest first. */
export const ascending = (values: Iterable<number>): number[] =>
  [...new Set(values)].sort((a, b) => a - b);

export const uniqueStrings = (values: readonly string[]): string[] => [...new Set(values)];

export const columnFiltersEqual = (
  a: ColumnFiltersState | undefined,
  b: ColumnFiltersState | undefined,
): boolean => deepValueEquals(a ?? {}, b ?? {});

/**
 * The one definition of "same filter" (query change detection, the all-matching ingress
 * invariant T0.3, the export selection-scope check T0.8): the order-free filter segment of the
 * canonical query key (`canonicalFilterKey`). `and` / `or` children are order-free. An
 * `undefined` filter is canonically equal only to another `undefined` (an empty-string
 * sentinel), so an all-matching scope carrying a filter never matches an empty active filter
 * and vice versa. An invalid filter equals nothing.
 */
export const filtersCanonicallyEqual = <TRow>(
  a: FilterExpr<TRow> | undefined,
  b: FilterExpr<TRow> | undefined,
): boolean => {
  if (a === b) return true;
  const left = canonicalFilterKey(a);
  const right = canonicalFilterKey(b);
  return left.ok && right.ok && left.value === right.value;
};

const sameEntries = <V>(
  a: ReadonlyMap<string, V>,
  b: ReadonlyMap<string, V>,
  same: (x: V, y: V) => boolean = () => true,
): boolean =>
  a === b ||
  (a.size === b.size && [...a].every(([key, x]) => b.has(key) && same(x, b.get(key) as V)));

/** The same rows are selected in the same way; recorded paths and counts may differ. */
export const selectionsEqual = <TRow>(a: Selection<TRow>, b: Selection<TRow>): boolean =>
  a === b ||
  (a.base === b.base &&
    a.range === b.range &&
    sameEntries(a.include, b.include) &&
    sameEntries(a.exclude, b.exclude) &&
    sameEntries(a.rules, b.rules, (x, y) => x.mode === y.mode) &&
    (!needsMaterialisation(a) || filtersCanonicallyEqual(a.scope.filter, b.scope.filter)));
