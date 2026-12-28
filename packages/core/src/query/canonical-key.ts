import { invalid, ok, type AdapterResult } from "../adapter/errors";
import type {
  AggregationClause,
  ComputedColumnRequest,
  FilterExpr,
  GroupClause,
  Predicate,
  Query,
  SearchSpec,
  SortClause,
} from "../adapter/query";
import { canonicalRepr, unserializable } from "../grid/query-key";

/** Which request a canonical key identifies (master plan §2 "Canonical Query Key"). */
export type CanonicalKeyScope = "rows" | "groups" | "totals";

/** Options for {@link canonicalQueryKey}. */
export interface CanonicalQueryKeyOptions {
  /**
   * Which request the key identifies. Default `"rows"`, whose key EXCLUDES aggregations so that a
   * totals-spec change never refetches leaf blocks. `"groups"` and `"totals"` include them.
   */
  readonly for?: CanonicalKeyScope;
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const sortedUnique = (values: readonly string[]): string[] => [...new Set(values)].sort(compare);

const encodeFields = (fields: readonly string[]): string =>
  sortedUnique(fields)
    .map((f) => JSON.stringify(f))
    .join(",");

/**
 * The canonical key of one filter: the `f=` segment of {@link canonicalQueryKey}, so "same
 * filter" means the same thing for the query, the selection scope and the export scope checks.
 * `undefined` encodes as `""`. Returns a `"validation"` error for an invalid filter.
 */
export const canonicalFilterKey = <TRow>(
  filter: FilterExpr<TRow> | undefined,
): AdapterResult<string> => {
  /** The first thing that is wrong. Nothing after it is looked at. */
  let problem: string | undefined;
  const refuse = (message: string): string => {
    problem ??= message;
    return "";
  };

  /** The parts of an `and` or `or`; one in another of the same kind is a part of that. */
  const partsOf = (of: FilterExpr<TRow> & { kind: "and" | "or" }): string[] =>
    of.children.length === 0
      ? [refuse("and/or must have children")]
      : of.children.flatMap((child) =>
          child.kind === of.kind && !problem ? partsOf(child as typeof of) : [encode(child)],
        );

  const encodePredicate = ({ field, op, value }: Predicate<TRow>): string => {
    const base = `p:${String(field)}:${op}`;
    if (op === "isNull" || op === "isNotNull") return base;
    const isSet = op === "in" || op === "notIn";
    if ((isSet || op === "between") && !Array.isArray(value)) {
      return refuse(`${op} predicate requires an array value`);
    }
    if (value === undefined) return refuse(`${op} predicate requires a value`);
    const why = unserializable(value);
    if (why) return refuse(why);
    // A set has each value once, in one order.
    return `${base}:${isSet ? `[${sortedUnique((value as unknown[]).map(canonicalRepr)).join(",")}]` : canonicalRepr(value)}`;
  };

  const encode = (of: FilterExpr<TRow>): string => {
    if (problem) return "";
    switch (of.kind) {
      case "predicate":
        return encodePredicate(of.predicate);
      case "false":
        return "false";
      case "id-in":
        for (const id of of.ids) {
          if (typeof id !== "string") return refuse("id-in ids must be strings");
        }
        return `id-in(${canonicalRepr(sortedUnique(of.ids))})`;
      case "not":
        return `not(${encode(of.child)})`;
      case "and":
      case "or": {
        const parts = sortedUnique(partsOf(of));
        // The same filter twice is that filter once.
        return parts.length === 1 ? parts[0]! : `${of.kind}(${parts.join(",")})`;
      }
      default:
        // A kind of a later version is refused: without it the query has other rows.
        return refuse("Unknown kind of filter.");
    }
  };

  const key = filter === undefined ? "" : encode(filter);
  return problem === undefined ? ok(key) : invalid(problem);
};

// Sort order is semantic (first clause wins), so clauses keep their order. D-23: a missing `nulls`
// is "last", so `{ nulls: "last" }` and absent produce the same segment.
export const encodeSort = <TRow>(clauses: readonly SortClause<TRow>[] = []): string =>
  clauses.map((c) => `${JSON.stringify(c.field)}:${c.direction}:${c.nulls ?? "last"}`).join(",");

// Group levels are ordered; a missing `direction` is "asc".
export const encodeGroupBy = <TRow>(clauses: readonly GroupClause<TRow>[] = []): string =>
  clauses.map((c) => `${JSON.stringify(c.field)}:${c.direction ?? "asc"}`).join(",");

// `by` is a string or a list; both normalise to a bracketed list. The order of dimensions inside
// `by` is kept because it fixes the order of `DimensionedAggregate.dimensions` in the result.
const encodeAggregation = <TRow>(c: AggregationClause<TRow>): string => {
  const by = c.by === undefined ? [] : typeof c.by === "string" ? [c.by] : c.by;
  return `${c.function}:${JSON.stringify(c.field ?? "")}:${JSON.stringify(c.as)}:[${by.map((d) => JSON.stringify(d)).join(",")}]`;
};

export const encodeAggregations = <TRow>(
  clauses: readonly AggregationClause<TRow>[] = [],
): string => clauses.map(encodeAggregation).sort(compare).join(",");

const encodeSearch = (search: SearchSpec | undefined): string => {
  const text = search?.text.trim();
  if (!search || !text) return "";
  return `${search.mode}:${JSON.stringify(text)}:${encodeFields(search.fields)}`;
};

const encodeComputedColumns = (columns: readonly ComputedColumnRequest[] = []): string =>
  columns
    .map(
      (c) =>
        `${JSON.stringify(c.id)}:${c.dataType}:${JSON.stringify(c.expression)}${c.timeZone ? `:${c.timeZone}` : ""}`,
    )
    .sort(compare)
    .join(",");

/** `canonicalQueryKey` for the grid. */
export const queryKeyOf = <TRow>(
  q: Omit<Query<TRow>, "range">,
  scope: CanonicalKeyScope,
): AdapterResult<string> => {
  const filterKey = canonicalFilterKey(q.filter);
  if (!filterKey.ok) {
    return filterKey;
  }
  const filterRepr = filterKey.value;

  const { params = {} } = q;
  const why = unserializable(params);
  if (why) return invalid(`params: ${why}`);
  const paramsRepr = Object.keys(params).length === 0 ? "" : canonicalRepr(params);

  const segments = [
    `v2`,
    scope,
    `f=${filterRepr}`,
    `q=${encodeSearch(q.search)}`,
    `s=${encodeSort(q.sort)}`,
    `g=${encodeGroupBy(q.groupBy)}`,
    `p=${paramsRepr}`,
    `c=${encodeComputedColumns(q.computedColumns)}`,
  ];
  if (scope !== "rows") {
    segments.push(`a=${encodeAggregations(q.aggregations)}`);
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
 *
 * Returns a `"validation"` error for an invalid filter (for example an `and` without children).
 */
export const canonicalQueryKey = <TRow>(
  q: Omit<Query<TRow>, "range">,
  o?: CanonicalQueryKeyOptions,
): AdapterResult<string> => queryKeyOf(q, o?.for ?? "rows");

/**
 * The key of a row block: the `"groups"` key when the grid is grouped and the `"rows"` key
 * otherwise (phase P1 §5 item 2). A flat grid's row key never contains aggregations, so
 * `setAggregations` on a flat grid causes no row fetch.
 */
export const rowBlockKey = <TRow>(
  q: Omit<Query<TRow>, "range">,
  isGrouped: boolean,
): AdapterResult<string> => canonicalQueryKey(q, { for: isGrouped ? "groups" : "rows" });
