import type { AggregationClause, FilterExpr, GroupClause, SortClause } from "../../adapter/query";
import { ok } from "../../adapter/errors";
import type { ColumnFilterModel, ColumnFiltersState } from "../../filtering/column-filter-model";
import type { AllMatchingScope, RangeSelection, Selection } from "../../selection/selection";
import { canonicalizeViewQuery } from "../query-key";

/**
 * Equality helpers shared by the grid regions (P1.0: moved verbatim out of `create-grid.ts`).
 * Pure functions; no grid state.
 */

export const sortClausesEqual = <TRow>(
  a: readonly SortClause<TRow>[] | undefined,
  b: readonly SortClause<TRow>[] | undefined,
): boolean => {
  if (a === b) return true;
  if (!a || !b) return a === b;
  if (a.length !== b.length) return false;
  return a.every((clause, index) => {
    const other = b[index];
    return (
      other !== undefined && clause.field === other.field && clause.direction === other.direction
    );
  });
};

export const groupClausesEqual = <TRow>(
  a: readonly GroupClause<TRow>[] | undefined,
  b: readonly GroupClause<TRow>[] | undefined,
): boolean => {
  if (a === b) return true;
  if (!a || !b) return a === b;
  if (a.length !== b.length) return false;
  return a.every((clause, index) => {
    const other = b[index];
    return other !== undefined && clause.field === other.field;
  });
};

export const groupClausesPrefix = <TRow>(
  prefix: readonly GroupClause<TRow>[] | undefined,
  clauses: readonly GroupClause<TRow>[] | undefined,
): boolean => {
  if (!prefix || !clauses || prefix.length > clauses.length) return false;
  return prefix.every((clause, index) => clauses[index]?.field === clause.field);
};

export const aggregationClausesEqual = <TRow>(
  a: readonly AggregationClause<TRow>[] | undefined,
  b: readonly AggregationClause<TRow>[] | undefined,
): boolean => {
  if (a === b) return true;
  if (!a || !b) return a === b;
  if (a.length !== b.length) return false;
  return a.every((clause, index) => {
    const other = b[index];
    return (
      other !== undefined &&
      clause.field === other.field &&
      clause.function === other.function &&
      clause.as === other.as
    );
  });
};

export const stringArraysEqual = (a: readonly string[], b: readonly string[]): boolean => {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every((value, index) => value === b[index]);
};

export const uniqueStrings = (values: readonly string[]): string[] => {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
};

export const stringSetsEqual = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => {
  if (a.size !== b.size) return false;
  for (const value of a) {
    if (!b.has(value)) return false;
  }
  return true;
};

export const rangesEqual = (
  a: readonly RangeSelection[] | undefined,
  b: readonly RangeSelection[] | undefined,
): boolean => {
  const left = a ?? [];
  const right = b ?? [];
  if (left.length !== right.length) return false;
  return left.every((range, index) => {
    const other = right[index];
    return (
      other !== undefined &&
      range.anchor.rowId === other.anchor.rowId &&
      range.anchor.columnId === other.anchor.columnId &&
      range.focus.rowId === other.focus.rowId &&
      range.focus.columnId === other.focus.columnId
    );
  });
};

export const columnFilterModelsEqual = (
  a: ColumnFilterModel | undefined,
  b: ColumnFilterModel | undefined,
): boolean => {
  if (a === b) return true;
  if (!a || !b || a.op !== b.op) return false;
  if ("values" in a || "values" in b) {
    if (!("values" in a) || !("values" in b) || a.values.length !== b.values.length) return false;
    return a.values.every((value, index) => Object.is(value, b.values[index]));
  }
  if ("value" in a || "value" in b) {
    if (!("value" in a) || !("value" in b)) return false;
    const leftValue = a.value;
    const rightValue = b.value;
    if (Array.isArray(leftValue) || Array.isArray(rightValue)) {
      return (
        Array.isArray(leftValue) &&
        Array.isArray(rightValue) &&
        leftValue.length === rightValue.length &&
        leftValue.every((value, index) => Object.is(value, rightValue[index]))
      );
    }
    return Object.is(leftValue, rightValue);
  }
  // Nullary operators (`isNull` / `isNotNull`) are equal once the op matches.
  return true;
};

export const columnFiltersEqual = (
  a: ColumnFiltersState | undefined,
  b: ColumnFiltersState | undefined,
): boolean => {
  if (a === b) return true;
  const left = a ?? {};
  const right = b ?? {};
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every((key) => columnFilterModelsEqual(left[key], right[key]));
};

export const allMatchingScopesEqual = <TRow>(
  a: AllMatchingScope<TRow>,
  b: AllMatchingScope<TRow>,
): boolean => {
  const left = canonicalizeViewQuery(a.filter !== undefined ? { filter: a.filter } : {});
  const right = canonicalizeViewQuery(b.filter !== undefined ? { filter: b.filter } : {});
  return left.ok && right.ok && left.value === right.value;
};

/**
 * Canonical filter equality for the all-matching ingress invariant (T0.3). An `undefined`
 * filter is canonically equal only to another `undefined` (an empty-string sentinel), so an
 * all-matching scope carrying a filter never matches an empty active filter and vice versa.
 */
export const filtersCanonicallyEqual = <TRow>(
  a: FilterExpr<TRow> | undefined,
  b: FilterExpr<TRow> | undefined,
): boolean => {
  if (a === b) return true;
  const left = a === undefined ? ok("") : canonicalizeViewQuery({ filter: a });
  const right = b === undefined ? ok("") : canonicalizeViewQuery({ filter: b });
  return left.ok && right.ok && left.value === right.value;
};

export const selectionsEqual = <TRow>(a: Selection<TRow>, b: Selection<TRow>): boolean => {
  if (a === b) return true;
  if (a.kind === "explicit" && b.kind === "explicit") {
    return (
      stringSetsEqual(a.rowIds, b.rowIds) &&
      rangesEqual(a.ranges, b.ranges) &&
      a.rowAnchorId === b.rowAnchorId
    );
  }
  if (a.kind === "all-matching" && b.kind === "all-matching") {
    return (
      stringSetsEqual(a.excludedRowIds, b.excludedRowIds) &&
      allMatchingScopesEqual(a.scope, b.scope)
    );
  }
  return false;
};
