import { invalid, ok, type AdapterResult } from "../adapter/errors";
import type {
  AggregationClause,
  ComputedColumnRequest,
  FilterExpr,
  GroupClause,
  Query,
  SearchSpec,
  SortClause,
} from "../adapter/query";
import {
  canonicalRepr,
  type NormalizedFilter,
  normalizeFilter,
  validateSerializableValue,
} from "../grid/query-key";

/** Which request a canonical key identifies (master plan §2 "Canonical Query Key"). */
export type CanonicalKeyScope = "rows" | "groups" | "totals";

/** Options for {@link canonicalQueryKey}. */
export interface CanonicalQueryKeyOptions {
  /**
   * Which request the key identifies. Default `"rows"`, whose key EXCLUDES aggregations so that a
   * totals-spec change never refetches leaf blocks. `"groups"` and `"totals"` include them.
   */
  readonly for?: CanonicalKeyScope;
  /**
   * The adapter's `capabilities.projection`. Plain field ids enter the key only under `"visible"`
   * (D-17); under `"all"` (or when omitted) `Query.projection` is ignored.
   */
  readonly projection?: "all" | "visible";
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const sortedUnique = (values: readonly string[]): string[] => [...new Set(values)].sort(compare);

const encodeFields = (fields: readonly string[]): string =>
  sortedUnique(fields)
    .map((f) => JSON.stringify(f))
    .join(",");

/**
 * Encodes a normalised filter with order-free `and` / `or` children: each child is encoded, then
 * the encodings are sorted and de-duplicated.
 */
const encodeFilter = <TRow>(filter: NormalizedFilter<TRow>): string => {
  if (filter.kind === "not") {
    return `not(${encodeFilter(filter.child)})`;
  }
  if (filter.kind === "and" || filter.kind === "or") {
    const children = sortedUnique(filter.children.map((child) => encodeFilter(child)));
    // The same filter twice is that filter once.
    return children.length === 1 ? children[0]! : `${filter.kind}(${children.join(",")})`;
  }
  if (filter.kind === "false") return "false";
  if (filter.kind === "id-in") return `id-in(${canonicalRepr(filter.ids)})`;
  const { field, op, value } = filter.predicate;
  const base = `p:${String(field)}:${op}`;
  // Only `is-null` and `is-not-null` have no value (`normalizeFilter`).
  return value === undefined ? base : `${base}:${canonicalRepr(value)}`;
};

/**
 * The canonical key of one filter: the `f=` segment of {@link canonicalQueryKey}, so "same
 * filter" means the same thing for the query, the selection scope and the export scope checks.
 * `undefined` encodes as `""`. Returns a `"validation"` error for an invalid filter.
 */
export const canonicalFilterKey = <TRow>(
  filter: FilterExpr<TRow> | undefined,
): AdapterResult<string> => {
  if (filter === undefined) return ok("");
  const normalized = normalizeFilter(filter);
  if (!normalized.ok) return normalized;
  return ok(encodeFilter(normalized.value));
};

// Sort order is semantic (first clause wins), so clauses keep their order. D-23: a missing `nulls`
// is "last", so `{ nulls: "last" }` and absent produce the same segment.
export const encodeSort = <TRow>(clauses: readonly SortClause<TRow>[]): string =>
  clauses.map((c) => `${JSON.stringify(c.field)}:${c.direction}:${c.nulls ?? "last"}`).join(",");

// Group levels are ordered; a missing `direction` is "asc".
export const encodeGroupBy = <TRow>(clauses: readonly GroupClause<TRow>[]): string =>
  clauses.map((c) => `${JSON.stringify(c.field)}:${c.direction ?? "asc"}`).join(",");

// `by` is a string or a list; both normalise to a bracketed list. The order of dimensions inside
// `by` is kept because it fixes the order of `DimensionedAggregate.dimensions` in the result.
const encodeAggregation = <TRow>(c: AggregationClause<TRow>): string => {
  const by = c.by === undefined ? [] : typeof c.by === "string" ? [c.by] : c.by;
  return `${c.function}:${JSON.stringify(c.field ?? "")}:${JSON.stringify(c.as)}:[${by.map((d) => JSON.stringify(d)).join(",")}]`;
};

export const encodeAggregations = <TRow>(clauses: readonly AggregationClause<TRow>[]): string =>
  clauses.map(encodeAggregation).sort(compare).join(",");

const encodeSearch = (search: SearchSpec): string => {
  const text = search.text.trim();
  if (text === "") {
    return "";
  }
  return `${search.mode}:${JSON.stringify(text)}:${encodeFields(search.fields)}`;
};

const encodeComputedColumns = (columns: readonly ComputedColumnRequest[]): string =>
  columns
    .map(
      (c) =>
        `${JSON.stringify(c.id)}:${c.dataType}:${JSON.stringify(c.expression)}${c.timeZone ? `:${c.timeZone}` : ""}`,
    )
    .sort(compare)
    .join(",");

/** `canonicalQueryKey` for the grid, which sends no projection; `projection` is its encoded segment. */
export const queryKeyOf = <TRow>(
  q: Omit<Query<TRow>, "range">,
  scope: CanonicalKeyScope,
  projection = "",
): AdapterResult<string> => {
  const filterKey = canonicalFilterKey(q.filter);
  if (!filterKey.ok) {
    return filterKey;
  }
  const filterRepr = filterKey.value;

  let paramsRepr = "";
  if (q.params !== undefined) {
    const valid = validateSerializableValue(q.params);
    if (!valid.ok) {
      return invalid(`params: ${valid.error.message}`);
    }
    paramsRepr = Object.keys(q.params).length === 0 ? "" : canonicalRepr(q.params);
  }

  const segments = [
    `v2`,
    scope,
    `f=${filterRepr}`,
    `q=${q.search === undefined ? "" : encodeSearch(q.search)}`,
    `s=${q.sort === undefined ? "" : encodeSort(q.sort)}`,
    `g=${q.groupBy === undefined ? "" : encodeGroupBy(q.groupBy)}`,
    `p=${paramsRepr}`,
    `c=${q.computedColumns === undefined ? "" : encodeComputedColumns(q.computedColumns)}`,
    `pr=${projection}`,
  ];
  if (scope !== "rows") {
    segments.push(`a=${q.aggregations === undefined ? "" : encodeAggregations(q.aggregations)}`);
  }
  return ok(segments.join("|"));
};

/**
 * The canonical query key: a stable, structural, order-normalised string of a {@link Query}
 * WITHOUT `range` (master plan §2 "Canonical Query Key", §7.11; phase P1 §5 items 1 and 2).
 * It is pure: equal queries give equal keys, and queries that differ only in an order-free part
 * give the same key.
 *
 * Facets and their normalisation:
 * - `filter`: `and` / `or` children are order-free and de-duplicated; `in` / `not-in` values and
 *   `id-in` ids are sorted and de-duplicated; `false`, `id-in` and `not` nodes are covered.
 * - `sort`: ordered; `nulls` is part of the key and a missing `nulls` equals `"last"` (D-23).
 * - `groupBy`: ordered; `direction` is part of the key and a missing one equals `"asc"`.
 * - `aggregations`: sorted; `by` is normalised to a list. Excluded from the `"rows"` key.
 * - `search`: text is trimmed and empty text means no search; fields are sorted and unique.
 * - `params`: keys sorted, values canonicalised recursively. Non-serialisable values give an
 *   `"validation"` error.
 * - `computedColumns`: sorted, including expression, data type and time zone.
 * - `projection`: only when `o.projection === "visible"`. The CALLER keeps the list "sticky":
 *   showing a column adds its id, hiding a column never removes it, so hide/show never changes
 *   the key and never fetches (D-17, INV-11).
 *
 * Returns a `"validation"` error for an invalid filter (for example an `and` without children).
 */
export const canonicalQueryKey = <TRow>(
  q: Omit<Query<TRow>, "range">,
  o?: CanonicalQueryKeyOptions,
): AdapterResult<string> =>
  queryKeyOf(
    q,
    o?.for ?? "rows",
    o?.projection === "visible" ? encodeFields(q.projection ?? []) : "",
  );

/**
 * The key of a row block: the `"groups"` key when the grid is grouped and the `"rows"` key
 * otherwise (phase P1 §5 item 2). A flat grid's row key never contains aggregations, so
 * `setAggregations` on a flat grid causes no row fetch.
 */
export const rowBlockKey = <TRow>(
  q: Omit<Query<TRow>, "range">,
  isGrouped: boolean,
  o?: Pick<CanonicalQueryKeyOptions, "projection">,
): AdapterResult<string> => canonicalQueryKey(q, { ...o, for: isGrouped ? "groups" : "rows" });
