/**
 * The one check of a query against the fields, `groupable` and the capabilities of an adapter (INV-5,
 * INV-23). Every way in goes through it: a setter turns what it finds into a refusal, a state that is
 * restored and one that meets a new adapter lose the clause and name it. Pure.
 */
import type { Adapter } from "../adapter/adapter";
import type { AggregationClause, FilterExpr, GroupClause, SortClause } from "../adapter/query";
import {
  isFieldBackedColumn,
  isGroupable,
  type ColumnDef,
  type CustomColumnDef,
  type Field,
} from "../columns/column-def";
import { getColumnFilterOperators } from "../filtering/column-filter-model";
import { canonicalFilterKey } from "./canonical-key";

/** The part of a query that a clause belongs to. */
export type QueryClauseFacet =
  | "sort"
  | "filter"
  | "columnFilters"
  | "groupBy"
  | "aggregations"
  | "filterSlots"
  | "search";

/** A clause that the grid cannot ask this adapter for. */
export interface QueryMisfit {
  readonly facet: QueryClauseFacet;
  readonly kind:
    | "missing-column"
    | "unsupported"
    | "unsupported-operator"
    | "not-groupable"
    | "single-sort";
  /** The column or field that the clause names; of a slot its name. */
  readonly columnId: string;
  readonly message: string;
}

type Found = Pick<QueryMisfit, "kind" | "message">;
interface Target<TRow> extends Pick<Adapter<TRow>, "columns" | "capabilities" | "local"> {
  /** `groupable` is a rule of a grid. An adapter that plays a server for another one groups by any field. */
  readonly groupsByAny?: boolean;
}

/** `what`: the one that is missing in a capability that is a list. */
export const undeclared = (capability: string, what?: string): Found => ({
  kind: "unsupported",
  message: `The adapter does not declare ${what ? `"${what}" in ` : ""}"capabilities.${capability}".`,
});
const unknown = (what: string, field: string): Found => ({
  kind: "missing-column",
  message: `Unknown ${what} field "${field}".`,
});

const NO_FILTER: Found = { kind: "unsupported-operator", message: "This is no filter." };

/** What a sort, a filter, a dimension or a count may name: a column by its field, its id or its server key. */
const columnOf = <TRow>(
  { columns, local }: Target<TRow>,
  name: string,
): ColumnDef<TRow> | undefined =>
  columns.find((column) => isFieldBackedColumn(column) && column.field === name) ??
  columns.find(({ id, serverKey }) => id === name || (!local && serverKey === name));

/** What a sort by this column says to the adapter; undefined when it cannot sort by it. */
export const sortFieldOf = <TRow>(
  column: ColumnDef<TRow>,
  { capabilities, local }: Pick<Target<TRow>, "capabilities" | "local">,
): Field<TRow> | undefined => {
  const { id, field, sortValue, serverKey, source } = column as CustomColumnDef<TRow>;
  if (!capabilities.sorting.enabled) return undefined;
  // Values in memory are read by the callback, those of a server by the key that it knows.
  return (field ?? (local ? sortValue && id : (serverKey ?? (source && id)))) as
    | Field<TRow>
    | undefined;
};

/** The parts of a filter that are no `and`, `or` or `not`. */
const leavesOf = <TRow>(filter: FilterExpr<TRow>): readonly FilterExpr<TRow>[] =>
  filter.kind === "and" || filter.kind === "or"
    ? filter.children.flatMap(leavesOf)
    : filter.kind === "not"
      ? leavesOf(filter.child)
      : [filter];

/**
 * The first part of a filter that these columns and this adapter cannot have. `isTyped`: the type of a
 * column and its `filterOperators` decide too, as in memory; the `setFilter` of an app may ask a server for
 * whatever that declares.
 */
export const partMisfit = <TRow>(
  filter: FilterExpr<TRow>,
  target: Target<TRow>,
  isTyped = target.local,
): Omit<QueryMisfit, "facet"> | undefined => {
  const { capabilities, local } = target;
  const { enabled, operators } = capabilities.filtering;
  for (const leaf of leavesOf(filter)) {
    if (leaf.kind === "false" || leaf.kind === "id-in") continue;
    // Of a saved state, or of a later version.
    if (leaf.kind !== "predicate") return { columnId: "", ...NO_FILTER };
    const { op } = leaf.predicate;
    const columnId = String(leaf.predicate.field);
    if (!enabled) return { columnId, ...undeclared("filtering.enabled") };
    const column = columnOf(target, columnId);
    // Values in memory are read by the field, or by `filterValue` for a column without one.
    const { field, filterValue } = (column ?? {}) as CustomColumnDef<TRow>;
    if (!column || (local && (field ? field !== columnId : !filterValue))) {
      return { columnId, ...unknown("filter", columnId) };
    }
    const kind = "unsupported-operator";
    if (!operators.includes(op)) {
      return { columnId, ...undeclared("filtering.operators", op), kind };
    }
    const own = { kind: "schema", id: column.id, column, copyable: false } as const;
    if (isTyped && !getColumnFilterOperators({ column: own, capabilities }).includes(op)) {
      return { columnId, kind, message: `Column "${column.id}" has no operator "${op}".` };
    }
  }
  return undefined;
};

/**
 * Why the grid cannot have a filter, and the field it is about. The filter is one clause: a part of it
 * alone would say something else than the app asked for.
 */
export const filterMisfit = <TRow>(
  filter: FilterExpr<TRow>,
  target: Target<TRow>,
  isTyped = target.local,
): Omit<QueryMisfit, "facet"> | undefined => {
  try {
    // A value that has no key cannot be asked for.
    const key = canonicalFilterKey(filter);
    return key.ok
      ? partMisfit(filter, target, isTyped)
      : { columnId: "", ...NO_FILTER, message: key.error.message };
  } catch {
    // Of a URL or a storage: a part of it is missing. No state throws (INV-2).
    return { columnId: "", ...NO_FILTER };
  }
};

/** The clauses of a query that a grid without a query surface has. */
export interface CheckedClauses<TRow> {
  readonly sort?: readonly SortClause<TRow>[] | undefined;
  readonly filter?: FilterExpr<TRow> | undefined;
  readonly groupBy?: readonly GroupClause<TRow>[] | undefined;
  readonly aggregations?: readonly AggregationClause<TRow>[] | undefined;
}

/**
 * The clauses that `target` can have. The others go to `misfits`. A list of which nothing is lost is the
 * same list.
 */
export const fitClauses = <TRow>(
  { sort, filter, groupBy, aggregations }: CheckedClauses<TRow>,
  target: Target<TRow>,
  misfits: QueryMisfit[],
): CheckedClauses<TRow> => {
  const { columns, capabilities } = target;
  const { sorting, grouping, aggregations: sums } = capabilities;
  const ofField = (name: string | undefined): readonly ColumnDef<TRow>[] =>
    columns.filter((column) => isFieldBackedColumn(column) && column.field === name);

  /** `level`: how many clauses before this one stay. */
  const keep = <T extends { readonly field?: string }>(
    facet: QueryClauseFacet,
    clauses: readonly T[] | undefined,
    check: (clause: T, field: string, level: number) => Found | undefined,
  ): readonly T[] | undefined => {
    const kept: T[] = [];
    for (const clause of clauses ?? []) {
      const { field: columnId = "" } = clause;
      const found = check(clause, columnId, kept.length);
      if (found) misfits.push({ facet, columnId, ...found });
      else kept.push(clause);
    }
    return kept.length === clauses?.length ? clauses : clauses && kept;
  };

  const lost = filter && filterMisfit(filter, target);
  if (lost) misfits.push({ facet: "filter", ...lost });

  return {
    filter: lost ? undefined : filter,
    sort: keep("sort", sort, ({ nulls }, field, level) => {
      if (!sorting.enabled) return undeclared("sorting.enabled");
      const column = columnOf(target, field);
      if (!column) return unknown("sort", field);
      if (!sortFieldOf(column, target)) {
        return {
          kind: "unsupported",
          message: `Column "${field}" has no "${target.local ? "sortValue" : "serverKey"}" to sort by.`,
        };
      }
      if (nulls === "first" && sorting.nulls === "db-default") {
        return undeclared("sorting.nulls", "last");
      }
      // An adapter that takes one sort gets the first.
      return level > 0 && !sorting.multi
        ? { ...undeclared("sorting.multi"), kind: "single-sort" }
        : undefined;
    }),
    groupBy: keep("groupBy", groupBy, (_, field, level) => {
      if (!grouping.enabled) return undeclared("grouping.enabled");
      const named = ofField(field);
      if (named.length === 0) return unknown("group", field);
      if (!target.groupsByAny && !named.some(isGroupable)) {
        return {
          kind: "not-groupable",
          message: `The column of "${field}" needs "groupable: true".`,
        };
      }
      return level < (grouping.maxDepth ?? Infinity)
        ? undefined
        : undeclared("grouping.maxDepth", `level ${level + 1}`);
    }),
    aggregations: keep("aggregations", aggregations, ({ function: fn, by }, field) => {
      if (!sums.enabled) return undeclared("aggregations.enabled");
      if (!sums.functions.includes(fn)) return undeclared("aggregations.functions", fn);
      // Rows can be counted without a field.
      const isKnown = fn === "count" ? !field || columnOf(target, field) : ofField(field)[0];
      if (!isKnown) return unknown("aggregation", field);
      if (by !== undefined && !sums.byDimension) {
        return undeclared("aggregations.byDimension");
      }
      const missing = [by ?? []].flat().find((name) => !columnOf(target, name));
      return missing === undefined ? undefined : unknown("dimension", missing);
    }),
  };
};
